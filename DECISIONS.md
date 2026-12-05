# Decisions

Judgment calls made where the spec is silent or can be read two ways. `SPEC.md` wins wherever it speaks. Each call has an id, and a test that pins a call carries the id in its title.

Section A is binding for every agent. Builders record further calls in `docs/decisions/<module>.md`, and those are folded in here at the end of each phase.

## A. Behaviour the spec leaves open

### All routes

| Id | Open point | Our call | Why |
|---|---|---|---|
| D1 | Order of checks when several problems apply | 401 (token), then 404 (every resource named in the path, and tenancy), then 403 (role), then 400 (body, headers, query), then lookups of things the body names, then 409 (state). A 402 only when everything else passes. | The spec's order, applied the same way on every route |
| D2 | Unknown fields in a JSON body | 400 `validation_error`. Unknown query parameters are ignored. | The spec lists "unexpected fields" under malformed input that gets a 4xx. It also blocks mass assignment. |
| D3 | Timestamp format | Responses use `YYYY-MM-DDTHH:mm:ssZ`: UTC, whole seconds, no milliseconds. Inputs may carry `Z` or an offset, and fractions of a second. | "UTC ISO 8601 with a Z suffix" |
| D4 | Email case | Lower-cased before storing, comparing and returning. Nothing is trimmed: surrounding spaces make an email invalid. | Case-insensitive uniqueness with one stored form |
| D5 | Routes and methods that do not exist | 404 `not_found` in the standard error body, also for a wrong method. | 405 is not in the spec's status table |
| D6 | Body problems | Malformed JSON, a body that is not an object, or a missing or wrong `Content-Type` on a route that takes JSON: 400 `validation_error`. A JSON body over 1 MB: 413 `payload_too_large`. A 204 has no body. | "Never a 500" |
| D7 | Ids, ordering and cursors | Ids are random UUIDs. Lists are in creation order with a hidden sequence as tie-break. Cursors are opaque, signed by the server and bound to the list that issued them: the same path, ids and filters (a different `limit` is fine). Anything else is a 400. | Unguessable ids; "a cursor the server didn't issue returns 400" |
| D8 | `limit` | An integer from 1 up. Above 100 is treated as 100. Zero, negatives, decimals and non-numbers are a 400. | The spec, plus the non-numeric case |
| D9 | Rate limits | Only the per-email login limit. There is no global limit. | A global limit would fail the 50-client load profile |
| D10 | Object shapes | See "Shapes" below. | One set of names for tests and code |

### Identity

| Id | Open point | Our call | Why |
|---|---|---|---|
| D11 | Field limits | `name` is 1 to 200 characters. `email` is at most 254 characters and must look like an address. `password` is 10 to 1,024 characters, counted as Unicode code points. | The spec gives only the password range |
| D12 | Login limit | Failures are counted per lower-cased email in a sliding 60-second window, whether or not the account exists. While more than 10 failures are in the window, every login for that email returns 429 `rate_limited` with `Retry-After`. So the first 11 wrong attempts return 401 and the 12th attempt returns 429. A 429 is not counted as a failure, and a successful login does not clear the count. | "More than 10 failed logins" read literally. Counting unknown emails too keeps accounts indistinguishable. |
| D13 | Slugs | Must match `^[a-z0-9-]{3,40}$`. Upper case is rejected, not folded. | The spec's character set |
| D14 | Org list items | `GET /api/orgs` items are the org fields plus `role`. | "Each with the caller's role" |
| D15 | Adding a member | `role` must be `owner` or `staff`. An email with no user is a 404, checked after the caller's role and the body. Adding yourself is 409 `already_member`. | D1: the email is named in the body |
| D43 | Two owners changing each other at the same instant | The caller's role is read before the lock. Inside the lock the checks run in this order: the last-owner rule (409 `last_owner`), then that the caller is still an owner (404 if removed in the meantime, 403 if demoted), then the write. So two owners who change each other at the same instant get one success and one 409 `last_owner`; with three or more owners, two who remove each other get one success and one 404. Adding a member takes the same lock and the same caller check. A request that starts after the other has finished gets 403 or 404 from the ordinary role check. | The spec says concurrent demotion returns 409 `last_owner`. A review showed that with three owners a removed owner's write could still go through; the caller is now checked again inside the lock (`tests/regression/mutual-removal.test.mjs`) |

### Events and ticket types

| Id | Open point | Our call | Why |
|---|---|---|---|
| D16 | Optional fields and limits | `description` is optional and defaults to an empty string (at most 10,000 characters). `title` and a ticket type `name` are 1 to 200 characters. | The spec lists the fields without limits |
| D17 | Events in the past | Allowed, and an event can still be edited after it starts. | The spec's `sales_closed` cases need events that have started |
| D18 | Local times | Accepted as `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss`, with no offset. Stored and returned exactly as sent. An impossible date, or a value with an offset, is 400 `validation_error`. | The spec's example has no seconds, and a caller that sends seconds gets back what it sent |
| D19 | Time zone names | Accepted when the runtime knows the name as an IANA zone, aliases included. Offsets such as `+05:00` are rejected. Returned as sent. | "An IANA name" |
| D20 | Sales window | `sales_start` and `sales_end` need a `Z` or an offset. `sales_end` must be after `sales_start`. `null` clears either on PATCH. Sales are open from `sales_start` (inclusive) to the earlier of `sales_end` and the event start (exclusive). | The spec leaves the boundaries open |
| D21 | Ticket type names | Need not be unique within an event. | The spec has no code for a duplicate name |
| D22 | PATCH | `{}` returns 200 and changes nothing, except on a cancelled event, where every PATCH is 409 `event_cancelled`. PATCH validates the merged result, for example `ends_at` after `starts_at`. | "PATCH changes only the fields sent"; "editing a cancelled event returns 409" |
| D23 | Cancelled events | On the routes that edit an event or its ticket types, `event_cancelled` comes before every other 409, for example publishing a cancelled event that has no ticket types. Uploading a cover or importing attendees also returns 409 `event_cancelled`. Checking in a ticket of a cancelled event returns 409 `ticket_void`, because the ticket is void. Read routes for members still work. | The spec states the rule for edits without conditions, and gives void tickets their own code |

### Orders and payments

| Id | Open point | Our call | Why |
|---|---|---|---|
| D24 | Tickets on an order | A pending order returns `tickets: []`; tickets exist once it is paid. A free order (total 0) is created `paid` with its tickets, writes no ledger entry, fires `order.paid`, and has `expires_at: null`. | Payment is what issues tickets |
| D25 | Order of the 409s on order creation | Idempotency replay or conflict first, then `sales_closed`, then `sold_out`. | A replay must return the original response even after stock is gone |
| D26 | Idempotency | Keys are scoped per user and per operation (ordering, refunding). The fingerprint is the route path plus the lines merged by ticket type and sorted (for refunds: the sorted ticket ids). A replay returns the stored original response and status. Only requests that succeeded keep their key. Keys are remembered for 48 hours. | "Same key with the same body returns the original response"; "a request that failed doesn't use up its key" |
| D27 | Prices | An order line and each ticket keep the price at order time. Later price edits do not change them. A refund uses the ticket's own price. | "The sum of those tickets' prices" |
| D28 | `card_number` | Only the two card numbers, sent as JSON strings, are recognised. Any other value that is sent (another string, an empty string, a number, `null`, a boolean, a list, an object) is 400 `invalid_card`. A body with no `card_number` field is 400 `validation_error`. A declined card leaves the order pending and its hold unchanged. | "Any other value returns 400 `invalid_card`"; a missing field is not a value |
| D29 | Expiry | Enforced from `expires_at` at request time on every path (pay, cancel, new orders, `remaining`, waitlist). A sweeper that runs at least once a second releases stock and promotes the waitlist. | "Even if the order still shows `pending` a moment later" |
| D30 | Ticket codes | At least 128 random bits (a UUID is not enough). Visible to the buyer or holder and to the org's owner and staff. Never in webhooks, logs or the CSV export. | Staff need the code to check someone in |

### Refunds, ledger and waitlist

| Id | Open point | Our call | Why |
|---|---|---|---|
| D31 | Refund checks | In this order: the body's shape (`ticket_ids` is a list of strings; an empty list passes this step), then the order's state (409 `invalid_order_state` unless `paid` or `partially_refunded`), then an empty list or a duplicate id (400), then a ticket that is not in this order or does not exist (400), then the tickets in the order given, where the first failing ticket decides between `already_refunded` and `ticket_checked_in`. | "Others return 409 `invalid_order_state`" must hold whatever tickets a caller names, and an unpaid order has no tickets to name |
| D32 | Refund entries | Each refund call to the API writes exactly one `refund` entry, even when the amount is 0. Amounts are positive for both entry types. Event cancellation follows D33 instead. | "Each refund writes one `refund` ledger entry" |
| D33 | Event cancellation | Each order that has paid-for tickets gets one refund entry and one `order.refunded`. Every ticket becomes void. An order whose tickets are all void becomes `refunded`. Pending orders become `cancelled`. The waitlist is cleared and nobody is promoted. `event.cancelled` is created last. | The spec names the effects but not the grouping |
| D34 | Waitlist | Checks in order: 404, `sales_closed`, `not_sold_out`, `already_on_waitlist`. Promotion happens only while sales are open. A quantity increase serves the waitlist first, like any release. A promoted order has one ticket at the current price. | "Released inventory goes to the waitlist first" |

### Check-in, attendees, CSV and covers

| Id | Open point | Our call | Why |
|---|---|---|---|
| D35 | Attendee items | A ticket object plus `ticket_type_name`. Imported tickets have `order_id: null` and `price_cents: 0`. | "Tickets with holder and status" |
| D36 | CSV import | The header row is required and must have exactly `email`, `name`, `ticket_type` (any order; a UTF-8 byte order mark is ignored). Blank lines are skipped and not counted. A row is invalid when the email is malformed, the name is empty or over 200 characters, the column count is wrong, or the ticket type name is not found. A name that matches several ticket types uses the oldest. Emails are lower-cased. Drafts can be imported into. A missing `file` part, or a body that is not multipart, is a 400. | The spec gives the columns and the limits only |
| D37 | CSV export | RFC 4180 with a header row and CRLF line ends. A cell that starts with `=`, `+`, `-`, `@`, tab or carriage return gets a leading apostrophe. `checked_in_at` is empty until check-in. | "Safe to open in Excel or Google Sheets" |
| D38 | Covers | The type is read from the first bytes only. Images are stored in the database. `cover_url` is the relative path `/api/events/{id}/cover`. Served with `X-Content-Type-Options: nosniff`. A draft or cancelled event's cover is a 404 on the public route. | No host name is needed to build the URL |

### Webhooks

| Id | Open point | Our call | Why |
|---|---|---|---|
| D39 | Registration | `events` is a non-empty list of known types (duplicates collapse); anything else is a 400. A URL with a user name or password is rejected. The secret is 32 random bytes, shown once. | The spec gives the types and the schemes |
| D40 | Address rules | Checked on the parsed URL and on every address the host resolves to: loopback, private, link-local, cloud metadata, unspecified, carrier-grade NAT, multicast, reserved, and their IPv6 and IPv4-mapped forms. Any hit is a 400. A host that does not resolve is accepted at registration and blocked at delivery. Delivery connects to the address it checked. A host in `WEBHOOK_ALLOWED_HOSTS` skips the address check only. | Registration must not depend on DNS being reachable; delivery must not be re-pointed after the check |
| D41 | Payloads | `data` is `{order}` for `order.paid` and `waitlist.promoted`, `{order, refund}` for `order.refunded`, `{ticket}` with no code for `ticket.checked_in`, and `{event}` for `event.cancelled`. The signature key is the secret string as shown. The timestamp is the send time of each attempt. | "The objects the API returns for that resource" |
| D42 | Delivery failures | A blocked address counts as a failed attempt with `status_code: null` and follows the normal retry schedule. Deleting a webhook drops its pending deliveries. `WEBHOOK_RETRY_BASE_SECONDS` may be a decimal. | The spec defines failure by response only |

### Shapes

Field names are the spec's own. A relation is `<name>_id`. Every object has `id` and `created_at`.

- user: `id, email, name, created_at`
- org: `id, name, slug, created_at`
- member item: `{user, role}`
- event: `id, org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, status, cover_url, created_at`
- ticket_type: `id, event_id, name, price_cents, quantity, max_per_order, sales_start, sales_end, remaining, created_at`
- order: `id, user_id, event_id, status, items, total_cents, expires_at, card_last4, created_at`, where each item is `{ticket_type_id, quantity, unit_price_cents}`
- ticket: `id, order_id, event_id, ticket_type_id, holder_email, holder_name, code, status, price_cents, checked_in_at, created_at`
- refund: `id, order_id, amount_cents, ticket_ids, created_at`
- ledger entry: `id, org_id, order_id, type, amount_cents, created_at`
- webhook: `id, org_id, url, events, created_at`
- delivery attempt: `id, webhook_id, event_id, event_type, attempt, status_code, created_at`
- A list is `{items, next_cursor}`. An error is `{error: {code, message}}`.

## B. Engineering choices

| Id | Choice | Alternative rejected | Why |
|---|---|---|---|
| E1 | Node 24 with TypeScript in strict mode, compiled to JavaScript in the image build | Node 22; running TypeScript directly | Current LTS. A compile step keeps type errors out of the image. |
| E2 | PostgreSQL 17 with plain SQL through the `pg` driver | SQLite; an ORM | Row locks and constraints make overselling impossible, and every query is readable in review |
| E3 | Stock is a pair of counters on the ticket type row with a CHECK constraint, changed under row locks taken in a fixed order | Counting tickets on every order; serializable isolation | One short lock per order, and the database refuses an oversell even if the code is wrong |
| E4 | Expiry is checked at request time, with a one-second sweeper for release and promotion | A sweeper alone | The spec requires the right answer the moment a hold lapses |
| E5 | Webhook events are written in the same transaction as the action; one worker claims deliveries with SKIP LOCKED | Sending HTTP after the commit | Exactly one logical delivery per action, and it survives a restart |
| E6 | Cover images are stored in PostgreSQL | A volume on disk | One store to persist and reset, and the tenancy check is in SQL |
| E7 | The database password and the app keys are generated at first start into a volume | Defaults in the compose file | No literal credential anywhere in the repo |
| E8 | Cursors are signed and bound to their route | Offsets; raw ids | The server can tell a cursor it issued from one it did not |
| E9 | One API container runs the HTTP server, the sweeper and the webhook worker | A separate worker container | Fewer parts for `docker compose up`; SKIP LOCKED keeps it correct with more than one instance |

## C. Addenda

None yet.

## D. Answers from the organizer

- 2026-12-05, opening talk: the tests cover only behaviour the spec and its addenda define. The security review is automated attacks plus agents reading the code. A critical finding is someone with no permission changing another organization's data. Chat logs are optional.
