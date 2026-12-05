# Architecture

Gatehouse is one Node 24 process (TypeScript, Fastify 5) in front of PostgreSQL 17. It is a modular monolith: one folder per area of the spec, a shared request pipeline, and a few shared seams that the modules call instead of each other. This file is the handoff for module builders. Read it before writing a route.

## The system in diagrams

Nine diagrams, each drawn from the code it names. The sections below them give the detail.

### 1. Containers and start-up

```mermaid
flowchart TB
  client["Client"]
  init["init: one-shot, writes random secrets"]
  db[("db: postgres:17-alpine")]
  migrate["migrate: one-shot, node dist/setup-database.js"]
  api["api: node dist/server.js"]
  vs[/"volume secrets: db_password"/]
  vr[/"volume runtime-db-secret: runtime_db_password"/]
  va[/"volume app-secret: app_key"/]
  vd[/"volume db-data"/]
  init -->|writes| vs
  init -->|writes| vr
  init -->|writes| va
  vs -->|read only| db
  vs -->|read only| migrate
  vr -->|read only| migrate
  vr -->|read only| api
  va -->|read only| api
  db --- vd
  init -.->|"completed, then db starts"| db
  db -.->|"healthy by pg_isready, then migrate starts"| migrate
  migrate -.->|"completed, then api starts"| api
  migrate -->|"as owner gatehouse: migrations, creates the API role"| db
  api -->|"as gatehouse_app: rows only"| db
  client -->|"published port 8080, health GET /api/health"| api
```

`docker compose up` runs four services in a fixed order: `init` writes three secrets into three volumes, `db` starts, the one-shot `migrate` applies `migrations/` as the schema owner and creates the API's role, and only then does `api` start. Each service mounts only the secret volumes it needs, so the API never sees the owner's password. Only the API publishes a port (8080, `GATEHOUSE_PORT` to change it), and its health check calls `/api/health`, which answers only once the migrations are applied and the routes are registered. See `docker-compose.yml`, `Dockerfile`, `src/setup-database.ts` and `src/server.ts`.

### 2. Inside the API process

```mermaid
flowchart TB
  client["Client"]
  subgraph http["src/http"]
    app["app.ts: Fastify, error mapper"]
    pipeline["route.ts: the pipeline"]
  end
  subgraph modules["src/modules"]
    auth
    orgs
    events
    orders
    refunds
    door
    webhooks
    teams
    promo
    seats
    transfers
  end
  subgraph shared["src/shared seams"]
    stock["stock.ts"]
    outbox["webhook-events.ts"]
    access["access.ts"]
    loops["loops.ts"]
    limits["limits.ts"]
    ser["serializers.ts"]
  end
  subgraph bg["background loops"]
    sweeper["order-expiry, every 200 ms, in batches per event"]
    catchup["waitlist-catch-up, every 1 s"]
    worker["webhook-delivery, LISTEN and a 1 s poll"]
    cleanup["auth-cleanup and idempotency-key-purge, every 60 s"]
  end
  pool[("src/db/pool.ts: one pg pool")]
  client --> app --> pipeline
  pipeline -->|loadMemberAccess| access
  pipeline --> modules
  modules --> shared
  refunds -->|"lock helpers, transitionOrder, releaseLapsedHolds"| orders
  events -->|"lock helpers, releaseLapsedHolds"| orders
  door -->|"queueOnEvent, releaseLapsedHolds"| orders
  transfers -->|lockEvent| orders
  seats -->|settleLapsedHoldsOfEvent| orders
  refunds -->|setEventCancelHandler| events
  orders -->|"lock, check and record a code"| promo
  promo -->|"lock helpers, holds, the discount type"| orders
  orders -->|"claim, hold and sell seats"| seats
  events -->|"create seats, read labels"| seats
  stock -.->|"promoter set by orders"| orders
  stock -.->|"seat releaser set by seats"| seats
  loops --> bg
  pipeline --> pool
  modules --> pool
  shared --> pool
  bg --> pool
```

One Node process. Every route goes through the pipeline in `src/http/route.ts`, and modules talk to each other through the seams in `src/shared/` rather than directly. Every real import between modules is drawn. `refunds`, `events`, `door`, `transfers` and `seats` use the lock and hold helpers that `src/modules/orders/index.ts` exports, and `refunds` gives `events` the work an event cancellation does (`src/modules/events/cancellation.ts`). Orders and promo import each other: checkout locks, checks and records a code through `src/modules/promo/redeem.ts`, which uses the order locks, holds and the discount type of `src/modules/orders/pricing.ts`. `orders` and `events` call the seat store and labels in `src/modules/seats/`, and `seats` gives the stock seam its seat releaser, as `orders` gives it the waitlist promoter. Loops are registered with `registerLoop` by `orders` (three), `auth` and `webhooks` (`src/modules/webhooks/worker.ts`), and `src/server.ts` starts them after the server listens.

### 3. The request pipeline

```mermaid
flowchart TB
  req(["Request: headers in, body not read yet"])
  s1{"Stage 1: bearer token in sessions? userRoute and orgRoute"}
  s2a{"Stage 2: every path id well formed?"}
  s2b{"orgRoute: loadMemberAccess, one statement reads the org, the caller's role and teams. A member?"}
  acc["orgRoute: role and team access go into ctx.access"]
  s2c{"load: every resource the path names exists and is visible?"}
  s3a{"Stage 3: orgRoute, caller's role in roles?"}
  s3b{"authorize passes?"}
  held{"Did the caller send a body?"}
  again["Run stages 1 to 3 again with what is true now"]
  s4{"Stage 4: body or upload, Idempotency-Key, query, limit and cursor valid?"}
  h["Stage 5: handler, lookups, 409 state checks, 402 last"]
  done(["Response"])
  em["Error mapper in app.ts: AppError to its status, stock CHECK to 409, else 500"]
  req --> s1
  s1 -->|"yes, or publicRoute"| s2a
  s1 -->|401| em
  s2a -->|404| em
  s2a -->|"yes, orgRoute"| s2b
  s2a -->|"yes, other routes"| s2c
  s2b -->|404| em
  s2b -->|yes| acc --> s2c
  s2c -->|404| em
  s2c -->|yes| s3a
  s3a -->|403| em
  s3a -->|yes| s3b
  s3b -->|403| em
  s3b -->|yes| held
  held -->|yes| again
  held -->|no| s4
  again -->|"401, 404 or 403"| em
  again -->|passes| s4
  s4 -->|"400 or 413"| em
  s4 -->|yes| h
  h -->|"400, 409 or 402"| em
  h --> done
  em --> done
```

There are three route kinds: `publicRoute` (no token read), `userRoute` (any signed-in user) and `orgRoute` (a path with `:orgId`; the app refuses to start if such a path uses another kind). Stages 1 to 3 run in Fastify's `onRequest` hook, before the body is read, so a caller who should get 401, 404 or 403 never gets a 400 or 409. When the request has a body, stages 1 to 3 run again once it has arrived, so a logout or a role change made in the meantime counts. See `src/http/route.ts` (`runGate`) and `toErrorResponse` in `src/http/app.ts`.

### 4. Buying a ticket

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Pipeline
  participant O as Orders module
  participant DB as PostgreSQL
  C->>P: POST /api/events/:eventId/orders with an Idempotency-Key
  P->>O: createOrder, after the token, event and body checks
  O->>DB: BEGIN, claim the idempotency key
  alt same key and same body seen before
    DB-->>O: the stored response
    O-->>C: the stored response, exactly as first sent
  else a new key
    O->>DB: lockEvent, a place in the event's queue (advisory lock, shared), then the event row FOR SHARE
    O->>DB: lock the ticket types in ascending id, FOR UPDATE, then the promo code row if one is named
    O->>O: seats named for seated types, max_per_order, promo code valid (400), key reused for another body (409), sales window by the clock after the locks (409)
    O->>DB: release lapsed holds, promo code used or exhausted (409), serve the waitlist first
    O->>O: priceOrder: price, fee and tax per ticket fixed now, discount from the promo code
    O->>DB: claim the named seats, reserveStock into held, or 409 seat_unavailable or sold_out
    O->>DB: insert the order (pending, expires_at, five totals), its order_items with per-unit amounts, hold the seats, record the redemption
    O->>DB: store the response under the key, COMMIT without waiting for the disk (frees the ticket type locks)
    O->>DB: flush: wait until the commit is on disk (E11)
    O-->>C: 201 with the pending order, only after the flush
  end
  C->>P: POST /api/orders/:orderId/pay with card_number
  P->>O: payOrder, only the buyer (else 403)
  O->>O: invalid card (400), order not pending (409)
  alt declined card
    O-->>C: 402, the order stays pending and keeps its hold
  else approved card
    O->>DB: BEGIN, lockEvent, lock the ticket types, lock the order row
    O->>DB: transitionOrder pending to paid, only while the hold is live (else expire it and 409)
    O->>DB: commitHeldStock, held becomes sold
    O->>DB: issueTickets, each copies its line's amounts, held seats become sold
    O->>DB: recordPayment, one payment row in ledger_entries
    O->>DB: enqueueWebhookEvent order.paid, in the same transaction
    O->>DB: COMMIT
    O-->>C: 200 with the paid order and its tickets
  end
  Note over O,DB: An unpaid hold lapses at expires_at. The order-expiry loop reads lapsed orders 2,000 at a time and expires them event by event, at most 500 per short transaction, giving stock and seats back.
```

Both steps take their locks in one fixed order (idempotency key, event queue and row, ticket types by ascending id, at most one promo code row, order row), so two transactions never wait on each other. A free order (total 0, after any discount) skips the hold: `placeOrder` reserves into `sold`, issues the tickets and queues `order.paid` at once, with no ledger entry. Order creation is the one transaction that commits without waiting for the disk and then waits for it before answering, so the ticket type locks pass to the next order sooner and nothing a client was told can be lost (`src/db/transaction.ts`, E11). Payment, tickets, the ledger entry and the webhook event commit together or not at all, so a parallel second pay gets 409 and nothing is charged twice. See `src/modules/orders/checkout.ts`, `place.ts`, `pricing.ts`, `payment.ts`, `locks.ts`, `holds.ts` and `ledger.ts`, `src/modules/promo/redeem.ts` and `src/modules/seats/store.ts`.

### 5. Order states

```mermaid
stateDiagram-v2
  [*] --> pending : checkout or waitlist promotion, total above 0
  [*] --> paid : free order, paid at once
  pending --> paid : pay with an approved card while the hold is live
  pending --> cancelled : buyer cancels while the hold is live, or the event is cancelled
  pending --> expired : hold lapsed, found by the sweeper, a request or an event cancellation
  paid --> partially_refunded : refund of some tickets
  paid --> refunded : refund of every live ticket, or the event is cancelled
  partially_refunded --> refunded : refund of the rest, or the event is cancelled
  cancelled --> [*]
  expired --> [*]
  refunded --> [*]
```

`ORDER_TRANSITIONS` in `src/modules/orders/state.ts` is the whole table, and `transitionOrder` is the only statement that changes `orders.status` (with `expireLapsedOrders` beside it, the same change to `expired` for many lapsed orders at once); any other change throws. An order is created only by `insertOrder`, as `pending` or, when free, `paid`. A change out of `pending` must say whether the hold has to be live (pay, cancel), lapsed (expiry) or either (event cancellation), and the database clock decides. Event cancellation is in `src/modules/refunds/event-cancel.ts`, refunds in `src/modules/refunds/refund.ts`.

### 6. Stock and the waitlist

```mermaid
flowchart LR
  avail["available: quantity minus held minus sold"]
  held["held: pending orders"]
  sold["sold: live tickets, comps included"]
  inc["quantity increase"]
  wait{"Someone waiting, event published and not started?"}
  first["First in line gets a one-ticket order"]
  catchupLoop["waitlist-catch-up loop, every 1 s"]
  avail -->|"checkout, total above 0"| held
  avail -->|"free order or CSV import"| sold
  held -->|pay| sold
  held -->|"cancel, or expiry by a request or the sweeper"| wait
  sold -->|"refund voids tickets"| wait
  inc --> wait
  catchupLoop -.-> wait
  wait -->|yes| first
  wait -->|no| avail
  first -->|"total above 0, pending with a hold"| held
  first -->|"free, paid at once"| sold
  held -->|"event cancelled, no promotion"| avail
  sold -->|"event cancelled, no promotion"| avail
  seatRows["Seated ticket type: one seats row per unit, available, held or sold with the counters, freed by releaseStock"]
  held -.- seatRows
```

Stock is two counters on each `ticket_types` row, and the CHECK `ticket_types_stock_check` refuses an oversell. Every unit given back goes through `releaseStock` in `src/shared/stock.ts`, which calls the waitlist promoter in the same transaction, so a released unit goes to the first person waiting before anyone can buy it; checkout also serves the waitlist before it reserves. Event cancellation is the one release that skips promotion: it clears the waitlist instead. The promoter and the catch-up loop are in `src/modules/orders/promoter.ts`, and the expiry paths in `src/modules/orders/holds.ts`.

### 7. Webhooks

```mermaid
sequenceDiagram
  participant A as Module action
  participant DB as PostgreSQL
  participant W as Delivery worker
  participant R as Receiver
  Note over A,DB: Types: order.paid, order.refunded, ticket.checked_in, waitlist.promoted, event.cancelled, ticket.transferred
  A->>DB: BEGIN, the action's own writes
  A->>DB: enqueueWebhookEvent, one webhook_events row and one webhook_deliveries row per subscribed webhook
  A->>DB: pg_notify, then COMMIT (the event commits or rolls back with the action)
  DB-->>W: the notification wakes the worker (also a 1 s poll and a retry timer)
  W->>DB: claim due rows FOR UPDATE SKIP LOCKED, count the attempt, set a lease, write an attempt row
  W->>W: same org, secret decrypts, address allowed after DNS lookup
  W->>R: POST with X-Gatehouse-Timestamp and X-Gatehouse-Signature (HMAC SHA-256), 5 s limit
  R-->>W: a status code, or a timeout or network error
  W->>DB: record the outcome on the attempt row and the delivery, only under its own lease
  alt 2xx
    Note over W,DB: delivered
  else failed, fewer than 5 attempts
    Note over W,DB: retry after WEBHOOK_RETRY_BASE_SECONDS times 2 to the power of (attempt minus 1)
  else fifth failure
    Note over W,DB: failed for good
  end
  Note over W,DB: After a restart, nothing is lost. A claimed attempt already counts, its next try is due at lease end plus backoff, and an unfinished attempt is recorded as lost.
```

The event is written in the action's own transaction (the outbox in `src/shared/webhook-events.ts`), so an action that rolls back sends nothing and a committed one is never lost. Who receives it is decided once, at that moment: an `org` webhook gets every event of its org, a `lead` webhook only events of teams its creator leads. The worker holds no transaction or row lock during the HTTP call, caps attempts in flight per webhook, and no delivery gets more than five attempts. See `src/modules/webhooks/worker.ts`, `sender.ts` (signature) and `address-rules.ts` (which addresses may be called).

### 8. Teams and access

```mermaid
flowchart TB
  req(["orgRoute request from a member"])
  pipe["Pipeline: loadMemberAccess, role and teams in one statement, into ctx.access, again after a held-back body"]
  owner{"Role is owner?"}
  inTeam{"Staff in at least one team?"}
  ownerAll["Owner: sees and manages everything"]
  open["Staff in no team: sees every event, leads nothing"]
  cov["Covered: events with no team, or a team in the subtree of one of the caller's teams"]
  led["Led: events of a team in the subtree of a team the caller leads"]
  write["Every write: lockAccess first, reads the role and teams again under a lock"]
  covers["Needs covers, else 404: events, promo codes, the org's orders, door routes, seeing an order to refund"]
  leads["Needs leads, else 403: refunds, ledger, webhooks, team members, sub-teams, moving an event between teams"]
  req --> pipe --> owner
  owner -->|yes| ownerAll
  owner -->|"no, staff"| inTeam
  inTeam -->|no| open
  inTeam -->|yes| cov
  cov -->|"if lead somewhere"| led
  cov -.-> covers
  led -.-> leads
  ownerAll -.-> covers
  ownerAll -.-> leads
  pipe -.-> write
```

`src/shared/access.ts` and `src/shared/access-rules.ts` are the only places team rules live; modules ask `canSee`, `coveredEventsSql`, `leads`, `mayHandleMoney` and `isLeadAnywhere`. The pipeline loads the caller's access once per gate pass (`src/http/route.ts`), and each write transaction calls `lockAccess` first: it share-locks the team tree and the caller's membership row, so a removal, a role change or a team move waits for the write to finish. Seeing is answered with 404 and leading with 403, so a caller cannot learn that an event outside their teams exists. Team routes and tree locks are in `src/modules/teams/`.

### 9. The data model

```mermaid
erDiagram
  users ||--o{ sessions : "signs in with"
  users ||--o{ memberships : "joins"
  orgs ||--o{ memberships : "has"
  orgs ||--o{ teams : "has"
  teams |o--o{ teams : "parent of"
  teams ||--o{ team_memberships : "has"
  memberships ||--o{ team_memberships : "placed in teams by"
  orgs ||--o{ events : "runs"
  teams |o--o{ events : "owns"
  events ||--o| event_covers : "has"
  events ||--o{ ticket_types : "sells"
  users ||--o{ orders : "places"
  events ||--o{ orders : "for"
  orders ||--|{ order_items : "has"
  ticket_types ||--o{ order_items : "ordered in"
  orders |o--o{ tickets : "issues"
  ticket_types ||--o{ tickets : "of"
  orders ||--o{ refunds : "refunded by"
  refunds |o--o{ tickets : "voids"
  orders ||--o{ ledger_entries : "paid in"
  refunds ||--o| ledger_entries : "recorded as"
  ticket_types ||--o{ waitlist_entries : "waited for in"
  users ||--o{ waitlist_entries : "waits in"
  orgs ||--o{ webhooks : "has"
  users |o--o{ webhooks : "created"
  orgs ||--o{ webhook_events : "outbox of"
  webhook_events ||--o{ webhook_deliveries : "queued as"
  webhooks ||--o{ webhook_deliveries : "receives"
  webhook_deliveries ||--o{ webhook_delivery_attempts : "tried in"
  users ||--o{ idempotency_keys : "owns"
  ticket_types ||--o{ seats : "has, when seated"
  orders |o--o{ seats : "holds"
  order_items ||--o{ order_seats : "names"
  seats ||--o{ order_seats : "named in"
  seats |o--o| tickets : "sold as"
  events ||--o{ promo_codes : "has"
  promo_codes ||--o{ promo_redemptions : "redeemed in"
  orders ||--o| promo_redemptions : "uses"
  users ||--o{ promo_redemptions : "redeems"

  users {
    uuid id PK
    text email
    text name
    text password_hash
  }
  sessions {
    uuid id PK
    bytea token_hash
    uuid user_id FK
    timestamptz expires_at
  }
  login_attempts {
    bigint id PK
    text email
    timestamptz attempted_at
  }
  orgs {
    uuid id PK
    text name
    text slug
  }
  memberships {
    uuid org_id PK, FK
    uuid user_id PK, FK
    text role "owner or staff"
  }
  teams {
    uuid id PK
    uuid org_id FK
    uuid parent_team_id FK
    text name
  }
  team_memberships {
    uuid team_id PK, FK
    uuid user_id PK, FK
    uuid org_id FK
    text role "lead or member"
  }
  events {
    uuid id PK
    uuid org_id FK
    uuid team_id FK "null for no team"
    text status
    timestamptz starts_at
    integer tax_rate_bps
  }
  event_covers {
    uuid event_id PK, FK
    text content_type
    bytea bytes
  }
  ticket_types {
    uuid id PK
    uuid event_id FK
    integer price_cents
    integer fee_cents
    boolean seated
    integer quantity
    integer held
    integer sold
  }
  orders {
    uuid id PK
    uuid user_id FK
    uuid event_id FK
    text status
    bigint subtotal_cents
    bigint discount_cents
    bigint fees_cents
    bigint tax_cents
    bigint total_cents "subtotal minus discount plus fees and tax"
    timestamptz expires_at
  }
  order_items {
    uuid order_id PK, FK
    uuid ticket_type_id PK, FK
    integer quantity
    integer unit_price_cents
    integer unit_discount_cents
    integer unit_fee_cents
    integer unit_tax_cents
  }
  tickets {
    uuid id PK
    uuid order_id FK "null for an import"
    uuid ticket_type_id FK
    text code
    text status
    text holder_email
    integer price_cents
    integer discount_cents
    integer fee_cents
    integer tax_cents
    integer refunded_cents "set when void"
    integer transfer_count "0 to 3"
    uuid seat_id FK "null when not seated"
    uuid refund_id FK
  }
  refunds {
    uuid id PK
    uuid order_id FK
    bigint amount_cents
    bigint fees_cents
    bigint tax_cents
    text reason
  }
  ledger_entries {
    uuid id PK
    uuid order_id FK
    uuid refund_id FK
    text type "payment or refund"
    bigint amount_cents
    bigint fees_cents
    bigint tax_cents
  }
  waitlist_entries {
    uuid id PK
    uuid ticket_type_id FK
    uuid user_id FK
    bigint seq "place in line"
  }
  webhooks {
    uuid id PK
    uuid org_id FK
    text url
    text scope "org or lead"
    uuid created_by FK
  }
  webhook_events {
    uuid id PK
    uuid org_id FK
    text type
    jsonb payload
  }
  webhook_deliveries {
    uuid id PK
    uuid event_id FK
    uuid webhook_id FK
    text status
    integer attempts
    timestamptz next_attempt_at
  }
  webhook_delivery_attempts {
    uuid id PK
    uuid delivery_id FK
    integer attempt
    integer status_code
  }
  idempotency_keys {
    uuid user_id PK, FK
    text operation PK
    text key PK
    text fingerprint
    jsonb response_body
  }
  seats {
    uuid id PK
    uuid ticket_type_id FK
    text label
    text status "available, held or sold"
    uuid order_id FK
    uuid ticket_id FK
  }
  order_seats {
    uuid order_id PK, FK
    uuid seat_id PK, FK
    uuid ticket_type_id FK
  }
  promo_codes {
    uuid id PK
    uuid event_id FK
    text code
    text discount_type "percent or amount"
    bigint discount_value
    bigint max_redemptions
  }
  promo_redemptions {
    uuid order_id PK, FK
    uuid promo_code_id FK
    uuid user_id FK
    timestamptz released_at
  }
```

Every table here is created in `migrations/0001_initial_schema.sql`, except `teams` and `team_memberships` and the `team_id`, `created_by` and `scope` columns, which `migrations/0600_teams.sql` adds, and the Addendum B parts: the fee, tax, discount and refunded amounts (`0700_fees_and_tax.sql`), `promo_codes` and `promo_redemptions` (`0710_promo_codes.sql`), `seats`, `order_seats` and the ticket's seat (`0720_reserved_seats.sql`), and `transfer_count` (`0730_ticket_transfers.sql`). A ticket's amounts are copied from its order line when it is issued, and an order's five totals are the sums of the same per-ticket amounts (`src/modules/orders/pricing.ts`). A team and a team membership point at their org together with their own id, so a row can never reach a team of another org. `ledger_entries` is append-only by trigger, holds at most one `payment` per order and one entry per refund, and the API's role may only read and insert it. `login_attempts` stands alone: failed logins by email, for the login limit.

## Layout

```
docker-compose.yml        init (writes secrets), db, migrate (one-shot), api
Dockerfile                multi-stage: tsc build, runtime deps only, runs as user node
migrations/               NNNN_name.sql, applied by the migrate service before the API starts
src/server.ts             start order, module registration, shutdown
src/config.ts             getConfig(): environment and secrets
src/db/pool.ts            db (pool), Tx, Queryable
src/db/tx.ts              withTransaction, isUniqueViolation, pgErrorCode
src/db/migrate.ts         migration runner, the API's database role, start-up waits
src/db/int8.ts            bigint to number, refused past 2^53 - 1
src/setup-database.ts     entry point of the migrate service
src/http/app.ts           Fastify instance, error body, 404, request log
src/http/route.ts         publicRoute, userRoute, orgRoute: the pipeline
src/http/errors.ts        AppError and one helper per status
src/http/validate.ts      v.object, v.string, ... input schemas
src/http/pagination.ts    limit, signed cursors, {items, next_cursor}
src/http/auth.ts          authenticate, loadMembership, findMembership
src/http/multipart.ts     reads one uploaded file from a multipart body
src/http/health.ts        GET /api/health
src/http/headers.ts       response header values, percent-encoded outside printable ASCII
src/http/client-signal.ts a signal aborted when the client leaves before the response
src/shared/ids.ts         newId, isUuid, newSessionToken, hashSessionToken, newTicketCode, newWebhookSecret
src/shared/time.ts        toIso, toIsoRequired, parseTimestamp
src/shared/limits.ts      MAX_PRICE_CENTS, MAX_TICKET_QUANTITY, MAX_PER_ORDER
src/shared/rows.ts        one TypeScript interface per table
src/shared/serializers.ts row to JSON for every object in DECISIONS "Shapes"
src/shared/stock.ts       seam: reserve, commit and release stock; waitlist promoter; seat releaser
src/shared/webhook-events.ts  seam: enqueueWebhookEvent (the outbox)
src/shared/loops.ts       seam: background loop registry
src/shared/access.ts      seam: team access (the only place team rules live)
src/shared/access-rules.ts  the team rules that need no database, used through access.ts
src/shared/process-faults.ts  log an uncaught error and keep the process up
src/shared/safe-error.ts  describeError: what may be logged about an error
src/modules/<name>/index.ts   exports register(app); one folder per module
```

Modules: `auth`, `orgs` (orgs and members), `events` (events, ticket types, public routes), `orders` (orders, payments, idempotency, expiry), `refunds` (refunds, ledger route, waitlist routes), `door` (check-in, attendees, CSV, covers), `webhooks` (routes and the delivery worker), `teams` (teams and team members; the access rules are in `src/shared/access.ts`), `promo` (promo codes, Addendum B part 1), `transfers` (reading and passing on a ticket, Addendum B part 4).

Rules for a module:

- Add routes only inside your `register(app)`, with the route helpers below. Never call `app.get` or `app.route` directly: that would skip the pipeline.
- Import from `src/http`, `src/db` and `src/shared`. Do not import another module's files; the exceptions in the code are the order functions exported by `src/modules/orders`, `setEventCancelHandler` from `src/modules/events`, and the two-way link between orders and promo (see [Orders module](#orders-module)). If two modules need the same thing, it belongs in `src/shared` (tell the lead).
- Return objects only through the serializers in `src/shared/serializers.ts`.
- SQL is plain text with `$1` parameters. Never build SQL from input.
- The code is CommonJS: write imports without a file extension (`import { db } from '../../db/pool'`).

## Start and stop

The one-shot `migrate` service (`node dist/setup-database.js`) connects as the owner of the schema, applies the migrations under an advisory lock, and creates the role the API runs with. `server.ts` then reads the config, waits for the database and for every migration to be applied, refuses to go on if its database role is a superuser or owns a table, prepares the password hashing, registers the modules, listens on port 8080 and then starts the background loops. `/api/health` therefore answers only when the app is ready. On SIGTERM it stops accepting requests, waits for the loops, and closes the pool.

## Configuration

`getConfig()` in `src/config.ts`:

| Field | Source | Default |
|---|---|---|
| `orderHoldSeconds` | `ORDER_HOLD_SECONDS` | 600 |
| `webhookRetryBaseSeconds` | `WEBHOOK_RETRY_BASE_SECONDS` (may be a decimal) | 2 |
| `webhookAllowedHosts` | `WEBHOOK_ALLOWED_HOSTS`, split on commas, lower-cased | `[]` |
| `db.*` | `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME`, `DB_PASSWORD_FILE`, `DB_POOL_MAX` | pool of 30 |
| `deriveKey(purpose)` | `APP_KEY_FILE` | none |

No credential is written in the repo. The compose `init` service writes three random secrets the first time the stack starts, each in its own volume: the database owner's password (seen by `db` and `migrate`), the API's database password (`migrate` and `api`) and the application key (`api` only). The API connects as `gatehouse_app`: rows only (SELECT, INSERT, UPDATE, DELETE; on `ledger_entries` only SELECT and INSERT), no schema changes. A statement that needs more than that belongs in a migration. `deriveKey('some-purpose')` gives a module its own 32-byte key from the application key.

## The request pipeline

Every route is declared with one of three helpers from `src/http/route.ts`. Each request passes the same stages in the same order, which is the order of DECISIONS D1:

| Stage | Answer | What runs |
|---|---|---|
| 1 | 401 | The bearer token is looked up in `sessions` (`userRoute`, `orgRoute`). |
| 2 | 404 | Every path parameter must be a well-formed id. `orgRoute` loads the org and the caller's membership (a non-member gets 404). Then your `load` fetches every other resource the path names and throws `notFound()`. |
| 3 | 403 | `orgRoute` checks the caller's role against `roles`. Then your `authorize` may throw `forbidden()`. |
| 4 | 400, 413 | The JSON body or the upload, the `Idempotency-Key` header, the query string, `limit` and `cursor`. |
| 5 | 400 (lookups), 409, 402 | Your `handler`. |

Stages 1 to 3 run before the request body is read. The handler receives its input only after they pass, so the order cannot be got wrong by accident. Keep it that way: `load`, `authorize` and the handler get no request object, only `ctx`. When a request carries a body, stages 1 to 3 run a second time once the whole body has arrived, because the caller decides when that is: a logout, a removal or a demotion in between then takes effect. So `load` and `authorize` can run twice for one request and must only read. A path with `:orgId` must be declared with `orgRoute`; the app refuses to start otherwise. Header values returned through `raw()` are percent-encoded outside printable ASCII.

| Helper | Caller | Context |
|---|---|---|
| `publicRoute(app, spec)` | anyone; the Authorization header is ignored | `ctx.user` is `null` |
| `userRoute(app, spec)` | any signed-in user | `ctx.user` |
| `orgRoute(app, spec)` | a member of the org named by `:orgId`, with a role in `spec.roles` | `ctx.user`, `ctx.org`, `ctx.role`, `ctx.access` |

Spec fields:

| Field | Meaning |
|---|---|
| `method`, `path` | `path` starts with `/api/`. Every `:param` is an id; anything that is not a UUID is a 404. Read them from `ctx.params`. |
| `roles` | `orgRoute` only. `ANY_MEMBER` or `OWNER_ONLY`. |
| `load(ctx)` | Stage 2. Returns the path resources; the handler gets them as `ctx.res`. Scope every query to `ctx.org.id` or `ctx.user.id`. |
| `authorize(ctx)` | Stage 3. For a 403 that depends on what `load` found, for example paying an order that is not yours. |
| `body` | A `v.object({...})` schema. The route then requires `Content-Type: application/json` and a JSON object. Result in `ctx.body`. |
| `query` | A `v.query({...})` schema for named query parameters. Result in `ctx.query`. |
| `paginated: true` | Reads `limit` and `cursor` into `ctx.page`; `ctx.paginate(rows, serialize)` builds the response. |
| `idempotencyKey: true` | Requires the header (1 to 255 printable ASCII). Result in `ctx.idempotencyKey`. In `load` and `authorize` the header as it was sent (not validated yet, or `null`) is `ctx.sentIdempotencyKey`, for a 404 that depends on whether the request repeats an earlier one. |
| `upload: { field: 'file', maxFileBytes }` | The route takes `multipart/form-data`. Result in `ctx.file` (`{ filename, declaredType, data }`). A bigger file is a 413. A body that is not complete, well-formed multipart with a part named by `field` is a 400. |
| `emptyBody: true` | The route takes no body: nothing, JSON whitespace, `{}` or JSON `null` passes; malformed JSON, any field or any other value is 400. Without it a body is ignored. Publish and cancel use it. |
| `handler(ctx)` | Returns `ok(body)`, `created(body)`, `noContent()` or `raw(status, contentType, data, headers)`. |

### A complete example

```ts
import type { FastifyInstance } from 'fastify';
import { db } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import { conflict, notFound } from '../../http/errors';
import { ANY_MEMBER, ok, orgRoute } from '../../http/route';
import { v } from '../../http/validate';
import type { EventRow } from '../../shared/rows';
import { serializeEvent } from '../../shared/serializers';

async function loadEvent(orgId: string, eventId: string): Promise<EventRow> {
  const event = await db.maybeOne<EventRow>('SELECT * FROM events WHERE id = $1 AND org_id = $2', [eventId, orgId]);
  if (!event) throw notFound();
  return event;
}

export function register(app: FastifyInstance): void {
  // PATCH /api/orgs/{orgId}/events/{eventId}
  orgRoute(app, {
    method: 'PATCH',
    path: '/api/orgs/:orgId/events/:eventId',
    roles: ANY_MEMBER,
    load: async (ctx) => ({ event: await loadEvent(ctx.org.id, ctx.params.eventId as string) }),
    body: v.object({
      title: v.optional(v.string({ min: 1, max: 200 })),
      description: v.optional(v.string({ max: 10_000 })),
    }),
    handler: async (ctx) => {
      const updated = await withTransaction(async (tx) => {
        const event = await tx.one<EventRow>('SELECT * FROM events WHERE id = $1 FOR UPDATE', [ctx.res.event.id]);
        if (event.status === 'cancelled') throw conflict('event_cancelled', 'The event is cancelled');
        return tx.one<EventRow>(
          'UPDATE events SET title = COALESCE($2, title), description = COALESCE($3, description) WHERE id = $1 RETURNING *',
          [event.id, ctx.body.title ?? null, ctx.body.description ?? null],
        );
      });
      return ok({ event: serializeEvent(updated) });
    },
  });

  // GET /api/orgs/{orgId}/events
  orgRoute(app, {
    method: 'GET',
    path: '/api/orgs/:orgId/events',
    roles: ANY_MEMBER,
    paginated: true,
    handler: async (ctx) => {
      const rows = await db.rows<EventRow>(
        'SELECT * FROM events WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
        [ctx.org.id, ctx.page.after, ctx.page.limit + 1],
      );
      return ok(ctx.paginate(rows, serializeEvent));
    },
  });
}
```

What that gives without more code: no token is 401; a non-member, a malformed id or an event of another org is 404; a bad body is 400 (unknown field, wrong type, too long, a NUL character, invalid UTF-8, not an object, wrong content type); a body over 1 MB is 413; the 409 comes last.

### Errors

Throw from anywhere in a request. `src/http/errors.ts`:

```ts
validationError(message?)            // 400 validation_error
badRequest(code, message)            // 400 invalid_local_time | invalid_card | max_per_order_exceeded | unsupported_media_type
unauthenticated(message?)            // 401
paymentDeclined(message?)            // 402
forbidden(message?)                  // 403
notFound(message?)                   // 404
conflict(code, message)              // 409 with one of the spec's codes
payloadTooLarge(message?)            // 413
rateLimited(retryAfterSeconds)       // 429 with Retry-After
```

The codes are a TypeScript union, so a misspelled code does not compile. Anything else that is thrown is logged (without messages that could quote data) and answered as `500 internal_error`. Two safety nets in `app.ts`: a PostgreSQL "data exception" (class 22) is answered as 400, and a violation of the stock CHECK as 409 `sold_out`. Do not rely on them; validate first.

Never put a rejected value into an error message.

### Validation

`src/http/validate.ts`:

```ts
v.object({ ... })                    // strict: an unknown key is a 400 (D2)
v.query({ ... })                     // for query strings: unknown keys are ignored
v.string({ min?, max, pattern?, patternHint? })   // length in code points; rejects NUL and broken Unicode
v.email()                            // ASCII only, lower-cased, at most 254 characters, not trimmed (D4, D11)
v.int({ min, max })                  // a JSON whole number; strings are rejected
v.boolean()
v.oneOf(['owner', 'staff'])
v.uuid()                             // an id named in a body; a bad one is a 400
v.timestamp()                        // needs Z or an offset; returns a Date (D3)
v.array(item, { min?, max })
v.optional(schema)                   // key may be absent: undefined
v.optional(schema, defaultValue)
v.nullable(schema)                   // JSON null allowed
v.custom((value, reject) => ...)     // anything else; call reject('must be ...') for a 400
```

For a PATCH field that can be cleared, use `v.optional(v.nullable(...))`: `undefined` means not sent, `null` means clear.

### Pagination

Every listable table has a `seq` column (an identity, so creation order). A list reads `WHERE seq > ctx.page.after ORDER BY seq LIMIT ctx.page.limit + 1`, and `ctx.paginate(rows, serialize)` returns `{items, next_cursor}`. The rows must have a numeric `seq` property; when the order comes from a joined table, select that table's seq `AS seq`. To add fields beside the list (the ledger summary), spread it: `ok({ ...ctx.paginate(rows, serializeLedgerEntry), summary })`.

`limit` follows D8 (default 50, above 100 treated as 100, anything else a 400). The cursor is opaque: an HMAC tag plus the last seq encrypted under that tag, so it does not show a row number. It is bound to the list and to the caller: `GET` (a HEAD request uses its GET's cursors), the exact path with its ids, the validated `query` object (the filters declared with `v.query`), the caller's user id and, on an org route, the org id. A cursor from another list, from the same list with another filter value, issued to another caller, or one the server did not issue, is a 400. A different `limit` is fine. Declare every filter of a list in `query`, and return a filter in one form (for example lower-cased) so equal filters bind equally.

### Database access

```ts
db.query / db.rows / db.maybeOne / db.one          // one statement on the pool
withTransaction(async (tx) => { ... }, options?)    // BEGIN ... COMMIT; a throw rolls back
isUniqueViolation(err, 'orgs_slug_key')             // to turn a unique index into a 409
```

`withTransaction` runs the callback again from the start after a deadlock (40P01) or a serialization failure (40001), up to 6 tries. The callback must therefore only touch the database. If you take a connection yourself with `getPool().connect()`, release it exactly once, and with `release(true)` after any failure; a lost connection rejects the statement in progress and never ends the process (F50). `bigint` columns arrive as JavaScript numbers and timestamps as `Date`. A `bigint` past 2^53 - 1 makes the query fail instead of being rounded (`src/db/int8.ts`). `SUM` over a `bigint` column returns `numeric`, which arrives as a string: write `SUM(amount_cents)::bigint` to get a checked number. Validate `price_cents`, `quantity` and `max_per_order` against `MAX_PRICE_CENTS`, `MAX_TICKET_QUANTITY` and `MAX_PER_ORDER` from `src/shared/limits.ts`; those caps keep every total exact.

**When a transaction waits for the disk.** The steps of a transaction are in `src/db/transaction.ts` (`runTransaction`; `withTransaction` binds it to the pool). Every transaction waits inside COMMIT until its part of the write-ahead log is on disk, and holds its row locks until then. One option changes that: `withTransaction(fn, { flush: 'after-commit' })` opens with `BEGIN; SET LOCAL synchronous_commit = off`, commits without waiting, and then waits on the same connection with `SELECT pg_logical_emit_message(false, 'gatehouse', '', true)` (the last argument is the wait; PostgreSQL 17; any role may call it) before it returns. The row locks are free as soon as COMMIT returns; the caller gets its result, and so answers its client, only once the commit is on disk. If the wait fails after the commit, the callback is never run again and the wait is repeated on up to three fresh connections; after a wait that succeeds there, `options.survived` reads back on that connection that what the transaction wrote is still in the database (a crash and recovery between the commit and the first wait would have discarded it; order creation checks its order and its idempotency key, `orderSurvived` in `src/modules/orders/commit.ts`). If no wait succeeds, or the work is gone, `withTransaction` throws `DurabilityNotConfirmed`, which order creation answers as 503 `service_unavailable`, never 500 and never 201. `withTransaction` is `transactionRunner` (in `transaction.ts`) bound to the pool, so the options a caller passes are the options the steps receive. A callback can register a step with `tx.beforeCommit(fn)`; it runs after the callback has returned, as the last thing before COMMIT (a waitlist promotion starts its hold there). Only order creation uses it (E11, and item 4 under "One place each" in the orders module). Do not use it for a transaction whose caller does something outside the database before the function returns, and do not set `synchronous_commit` anywhere else: `tests/regression/orders-commit-flush.test.mjs` fails if another file does.

### Logging

What is logged, what is kept out of the logs and how the service is watched is in [`OBSERVABILITY.md`](OBSERVABILITY.md).
The rules for module code are below.

One line per request: method, route pattern, status, milliseconds. Never the URL, headers or body. Do not log request data yourself. A token, password, card number, webhook secret or ticket code must never reach a log line. To log a caught error use `describeError(err)` from `src/shared/safe-error.ts` under a key other than `err`.

## Seams

### Serializers (`src/shared/serializers.ts`)

```ts
serializeUser(row)                    serializeOrg(row)
serializeOrgWithRole(row)             serializeMember(userRow, role)      // {user, role}
serializeEvent(row)                   serializeTicketType(row)            // remaining = quantity - held - sold
serializeOrder(row, now?)             // row read with ORDER_SELECT (adds items)
serializeTicket(row)                  serializeTicketWithoutCode(row)     // the second for webhooks
serializeAttendee(row)                // ticket plus ticket_type_name
serializeRefund(row)                  serializeLedgerEntry(row)
serializeWebhook(row)                 serializeDeliveryAttempt(row)
remainingStock(row)                   effectiveOrderStatus(row, now?)     coverUrl(eventId)
```

Read orders with `` `${ORDER_SELECT} WHERE o.id = $1` `` (rows are `OrderWithItemsRow`). `serializeOrder` shows a pending order whose `expires_at` has passed as `expired`, even before the sweeper has changed the row.

### Stock (`src/shared/stock.ts`)

Stock is two counters on the `ticket_types` row: `held` (pending orders) and `sold` (live tickets, comps included). `remaining = quantity - held - sold`, and the CHECK `ticket_types_stock_check` refuses `held + sold > quantity`.

```ts
reserveStock(tx: Tx, ticketTypeId: string, units: number, into: 'held' | 'sold'): Promise<boolean>
commitHeldStock(tx: Tx, ticketTypeId: string, units: number): Promise<void>          // held -> sold when an order is paid
releaseStock(tx: Tx, release: { ticketTypeId: string; units: number; from: 'held' | 'sold'; promote?: boolean }): Promise<void>
stockIncreased(tx: Tx, ticketTypeId: string): Promise<void>                          // after a quantity increase
setWaitlistPromoter(fn: (tx: Tx, ticketTypeId: string) => Promise<void>): void
```

- `reserveStock` returns `false` and changes nothing when fewer than `units` remain (answer 409 `sold_out`).
- `releaseStock` is the only way stock is given back: order cancel, order expiry, refunds and event cancellation all call it. It lowers the counter and then calls the waitlist promoter in the same transaction. Event cancellation passes `promote: false`.
- The promoter does nothing until the orders module calls `setWaitlistPromoter` in its `register`. It must promote as many waiting users as units remain, and nobody when the waitlist is empty, the event is not published or the event has started (D34; the ticket type's own sales window does not matter).
- Each call locks the ticket type row until the transaction ends. A transaction that touches several ticket types must take them in ascending id order.
- A seated ticket type (Addendum B) has the same counters, and they stay the source of `remaining`. `releaseStock` also frees the same number of seat rows through the function registered with `setSeatReleaser` (the seats module); see "Seats module".
- The counters change only when a hold is released, and the expiry sweeper does that up to a second after `expires_at`. D29 wants `remaining`, new orders and the waitlist to be right at request time, so the orders module should release the lapsed holds of the ticket types it is about to touch (inside the same transaction, before `reserveStock`) instead of waiting for the sweeper.

### Webhook outbox (`src/shared/webhook-events.ts`)

```ts
enqueueWebhookEvent(
  tx: Tx,
  event: { orgId: string; eventId: string; type: WebhookEventType; data: Record<string, unknown> },
): Promise<{ eventId: string; deliveries: number }>
```

Call it inside the transaction of the triggering action. It writes one `webhook_events` row and one `webhook_deliveries` row per webhook of that org subscribed to the type, so the event commits or rolls back with the action. `data` is built with the serializers (D41). Every key named `code` is removed from it, at any depth. When at least one delivery was queued it also sends `pg_notify('gatehouse_webhook_deliveries', eventId)` (constant `WEBHOOK_NOTIFY_CHANNEL`), which listeners receive at commit.

The webhooks module owns the rest: the worker claims due `webhook_deliveries` rows with `FOR UPDATE SKIP LOCKED` (`status = 'pending' AND next_attempt_at <= now()`, with `locked_until` as the claim), sends, writes one `webhook_delivery_attempts` row per try, and sets `attempts`, `next_attempt_at`, `status` and `completed_at`. The delivery body is `{id: event.id, type, created_at, data: payload}`.

### Team access (`src/shared/access.ts`)

Addendum A. Every team rule is here; a module never queries `teams` or `team_memberships` for access itself. The pipeline puts the caller's `Access` in `ctx.access` on every `orgRoute` (in `load`, `authorize` and the handler). Routes keep `roles`; team rules go in `load` (an event the caller cannot see is `notFound()`) and `authorize` (seen but not allowed is `forbidden()`).

```ts
interface Access { orgId; userId; role; unrestricted: boolean; covered: ReadonlySet<string>; led: ReadonlySet<string> }

loadMemberAccess(q, orgId, userId): Promise<MemberAccess>   // the pipeline calls this: org, role and access in one statement (F61)
loadAccess(q, orgId, userId, role): Promise<Access>   // for a role read a moment earlier; no query for an owner
canSee(access, teamId | null): boolean                // unrestricted, or no team, or a covered team
leads(access, teamId | null): boolean                 // a led team; false for no team and for an owner
mayHandleMoney(access, teamId | null): boolean        // an owner, or leads(): refunds, ledger entries
isLeadAnywhere(access): boolean                       // may use the ledger and webhook routes at all (with the owner role)
coveredEventsSql(access, 'e.team_id', firstParam)     // {sql, params}: list filter, "the caller may see this event"
ledEventsSql(access, 'e.team_id', firstParam)         // {sql, params}: list filter, "the caller may handle this event's money"
lockAccess(tx, orgId, userId): Promise<Access>        // first statement of a write: lock the caller, read again, 404 if gone
queueOnMembers(tx, orgId, members): Promise<void>     // before locking membership rows for a change: a place in line per member
lockTeamTree(tx, orgId): Promise<void>                // teams module only: before creating, moving or deleting a team
```

- Single rows: `if (!canSee(ctx.access, event.team_id)) throw notFound()` in `load`.
- Lists: `const seen = coveredEventsSql(ctx.access, 'e.team_id', 3)` then `... AND ${seen.sql}` with `[...yourParams, ...seen.params]`. Both list helpers always use exactly two parameters and read the caller's role and teams inside your statement, so the rows and the teams are one snapshot. The covered form is always true for an owner and for staff in no team. The led form is always true only for an owner (the statement checks the role itself, so do not branch) and never holds for an event with no team.
- Writes: `const access = await lockAccess(tx, orgId, ctx.user.id)` first in the transaction, then check `access.role`, `canSee` or `leads` again and answer 404 or 403 as the pipeline would. It replaces the per-module caller locks.
- An event's team is `EventRow.team_id` (null for none) and `team_id` on every serialized event.

### Background loops (`src/shared/loops.ts`)

```ts
registerLoop(spec: { name: string; intervalMs: number; run: () => Promise<void> }): { wake(): void }
```

Call it in your `register(app)`. `server.ts` starts every loop after the server listens and stops them on shutdown, waiting for a run in progress. `run` is one pass; a throw is logged and the loop carries on. `wake()` ends the current pause.

### Auth helpers (`src/http/auth.ts`)

```ts
authenticate(req): Promise<AuthUser>                                   // used by the pipeline
loadMembership(orgId, userId): Promise<{ org: OrgRow; role: Role }>    // throws notFound()
findMembership(orgId, userId): Promise<{ org: OrgRow; role: Role } | null>
```

`findMembership` is for user routes whose access depends on org membership, for example `GET /api/orders/{orderId}` (the buyer, or a member of the event's org).

## Identity (auth and orgs modules)

Built in step 2; other modules use it only through the pipeline (`ctx.user`, `ctx.org`, `ctx.role`).

- `src/modules/auth/passwords.ts`: argon2id from `node:crypto` (19 MiB, 2 passes, 1 lane), stored as a PHC string. At most 4 hashes run at once and up to 500 wait in line, so a burst of logins cannot take the worker threads or the memory other routes need; a full line is a 429 with `Retry-After` (overload protection, not a rate limit). `verifyPassword(password, null)` does a full hash against a throwaway value made at startup, so an unknown email costs the same time as a wrong password from the first request on.
- `src/modules/auth/sessions.ts`: a session token is 256 random bits; `sessions.token_hash` holds only its SHA-256; it lasts 24 hours; logout deletes the row.
- `src/modules/auth/login-limit.ts`: the D12 limit. Failures are rows in `login_attempts`; recording one takes a per-email advisory lock, so exactly 11 concurrent wrong attempts get 401 and the rest 429.
- `src/modules/orgs/index.ts`: org and member routes. Changing or removing a member locks the org's owner rows and the target's row in one pass, in ascending user id (the order every transaction locks membership rows in), and counts the other owners inside the lock (D43).
- `ctx.user` is `{ id, email, name, created_at, sessionId }`. A buyer's `holder_email` and `holder_name` come from `ctx.user.email` and `ctx.user.name`.
- A loop named `auth-cleanup` deletes expired sessions and old login attempts once a minute.

## Tables

Created in `migrations/0001_initial_schema.sql`. Later migrations: `0002` accepts local times with or without seconds; `0003` keeps sales windows to the millisecond; `0200` stores idempotent responses as sent (`json`, not `jsonb`); `0300` makes void tickets final; `0301` stamps a ledger entry with its write time; `0500` marks deleted webhooks instead of removing them and adds a delivery lease; `0501` orders delivery attempts as they finished; `0600` adds `teams`, `team_memberships`, `events.team_id` and `webhooks.created_by` and `scope`; `0700` adds the fee, the tax rate and the per-ticket and per-order amounts (Addendum B part 2); `0710` adds `promo_codes` and `promo_redemptions` (Addendum B part 1); `0730` adds a ticket's transfer count and the `ticket.transferred` webhook event (Addendum B part 4). Each column has a matching field in `src/shared/rows.ts`.

| Table | Holds | Notes |
|---|---|---|
| `users` | accounts | `email` stored lower-cased, unique index `users_email_key` |
| `sessions` | bearer tokens | only `token_hash` (SHA-256); `expires_at` |
| `login_attempts` | failed logins | `(email, attempted_at)` for the 60 second window |
| `orgs` | organizations | unique index `orgs_slug_key` |
| `memberships` | org, user, role | primary key `(org_id, user_id)` |
| `events` | events | `starts_at_local` and `ends_at_local` are text, stored exactly as sent (`YYYY-MM-DDTHH:mm` or with `:ss`, D18); `status`; `has_cover` |
| `event_covers` | cover image bytes | one row per event; set `events.has_cover` in the same transaction |
| `ticket_types` | ticket types and stock | `held`, `sold`, CHECK `ticket_types_stock_check` |
| `orders` | orders | `org_id` copied from the event; `expires_at`; `source` (`checkout` or `waitlist`) |
| `order_items` | one row per ticket type on an order | per ticket, fixed at order time: `unit_price_cents`, `unit_discount_cents`, `unit_fee_cents`, `unit_tax_cents` |
| `tickets` | tickets | `order_id` null for an import; unique `code`; `price_cents`, `discount_cents`, `fee_cents`, `tax_cents` copied from the order line; `refunded_cents` once void; `refund_id` |
| `idempotency_keys` | stored responses | primary key `(user_id, operation, key)`; `fingerprint`, `response_status`, `response_body` |
| `refunds` | refunds | `ticket_ids uuid[]`; `reason` (`refund` or `event_cancelled`) |
| `ledger_entries` | payments and refunds | append-only by trigger; at most one `payment` per order and one entry per refund, by unique index |
| `waitlist_entries` | waitlist | a row is deleted on leave or promotion; unique `(ticket_type_id, user_id)` |
| `webhooks` | registrations | `events text[]`, `secret` |
| `webhook_events` | the outbox | one row per triggering action; `payload` is the `data` object |
| `webhook_deliveries` | one per event and webhook | `status`, `attempts`, `next_attempt_at`, `locked_until` |
| `webhook_delivery_attempts` | one per HTTP attempt | `attempt`, `status_code` (null without a response) |

Things to know:

- `id` is a random UUID with a database default. `seq` is the hidden creation order. Never return `seq`.
- Columns typed `timestamptz(0)` (`starts_at`, `ends_at`, `orders.expires_at`) store whole seconds. `sales_start` and `sales_end` are `timestamptz(3)`: `v.timestamp()` keeps an input's fraction to the millisecond, so compare the parsed `Date` values as they are and store them as they are; the serializers cut to whole seconds.
- A `refund` ledger entry needs a `refunds` row (`refund_id`); a `payment` entry must be above zero, so a free order writes none.
- Deleting a webhook marks it (`deleted_at`) and deletes its deliveries, which takes their attempts with them.
- Indexes for the list routes: `events (org_id, seq)`, `events (seq) WHERE status = 'published'`, `ticket_types (event_id, seq)`, `orders (user_id, seq)`, `orders (org_id, seq)`, `orders (expires_at) WHERE status = 'pending'`, `tickets (event_id, seq)`, `tickets (order_id, seq)`, `tickets (holder_email, seq)`, `ledger_entries (org_id, seq)`, `ledger_entries (org_id, type) INCLUDE (amount_cents)`, `waitlist_entries (ticket_type_id, seq)`, `webhooks (org_id, seq)`, `webhook_delivery_attempts (webhook_id, seq)`.

## Events module

`src/modules/events/` holds events, ticket types, time zones and the public event routes. Judgment calls are in `docs/decisions/events.md`.

| File | Routes | How |
|---|---|---|
| `index.ts` | `POST`, `GET .../webhooks`, `DELETE .../webhooks/:webhookId`, `GET .../webhooks/:webhookId/deliveries` | Owners and leads of at least one team (`isLeadAnywhere`); a lead sees only their own `lead` webhooks. `loadWebhook` scopes the webhook to the path's org, and for a lead to their own, at stage 2. Create checks the URL, then in one transaction reads the caller's access again with `lockAccess` and inserts with scope `org` (owner) or `lead`; the secret is stored sealed and returned once. Delete marks the row (`deleted_at`, migration 0500) and drops its pending deliveries. Starts the worker |
| `inputs.ts` | | Body schemas, `resolveEventTimes` (local times to UTC, `invalid_local_time`, end after start) and `checkSalesWindow` |
| `timezone.ts` | | `isValidTimeZone` (IANA names only, in their own casing) and `localToUtc`: candidate offsets from `Intl` a day either side, kept when they agree; none is a gap, two is an overlap resolved to the earlier instant |
| `cancellation.ts` | | The event-cancellation seam, below |

Writes run in a transaction that locks the event row first: `FOR NO KEY UPDATE` for PATCH, publish and cancel, `FOR SHARE` before a ticket type is created or edited (then the ticket type `FOR UPDATE`). Inside it the merged values are validated (400), then `event_cancelled` is checked before any other 409 (D22, D23). Raising a ticket type's `quantity` calls `stockIncreased` in the same transaction.

### Event cancellation seam (`src/modules/events/cancellation.ts`)

```ts
import { setEventCancelHandler } from '../events';

setEventCancelHandler(async (tx: Tx, event: EventRow) => { ... });
```

`POST /api/orgs/{orgId}/events/{eventId}/cancel` (owners) runs one transaction: it locks the event, sets `status = 'cancelled'` and `cancelled_at`, calls the registered handler with the transaction and the updated event row, then enqueues `event.cancelled` with `{event}` last (D33). The default handler does nothing. The module that owns orders, tickets, refunds, the ledger and the waitlist registers the real one in its `register(app)`: void the tickets, refund the paid ones (one refund entry and one `order.refunded` per order), cancel pending orders, release stock with `promote: false` and clear the waitlist.

- Use `tx` only, and touch only the database: the transaction runs again from the start after a deadlock, so the handler can run more than once for one request.
- The event row is already locked. Lock ticket types in ascending id order, as everywhere else.
- A throw rolls back the whole cancellation, status included.
- This is the one exception to "do not import another module's files": the setter lives with the route that calls it.

## Door module

`src/modules/door/` holds check-in, the attendee list, CSV import and export, and covers. Judgment calls are in `docs/decisions/door.md`.

| File | Routes | How |
|---|---|---|
| `load.ts` | | `loadOrgEvent`: stage 2 for every org door route, the event scoped to the path's org and to `canSee(ctx.access, team_id)` (hidden is 404). `lockDoorAccess` (`lockAccess` plus the role check) and `assertCanSee` for write transactions and the export snapshot |
| `check-in.ts` | `POST .../events/:eventId/check-in` | `lockDoorAccess` (in `load.ts`, also used by the import and the cover upload), then its turn in the event's queue (`queueOnEvent`, shared) and the event row `FOR SHARE`, then `assertCanSee` on the event's `team_id` read under that lock, then one conditional `UPDATE ... WHERE status = 'valid'` joined to the event, so concurrent scans admit a ticket once; `ticket.checked_in` is queued in the same transaction |
| `attendees.ts` | `GET .../attendees`, `GET .../attendees.csv` | Tickets joined to ticket types, read by `tickets (event_id, seq)`. `q` is a declared filter, so it binds the cursor. The export takes a slot, reads the caller's membership and then 1,000 rows at a time from one repeatable-read snapshot into page buffers, returns the connection, then streams the buffers |
| `export-stream.ts` | | The export caps (8 per process, 2 per org, 429 beyond) and the stream that sends an export in 64 KB slices and drops a download idle for 60 s |
| `csv.ts` | | RFC 4180 reader for the import; cell and line writer with the formula guard for the export |
| `import.ts` | `POST .../attendees/import` | Parses and checks the whole file, then in one transaction takes its turn in the event's queue (`queueOnEvent`, shared), checks the event under a shared row lock, locks its ticket types and resolves names, reserves stock with `reserveStock(..., 'sold')` per ticket type in id order, and inserts every ticket in one statement |
| `covers.ts` | `PUT .../cover`, `GET /api/events/:eventId/cover` | Type from the first bytes, bytes in `event_covers`, `events.has_cover` set in the same transaction, which takes its turn in the event's queue alone (`queueOnEvent`, exclusive) before it locks the event row; served only for published events |

## Webhooks module

`src/modules/webhooks/` holds the webhook routes (owners only) and the delivery worker. Other modules only call `enqueueWebhookEvent`; nothing here is imported by them. Judgment calls are in `docs/decisions/webhooks.md`.

| File | Routes | How |
|---|---|---|
| `index.ts` | `POST`, `GET .../webhooks`, `DELETE .../webhooks/:webhookId`, `GET .../webhooks/:webhookId/deliveries` | `loadWebhook` scopes the webhook to the path's org at stage 2. Create checks the URL, makes the secret, stores it sealed and returns it once. Delete cascades to pending deliveries. Starts the worker |
| `address-rules.ts` | | `parseWebhookUrl`: WHATWG parse plus the shape rules (scheme, no credentials, no odd spellings, blocked names, IP literals). `isBlockedAddress`: the IPv4 and IPv6 ranges, including the forms that embed an IPv4 address. `resolveTarget`: one lookup, every answer checked. `checkUrlForRegistration` accepts a name that does not resolve |
| `sender.ts` | | `sendAttempt`: checks the URL again, resolves once, connects to the checked IP with the original Host header and TLS server name, signs `timestamp + "." + body` at send time, no redirects, 5 seconds for the whole attempt, at most 64 KB of the answer read |
| `worker.ts` | | The `webhook-delivery` loop: woken by `LISTEN` on `WEBHOOK_NOTIFY_CHANNEL`, by a timer for the next retry and by a 1 second poll. One `FOR UPDATE SKIP LOCKED` statement claims due rows round-robin across webhooks (4 in flight per webhook, 32 per process), counts the attempt, writes its history row and a lease token. The HTTP call runs outside any transaction; the outcome is recorded only under the lease token. At most 5 HTTP attempts per delivery, even across a crash |
| `secret-box.ts` | | AES-256-GCM for the stored secret, keyed by `deriveKey('webhook-secret-encryption')`, the webhook id as associated data |

## Orders module

`src/modules/orders/`: order creation, payment, cancel, expiry, waitlist promotion and the order and ticket reads. It registers the waitlist promoter (`setWaitlistPromoter`) and three background loops: `order-expiry` (every 200 ms), `waitlist-catch-up` (every second) and `idempotency-key-purge` (every minute).

| File | Holds |
|---|---|
| `index.ts` | the routes, the loops, and the exports listed below |
| `checkout.ts` | `POST /api/events/{eventId}/orders`: body schema, line merging, the order of checks, the bound on one order (`MAX_TICKETS_PER_ORDER`, 10,000) |
| `place.ts` | `placeOrder`: reserve stock and write an order; shared by checkout and the promoter |
| `payment.ts` | the mock cards, `payOrder`, `cancelOrder` |
| `holds.ts` | `lockOrder`, `expireLockedOrders`, `releaseLapsedHolds`, `settleLapsedHoldsOfEvent`, the expiry sweeper |
| `promoter.ts` | `promoteWaitlist`, the waitlist catch-up loop |
| `pricing.ts` | `priceOrder` |
| `idempotency.ts` | `requestFingerprint`, `claimIdempotencyKey`, `storeIdempotentResponse` |
| `state.ts` | `transitionOrder`, `expireLapsedOrders`, `insertOrder` |
| `locks.ts` | `lockEvent`, `lockTicketTypes`, `salesOpen`, `readOrderLines` |
| `tickets.ts`, `ledger.ts` | `issueTickets`, `recordPayment` |
| `read.ts` | `loadVisibleOrder` (scoped to the caller in SQL: the buyer, or a member who may see the event), `readOrderWithTickets` (one statement, one snapshot, the same check again) and the three list queries; the org list is filtered by `coveredEventsSql` from `src/shared/access.ts` |

Other modules import these from `src/modules/orders` (the folder's `index.ts` re-exports everything below), so they exist once: refunds (`refund.ts`, `event-cancel.ts`, `waitlist.ts`), events (`index.ts`), door (`check-in.ts`, `import.ts`) and transfers (`index.ts`, `lockEvent`). The other imports between modules: refunds takes `setEventCancelHandler` from `src/modules/events`; orders and promo import each other. Checkout (`checkout.ts`) redeems a code through `src/modules/promo/redeem.ts`. Releasing a hold must release its redemption in the same transaction, so `redeem.ts` calls the hold release (`expireLockedOrder` in `holds.ts`) and reads the order lines (`readOrderLines` in `locks.ts`), with the discount type from `pricing.ts`.

### One place each

1. **Prices: `priceOrder(lines, taxRateBps, discount?)` in `pricing.ts`.** See "Fees and tax" below. It runs once per order, at creation. Nothing else computes a price, so the ticket amounts of an order always add up to its payment entry.
2. **Idempotency: `requestFingerprint(route, normalisedBody)` in `idempotency.ts`.** A SHA-256 over the route (method and exact path with its ids) and the whole validated body after normalising (for orders: lines merged by ticket type and sorted; for refunds: ticket ids sorted). Object keys are sorted inside the function. The key itself is handled by two more functions, used as the first and last statements of the transaction that does the work:

   ```ts
   const claim = await claimIdempotencyKey(tx, { userId, operation: 'refund', key, fingerprint });
   if (claim.kind === 'replay') return replay(claim.status, claim.body);   // the stored original response
   // ... checks that answer 404 or 400 ...
   if (claim.kind === 'conflict') throw conflict('idempotency_conflict', '...');
   // ... the work ...
   await storeIdempotentResponse(tx, { userId, operation: 'refund', key }, 201, body, refund.id);
   ```

   The key row is inserted in that transaction under the primary key `(user_id, operation, key)`. A request that fails rolls back and leaves no key. A second request with the same key waits on the insert until the first commits, then gets the stored response; if the first rolled back, the second does the work.
3. **Order status: `transitionOrder(tx, {orderId, from, to, hold?, cardLast4?})` in `state.ts`.** The only statement that changes `orders.status`, with one sibling in the same file: `expireLapsedOrders`, the change from `pending` to `expired` for many lapsed orders at once (see "Holds and expiry"). Allowed: `pending` to `paid`, `cancelled` or `expired`; `paid` to `partially_refunded` or `refunded`; `partially_refunded` to `refunded`. Anything else throws. It returns the updated row, or `null` when the order is no longer in `from` (`transitionOrderOrConflict` turns that into 409 `invalid_order_state`). A change from `pending` must pass `hold: 'live'` (pay, cancel: refused once `expires_at` has passed), `hold: 'lapsed'` (expiry) or `hold: 'any'` (an event cancellation, which cancels every pending order). Orders are created only by `insertOrder`, as `pending` or, when free, `paid`.
4. **How order creation commits: `{ flush: 'after-commit' }` in `checkout.ts`.** Orders for one ticket type run one after another under its row lock, and a lock is held until COMMIT returns. The order-creating transaction therefore commits without waiting for the disk, which hands the lock to the next order at once, and waits for the disk right after, before `createOrder` returns (see "Database access"). The answer, a new order or a stored replay, is never sent for something that is not on disk, so no answered order can be lost in a crash; the orders that queued on the lock share one write. For a few milliseconds (longer if the disk stalls) the new order is visible to other requests before it is durable: a crash in that window removes an order nobody was told about, with its stock and its idempotency key in the same transaction, and any later write that builds on it (its payment, a cancel, an event cancellation, a webhook claim) waits for its own commit to reach the disk, which carries the order with it because the log is one sequence. If the wait fails after the commit it is repeated on fresh connections; only if it cannot be confirmed at all the request is answered 503 `service_unavailable`, and a repeat with the same `Idempotency-Key` gets the stored 201. The options are `ORDER_CREATION_COMMIT` in `commit.ts`. Payment, cancel, expiry, refunds, event cancellation, check-in, transfers and team changes commit the ordinary way.

`src/shared/stock.ts` stays the only writer of `ticket_types.held` and `sold`.

### Fees and tax

Addendum B, part 2 (decisions in `docs/decisions/pricing.md`). A ticket type has `fee_cents` and an event `tax_rate_bps`; both default to 0, and with both at 0 and no promo code every amount is what it was before.

- **One function.** `priceOrder(lines, taxRateBps, discount?)` in `src/modules/orders/pricing.ts` has no imports and no I/O. A line is `{ticketTypeId, quantity, unitPriceCents, unitFeeCents}`. It returns, per line, what one ticket costs (`unitPriceCents`, `unitDiscountCents`, `unitPricePaidCents`, `unitFeeCents`, `unitTaxCents`) and the order's five totals, each a sum over the tickets. Tax per ticket is `floor(((price paid + fee) × rate + 5,000) / 10,000)`. The optional `discount` (`{type, value, ticketTypeIds}`) is how a promo code lowers the price; `discountApplied` is false when it covers no line.
- **Fixed at order time.** `placeOrder` prices from the ticket type rows and the event row it holds locked, and stores the result: the totals on `orders` (`subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `total_cents`, with a CHECK that they add up) and the per-ticket amounts on `order_items`. `issueTickets` copies the line amounts to the tickets and refuses to continue if they do not add up to the stored totals. No later edit reaches an existing order.
- **Free means a total of 0.** `placeOrder` creates the order `paid` only then. A waitlist promotion goes through the same function with the current price, fee and rate and never a discount.
- **Paying back.** `src/modules/refunds/amounts.ts` holds the two rules: a refund returns the price paid and the tax, an event cancellation the fee too. `voidTickets` writes `refunded_cents` in the statement that makes the ticket void; a refund row's amount is the sum of its tickets' `refunded_cents`, and it keeps how much of that is fees and tax.
- **The ledger.** A payment entry is the order's total. Each entry keeps the fee part and the tax part of its amount, and the summary's `fees_cents` and `tax_cents` are payments minus refunds of those parts, read in the same statement as the page for owners and for leads.

### Lock order

Every transaction that changes orders or stock takes its row locks in this order (`locks.ts`, `holds.ts`):

1. the idempotency key (`claimIdempotencyKey`)
2. the event: `lockEvent(tx, eventId)`, which first takes a place in the event's line (`queueOnEvent(tx, eventId, 'shared')`, an advisory lock) and then the row, shared (`SELECT ... FOR SHARE`)
3. ticket type rows in ascending id: `lockTicketTypes(tx, ids, eventId?)`
   - 3a. at most one promo code row, only when the order names a code: `lockPromoCode` (see "Promo module")
4. the order row: `lockOrder(tx, orderId)`
5. waitlist entries and tickets

Seat rows (Addendum B) are not a level of their own: they are locked only under their ticket type's row lock, in ascending position (see "Seats module").

An order's ticket types are read first without a lock (`readOrderLines`; the lines never change) and locked before the order row. The shared event lock makes an order transaction and an event cancellation run one after the other, so a cancellation never misses an order that is being created or paid and no promotion slips in behind it. A cancel handler that follows the same order (event, ticket types ascending, then orders and tickets) cannot deadlock with checkout.

The line in front of the row lock is what keeps a change to the event from starving. PostgreSQL grants a new shared row lock while an exclusive request is waiting, so under a steady stream of orders the shared locks on the event row would overlap without a gap and a cancellation would wait until its statement timed out. `queueOnEvent` is a transaction-scoped advisory lock keyed by the event id, and advisory locks are granted in arrival order: `'shared'` for work under the event (orders, payments, refunds, promotions, and since 2026-12-05 the door's check-in and CSV import, which call it before their own `SELECT ... FROM events ... FOR SHARE`), `'exclusive'` for a change to the event itself (cancel, publish, edit; `lockEventForUpdate` in the events module calls it first; the door's cover upload calls it before its `FOR UPDATE` on the event row). A change waits only for the transactions already in, and later orders wait behind it. Anything new that changes an event's status must call `queueOnEvent(tx, eventId, 'exclusive')` before its first row lock.

### Holds and expiry

`orders.expires_at` is the end of the hold. Past it the order is expired for every caller (D29):

- `serializeOrder` shows it as `expired`.
- Pay and cancel go through `transitionOrder` with `hold: 'live'`, compared with the database clock under the row lock; a lapsed order is expired and released in that same request, and the answer is 409.
- `releaseLapsedHolds` (below) expires the lapsed orders that hold the given ticket types and releases their stock, inside the caller's transaction.
- The `order-expiry` loop expires what is left: the oldest lapsed orders, event by event, up to 500 in one short transaction (the event, the ticket types those orders hold in ascending id, then the orders).

Lapsed orders are expired many at a time by `expireLockedOrders(tx, orderIds)` in `holds.ts`, for the sweeper and for a release at request time alike (updated 2026-12-05). It calls `expireLapsedOrders` in `state.ts`, one statement that moves every given order that is still pending and past its hold to `expired` and sets `released_at` on its promo redemption, exactly as `transitionOrder` does for one order, and returns the units those orders held per ticket type. Each ticket type then gets its units back in one `releaseStock`, which promotes as many people as units came back, first in line first, so the waitlist is served in the same order as when the orders are expired one by one. A transaction is a handful of statements whatever the number of orders in it. Measured on the build machine: a backlog of 100,000 lapsed orders clears in a few seconds (the figures are in H16 of `docs/decisions/orders.md`).

Every read of lapsed holds is for one event and uses the index `orders_event_pending_expiry_idx` (pending orders by event and hold end, migration 0201): `findLapsedOrders` for a release, the probe in `settleLapsedHoldsOfEvent`, and the promo check in `checkRedeemable`. Its cost follows the lapsed holds of that event and never those of other events. Only the sweeper reads across events, and it takes the oldest 2,000 from `orders_pending_expiry_idx`. Do not write a read of lapsed orders that is not bound to an event.

#### The lapsed-hold seam

```ts
import { releaseLapsedHolds, settleLapsedHoldsOfEvent } from '../orders/holds';   // src/modules/orders/holds.ts

releaseLapsedHolds(
  tx: Tx,
  ticketTypeIds: readonly string[],
  options?: { locked?: boolean },
): Promise<{ expired: number; unlockedTicketTypeIds: string[] }>

settleLapsedHoldsOfEvent(eventId: string): Promise<void>
```

Two functions for every module that reads or reserves stock and must not count a lapsed, not yet swept hold as taken (D29). Both are the same code path as the sweeper (`expireLockedOrders`): the lapsed orders go to `expired` in one statement, their units go back through `releaseStock`, one call per ticket type, and the waitlist is served first, first in line first. Do not write a second copy.

`releaseLapsedHolds` is for code that is inside a transaction: checkout, the CSV import, the waitlist join, a quantity edit.

- Call it after the shared lock on the event (`lockEvent`, or `queueOnEvent(tx, eventId, 'shared')` and then your own `SELECT ... FROM events ... FOR SHARE`) and before `reserveStock` or before reading `held`, `sold` or `remaining`.
- The usual case is one indexed read that finds nothing. When something has lapsed, it locks every ticket type of the event in ascending id. That is always enough, because an order holds ticket types of one event only. A caller that already holds all of the event's ticket types (the import) calls it the same way.
- A caller that has locked only some ticket types passes `{ locked: true }`. The function then takes no lock, and a lapsed order that also holds a ticket type outside the list is left alone and reported in `unlockedTicketTypeIds` (checkout then starts again with every ticket type of the event locked).
- Read the ticket type row again afterwards: `held` has changed, and a promotion may have taken the released unit.

`settleLapsedHoldsOfEvent` is for read routes that show `remaining` (the public event, the event's ticket types). Call it before the read, outside any transaction. Nearly always it is one indexed read; when a hold has lapsed it expires it in a transaction of its own.

A promoted order's hold starts when the promoting transaction commits (its `expires_at` is set again by the last statement before COMMIT, H37), and each promotion is checked against the event's start by the clock of the statement that inserts its order (H38).

Released stock always goes through `releaseStock`, which calls `promoteWaitlist`: while units remain and the event is published and has not started, the first person waiting gets an order for one ticket at the current price (`source = 'waitlist'`; `pending` with a normal hold, or `paid` with its ticket when free), leaves the waitlist, and `waitlist.promoted` is queued, all in the releasing transaction. The ticket type's own sales window does not matter (D34). A free unit can still sit beside people waiting in rare cases (released after the event's start, then the start was moved; or a promotion rolled back with its checkout), so checkout calls `promoteWaitlist` for its ticket types before it reserves anything, and the `waitlist-catch-up` loop (`serveWaitlists`) serves any ticket type of a published event that has not started, has a free unit and has people waiting.

### Webhook events written here

`order.paid` when an order is paid (including a free order at creation and a free promotion) and `waitlist.promoted` for each promotion, both with `data: {order}`, in the transaction of the change.

## Refunds module

`src/modules/refunds/`: the refund route, the ledger route, the waitlist routes, and what cancelling an event does to its orders, tickets, stock, ledger and waitlist. Judgment calls are in `docs/decisions/refunds.md`. It builds on the orders module's seams (idempotency keys, order status changes, the lock order, hold release) and never copies them.

| File | Routes | How |
|---|---|---|
| `index.ts` | `POST /api/orgs/:orgId/orders/:orderId/refunds`, `GET /api/orgs/:orgId/ledger`, `POST` and `DELETE /api/events/:eventId/ticket-types/:ttId/waitlist`, `GET .../waitlist/me` | Registers the routes and the event-cancel handler. The refund route's `load` scopes the order to the path's org (404) and reads nothing else |
| `refund.ts` | | `refundTickets`: one transaction, the checks in the order of D31 |
| `void-tickets.ts` | | The three steps every refund goes through: `insertRefunds`, `voidTickets` (the gate), `writeRefundEntries` |
| `ledger.ts` | | `readLedgerPage`: the page and the whole-org summary in one statement |
| `waitlist.ts` | | `joinWaitlist`, `leaveWaitlist`, `waitlistPosition` |
| `event-cancel.ts` | | `cancelEventEffects`, registered with `setEventCancelHandler` |

### A refund

The body schema refuses a `ticket_ids` that is missing, not a list of strings, empty or names an id twice (400) before anything is read. Then one transaction, in this order:

1. `lockAccess` reads the caller's membership and teams again and locks them: no longer a member is 404. A removal or a team change running at the same time is either seen or waits.
2. `claimIdempotencyKey` (operation `refund`). The fingerprint is the route with its ids plus the sorted ticket ids. A replay returns the stored response at once.
3. `lockEvent` (shared), then the event's `team_id` is read under that lock: the caller must still see the event (`canSee`, 404) and be an owner or lead it (`mayHandleMoney`, 403). A replay is answered only after this. Then the rest of the locks, in the orders module's order: `lockTicketTypes` for every ticket type of the order (ascending id), `lockOrder`. Everything after this is read under those locks.
4. The checks of D31 that need the order: its state, tickets that are not part of the order, the key used for another request, then the tickets one by one (`SELECT ... FOR UPDATE`, so a check-in running now is either seen or waits).
5. The work: a `refunds` row; `voidTickets`; the order's status through `transitionOrder` (`refunded` when no ticket is left that is not void, otherwise `partially_refunded`); `releaseStock(..., from: 'sold')` per ticket type, which serves the waitlist first; one `refund` ledger entry; `order.refunded` with `{order, refund}`; `storeIdempotentResponse`.

A failure anywhere rolls all of it back, the key included.

### Paying a ticket back exactly once

`voidTickets` is the only statement that pays a ticket back. It is one `UPDATE ... WHERE status <> 'void' RETURNING`, grouped by refund, and it writes each ticket's `refunded_cents` (see "Fees and tax"). Its result is checked before anything is written to the ledger: every ticket the caller locked must have changed, and what was paid back for each refund, in total and in fees and tax, must be exactly that refund's amounts. The ledger entry then copies the refund row's amount. Behind it are three constraints in the database: the trigger of migration 0300 (a void ticket refuses every later update), the unique index that allows one ledger entry per refund, and the append-only triggers on `ledger_entries`.

Money is whole cents throughout: `sumCents` adds safe integers and throws on anything else, and SQL sums are `SUM(...)::bigint`.

### Who may refund

An owner, or a caller who leads the order's event (Addendum A). The route's `load` reads the order with its event's `team_id` and answers 404 when the caller's teams do not let them see the event; `authorize` answers 403 unless `mayHandleMoney`. Both run before the body is read, and both are repeated in the transaction (step 3 above). All of it comes from `src/shared/access.ts`.

### The ledger route

`GET /api/orgs/:orgId/ledger` is for an owner or a lead of at least one team (other staff: 403 in `authorize`). For an owner it runs one statement: a `totals` CTE (`SUM(amount_cents) FILTER (WHERE type = ...)` over the whole org, answered from the index on `(org_id, type)` that carries the amount) joined to a `page` CTE (`seq > cursor ORDER BY seq LIMIT n + 1`). The page and the summary therefore come from one snapshot, on every page, and `net_cents` is computed in the same statement. Nothing stores a running total. The statement also reads the caller's membership row, and both CTEs return nothing unless it says owner: a caller removed or demoted after the route's role check gets 404 or 403 and no figures. An entry's `created_at` is the moment it is written (`clock_timestamp()`, migration 0301), so it never goes backwards along the `seq` order the list uses.

A lead gets the entries of the events they lead, and a summary of exactly those. The lead statement has the same two CTEs with `ledger_entries` joined to `orders` and `events`, filtered by the seam's `ledEventsSql` on `events.team_id`: the filter sits before the `LIMIT` and under the totals. It runs in a repeatable-read transaction after the caller's membership (404 when gone) and teams (403 when they lead nothing) have been read in that same snapshot. The page walks `ledger_entries (org_id, seq)` and reaches the order and the event by primary key. An owner whom the owner statement finds demoted is answered through this path too.

### The waitlist routes

Each route's `load` needs a published event and a ticket type of that event (404 otherwise).

- Join runs in a transaction: `lockEvent` (shared), `lockTicketTypes`, `sales_closed` once the event has started, `releaseLapsedHolds` so `remaining` is right at that instant, `not_sold_out` when units remain, then the insert (`already_on_waitlist` on the unique index) and the position. Joins for one ticket type run one after the other under its row lock.
- Leave is one `DELETE`; position is one `SELECT` that counts the entries with a `seq` at or below the caller's.
- Promotion is not here. `releaseStock` and `stockIncreased` call the orders module's promoter in the releasing transaction.

### Event cancellation

`cancelEventEffects(tx, event)` runs inside the cancel transaction of the events module, which holds the event row for the change. Every other transaction that touches the event's orders or stock takes a shared lock on that row first, so none is running; only a check-in can be, and the statements here wait for its row.

1. Lock the event's ticket types (ascending id), then its open orders.
2. Pending orders: `cancelled` (or `expired` when the hold had already lapsed), through `transitionOrder`; their held units go back with `promote: false`.
3. Tickets: every ticket that is not void is locked and read; each order whose tickets add up to more than 0 gets one refund row; `voidTickets` voids them all, free and imported tickets with no refund; the sold units go back with `promote: false`.
4. Paid and partially refunded orders become `refunded`.
5. One `refund` ledger entry per refund row.
6. The waitlist of the event is deleted.
7. One `order.refunded` per refund. The events module then queues `event.cancelled`.

It uses only `tx`, so a retry after a deadlock repeats nothing outside the database.

## Teams module

`src/modules/teams/` holds the seven team routes of Addendum A. It manages the tree and the memberships; who may see and lead what is decided in `src/shared/access.ts`, which every other module uses. Judgment calls are in `docs/decisions/teams.md`.

| File | Routes | Notes |
|---|---|---|
| `index.ts` | `POST`, `GET .../teams`; `PATCH`, `DELETE .../teams/:teamId`; `GET`, `POST .../teams/:teamId/members`; `DELETE .../teams/:teamId/members/:userId` | `load` scopes the team to the path's org (404) and, on removal, finds the team membership (404 before 403). `authorize` refuses a caller who could not do this at all. Every write checks the caller again with `lockAccess`. |
| `tree.ts` | | `findTeam`, `lineOf` (a team and the teams above it; its length is the level), `heightOf` (levels in a subtree), `isInCallersSubtree` (A17), `teamCountOf`. |

Locks, in one order for every transaction that takes the org's tree lock and membership rows (updated 2026-12-05):

1. The org's team tree lock: exclusive for create, move and delete (`lockTeamTree`), so depth, cycle and "no children" checks see a settled tree; shared for adding and removing a member, as for every other module's write.
2. A place in line for each membership row the transaction is about to lock, in ascending user id (`queueOnMembers` in `src/shared/access.ts`, added 2026-12-05): an advisory lock per member, granted in arrival order, shared for a write that only relies on the row (`lockAccess` takes it for the caller, in the same statement as the tree lock) and exclusive for a change to the member (the target of a team add or remove; the owners and the target of an org member change). Without it a change to a member waited for a gap between the shared row locks of that member's own writes, and a member who writes without a pause leaves none.
3. Membership rows in ascending user id, each once and at the strongest mode the transaction needs. Create, move and delete take the caller's row shared (`lockAccess`). Add and remove take the target's row `FOR NO KEY UPDATE`, so all changes to one user's teams run one after another and the first-team and last-team rules count exactly, and the caller's row shared; a caller who is their own target takes the one stronger lock (`lockAccessForTeamUser` in `src/shared/access.ts`).

No row is taken shared and upgraded later. Two team writes therefore never wait on each other: two leads adding each other to a team, or an owner adding a lead to a team while that lead creates a child team, used to be a deadlock that the database broke after a second. The org member routes (`src/modules/orgs/index.ts`) take membership rows in the same ascending order (since 2026-12-05: their places in line first, then the owners' rows and the target's row in one statement, `ORDER BY user_id FOR UPDATE`) and never take the tree lock, because nothing they decide depends on the tree. So a role change or a removal and a change to the same user's teams do not wait on each other either.

Tree writes of one org wait for their turn in the API process, not in the database (`treeWrite` in `index.ts` and the line in `tree-write-line.ts`, added 2026-12-05): they queue in arrival order and at most two are in the database at a time, the one that holds the tree lock and the one that gets it next. A waiting tree write therefore holds no pool connection, and a write of another module, which takes the tree lock shared and is granted it in arrival order, waits behind at most those two and not behind the whole line. The tree lock itself is unchanged and still decides correctness; the queue only limits who waits for it. The line has no length limit and no timeout (T21); a request whose client has gone leaves it without running (or never joins it, if the client had gone before), an error gives the place to the next, and an org whose line is empty has no entry in the map. One tree write holds the lock for about 5 ms, of which the statements take 0.3 ms and the commit's flush to disk 2 to 4 ms (up to a second when the disk stalls), so an org still completes at most about 120 to 200 tree writes a second.

## Transfers module

`src/modules/transfers/` (Addendum B, part 4): `GET /api/tickets/:ticketId` and `POST /api/tickets/:ticketId/transfer`, both user routes for the ticket's current holder only. Judgment calls are in `docs/decisions/transfers.md`.

- `load` finds the ticket by id and `holder_email = lower(caller's email)`; anyone else gets 404. Emails are stored lower-cased, so this ignores case.
- The transfer runs one transaction: `lockEvent` (shared), then the ticket `FOR UPDATE`, which is the orders module's lock order. Under the lock: still the holder (404), `to_email` not the holder's (400), then 409 `ticket_void`, `ticket_checked_in`, `transfer_closed` (not published, or started by the database clock), `transfer_limit_reached` (3). Then one `UPDATE` sets `holder_email`, a new `newTicketCode()` and `transfer_count + 1`, and `ticket.transferred` is queued with the ticket without its code plus `from_email` and `to_email`.
- A check-in with the old code that waited on the row finds no ticket with that code (404); a refund that waited voids the transferred ticket; a second transfer finds another holder (404).
- Reads elsewhere: every ticket carries `transfer_count`. `GET /api/orders/:orderId` leaves out `code` on a transferred ticket held by someone else, unless the caller is a member of the order's org; `GET /api/me/orders` items carry their `tickets` under the same rule (`listTicketsOfBuyerOrders`). `GET /api/me/tickets`, the attendee list and the export read `holder_email`, which is always the current holder.

## Promo module

`src/modules/promo/` holds promo codes (Addendum B, part 1). Judgment calls are in `docs/decisions/promo.md`.

| File | What | Notes |
|---|---|---|
| `index.ts` | `POST`, `GET .../events/:eventId/promo-codes`; `PATCH .../promo-codes/:promoId` | Owners and staff. `load` scopes the event to the path's org and the caller's teams (B7: 404) and the code to the event. Every handler, the list included, starts its transaction with `requireEventAccess`: `lockAccess` for the caller, then the event's place in line and its row, shared. No delete route. |
| `codes.ts` | The row, the response shape, the body schemas, `LIVE_REDEMPTIONS_SQL` | `redemptions` is never stored: it is the count of live rows in `promo_redemptions`, so it cannot drift or go below zero. |
| `redeem.ts` | `lockPromoCode`, `usablePromoCode`, `checkRedeemable`, `recordRedemption` | Called by order creation (`src/modules/orders/checkout.ts`) inside its transaction. |

Tables (migration 0710): `promo_codes` (one per event and code; the code is stored in upper case, so `UNIQUE (event_id, code)` ignores case) and `promo_redemptions` (one row per order that used a code, live until `released_at` is set).

How an order uses a code:

1. The normalised code is part of the idempotency fingerprint. A request with no `promo_code` has the fingerprint it had before promo codes existed.
2. After the ticket type locks, `lockPromoCode` takes the code's row lock (`FOR UPDATE`). The four invalid cases answer 400 `invalid_promo_code` with one message, with the other 400s.
3. After the sales window check and the release of lapsed holds, `checkRedeemable` expires pending orders that used the code and have lapsed (with their stock, in this transaction), then answers 409 `promo_code_already_used`, then 409 `promo_code_exhausted`, both before any stock is reserved (B4).
4. `placeOrder` gets the discount rule; the discount is computed by `priceOrder`, nowhere else. A waitlist promotion never passes a rule.
5. `recordRedemption` writes the redemption row once the order exists.

Releasing: `transitionOrder` sets `released_at` in the same statement that moves an order from `pending` to `cancelled` or `expired`, and so does `expireLapsedOrders`, its form for many lapsed orders at once (the sweeper and a release at request time). That covers the buyer's cancel, an expiry at request time, the sweeper and an event cancellation. A refund is a change from `paid` and releases nothing.

The two guarantees and the lock that carries them:

- **Never more than `max_redemptions`.** A redemption is only written by a transaction that holds the code's row lock, so redemptions of one code are made one after the other. The count is read in a statement that runs after the lock is held, and the insert carries the same condition. The PATCH that sets a maximum first locks every ticket type of the event and releases the lapsed holds (so no payment of the event is half done), then takes the same lock and counts.
- **Once per user.** The same lock, and the partial unique index `promo_redemptions_one_live_per_user`.

Where the code lock sits in the lock order: after the event and the ticket types, before any order row (position 3a in the list under "Lock order"). It cannot deadlock, because a transaction holds at most one code row, only an order using the code and a PATCH of the code ever lock one (the PATCH takes the event and the ticket types first, in the same order as an order does), and nothing that releases a redemption touches the code row: a release changes only the redemption row of an order whose row lock the transaction already holds. So a transaction that holds an order row or waits in the event's line never waits for a code, and the sweeper, a cancel and a payment never take one.

## Seats module

Reserved seats (Addendum B, part 3): `src/modules/seats/`, migration `0720_reserved_seats.sql`. Decisions are in `docs/decisions/seats.md`.

| File | What it holds |
|---|---|
| `labels.ts` | The label rule (1 to 10 ASCII letters, digits and hyphens; the key is the label in lower case), the body schemas for `seats`, and `readSeatRequest`, which turns order items into quantities plus the seats asked for |
| `store.ts` | The seat rows: `createSeats`, `seatsOfLine` (labels to rows, the 400s), `claimSeats` (lock and check), `holdSeats`, `seatsOfOrder`, `sellSeatsOfOrder`, `freeSeats`, `nextFreeSeat` |
| `index.ts` | `GET /api/events/{eventId}/ticket-types/{ttId}/seats` (one statement a page; when a seat on the page has a lapsed hold, the event's lapsed holds are released and the page is read again in one transaction under the ticket type locks), and the registration of `freeSeats` with the stock seam |

Tables: `seats` (one row per seat: `position`, `label`, `label_key`, `status`, `order_id`, `ticket_id`), `order_seats` (the seats an order line asked for), and the columns `ticket_types.seated`, `tickets.seat_id` and `tickets.seat`.

How a seat moves:

- **Create.** `POST .../ticket-types` with `seats` writes the ticket type with `seated = true` and `quantity` equal to the number of labels, then the seat rows, in one transaction.
- **Order.** Checkout turns the labels into seat rows (an unknown one is a 400), and `placeOrder` claims them after the lapsed holds are released and the waitlist is served: `claimSeats` locks the rows in ascending position and all must be `available`, else 409 `seat_unavailable` and the rollback undoes everything. The seats of every line are claimed before any counter is raised, so a taken seat decides the answer even beside a sold-out line. `reserveStock` then raises the counter as for any line, and `holdSeats` gives the rows to the new order.
- **Pay.** `issueTickets` gives each ticket of a seated line one of the line's seats, and `sellSeatsOfOrder` marks them `sold` to those tickets. A free order does both at creation.
- **Release.** `releaseStock` calls `freeSeats`, which frees the seats whose order is no longer pending or whose ticket is void, and must free exactly the units released. The promoter then runs as usual; for a seated type it takes `nextFreeSeat` and places a one-seat order for the first person in line.

Locks: a seat row is locked or written only under the row lock of its ticket type (step 3 of the lock order), so seats add no new level and overlapping orders cannot deadlock. The counters and the seat rows change in the same transaction by the same number; each seat operation checks the number and throws when it differs.

An unseated ticket type never reaches this code: `seatsOfLine` returns at once, `placeOrder` and `issueTickets` skip the seat steps, and `releaseStock` reads `seated` from the row it already updates.

## Migrations

Files are `migrations/NNNN_lower_case_name.sql`. The `migrate` service applies them as the owner of the schema before the API starts. Each runs once, in its own transaction, in number order, and is recorded in `schema_migrations`. A file whose number is lower than one already applied still runs, so the ranges below can land in any order. Never edit a migration that is on `main`; add a new one.

| Range | Owner |
|---|---|
| 0001 to 0099 | foundation |
| 0100 to 0199 | events |
| 0200 to 0299 | orders |
| 0300 to 0399 | refunds |
| 0400 to 0499 | door |
| 0500 to 0599 | webhooks |
| 0730 to 0739 | transfers (Addendum B) |
| 0600 to 0699 | teams (foundation) |
| 0700 to 0709 | fees and tax (Addendum B) |
| 0710 to 0719 | promo codes |
| 0720 to 0729 | reserved seats (Addendum B) |

## Running it

```sh
docker compose up -d --wait --build      # API on http://localhost:8080
GATEHOUSE_PORT=8081 docker compose -p gatehouse-events up -d --wait --build   # a second copy beside it
docker compose down -v                   # removes the data and the generated secrets
npm run typecheck
npm test                                 # black-box tests against BASE_URL (default http://localhost:8080)
```
