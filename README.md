# Gatehouse

Gatehouse is a multi-tenant event-ticketing API built to [`SPEC.md`](SPEC.md) and its two addenda: organizations create events and sell tickets, buyers order and pay, staff check people in, and webhooks report what happened. It is one Node 24 process (TypeScript, Fastify 5, the `pg` driver) in front of PostgreSQL 17, started by Docker Compose.

## Run it

From a fresh clone, with no `.env` file and no other setup:

```sh
docker compose up
```

- The API listens on `http://localhost:8080`. Every route is under `/api`.
- It is ready when `GET /api/health` answers `200 {"status":"ok"}`. The server listens only after the migrations have run, so that answer cannot come early.
- `docker compose down -v` removes the data and the generated secrets.

One request and its answer, on a fresh stack:

```sh
curl http://localhost:8080/api/events
# 200 {"items":[],"next_cursor":null}
```

No credential is written in the repository. A one-shot `init` service generates the database passwords and the application key on the first start; the header of `docker-compose.yml` explains it. The same file sets the three settings the spec names: `ORDER_HOLD_SECONDS` (600), `WEBHOOK_RETRY_BASE_SECONDS` (2) and `WEBHOOK_ALLOWED_HOSTS` (empty).

A five-minute `curl` tour (register, org, event, order, pay, tickets) is in [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md).

## What is built

| Part | Code | Tests | Status on `main` |
|---|---|---|---|
| Identity and the runtime contract: auth, orgs, members, errors, pagination | `src/modules/auth/`, `src/modules/orgs/`, `src/http/` | `tests/identity/`, `tests/platform/` | Landed, tests pass |
| Events and ticket types | `src/modules/events/` | `tests/events/` | Landed, tests pass |
| Orders, payments, idempotency, hold expiry | `src/modules/orders/` | `tests/orders/` | Landed, tests pass |
| Refunds, ledger, waitlist, event cancellation | `src/modules/refunds/` | `tests/refunds/`, `tests/ledger/`, `tests/waitlist/` | Landed, tests pass |
| Check-in, attendees, CSV, covers, webhooks | `src/modules/door/`, `src/modules/webhooks/` | `tests/door/`, `tests/webhooks/` | Landed, tests pass |
| Addendum A: teams | `src/modules/teams/`, `src/shared/access.ts` | `tests/teams/`, `tests/team-access/` | Landed, tests pass |
| Addendum B part 1: promo codes | `src/modules/promo/` | `tests/promo/` | Landed, tests pass |
| Addendum B part 2: fees and tax | `src/modules/orders/pricing.ts`, `src/modules/refunds/amounts.ts` | `tests/pricing/` | Landed, tests pass |
| Addendum B part 3: reserved seats | not on `main` yet | `tests/seats/` | On a branch, not yet on `main`; its tests fail until it lands |
| Addendum B part 4: ticket transfers | `src/modules/transfers/` | `tests/transfers/` | Landed, tests pass |

The status is the landing gate's result (`harness/scripts/land.sh`): it runs every test file on its own against a rebuilt stack before a change reaches `main`. The count at the last landing is at the top of [`TIMELINE.md`](TIMELINE.md). `tests/regression/` holds one file per bug found in review.

## How it fits together

```mermaid
flowchart LR
  client["Client"]
  subgraph apiBox["api container, port 8080"]
    pipeline["Request pipeline: 401, 404, 403, 400, then the handler"]
    mods["Modules: auth, orgs, events, orders, refunds, door, webhooks, teams, promo, transfers"]
    loops["Background loops: hold sweeper, waitlist catch-up, webhook worker, cleanup"]
  end
  subgraph dbBox["db container"]
    pg[("PostgreSQL 17")]
  end
  setup["init and migrate: one-shot start-up"]
  receiver["Webhook receiver, outside"]
  client --> pipeline --> mods --> pg
  loops --> pg
  loops -->|"signed POST"| receiver
  setup -->|"secrets, migrations, the API role"| pg
```

A modular monolith. Each area of the spec is one folder under `src/modules/`. Every request passes one pipeline in `src/http/`, which runs the checks in the spec's order before any handler.
Stock, team access, the webhook outbox and the background loops are shared code in `src/shared/`; the few imports between modules (mostly the order lock helpers) are listed in `docs/ARCHITECTURE.md`.
Money is integer cents, and stock and money change under row locks taken in one fixed order.
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has the detailed diagrams (start-up, the pipeline, buying a ticket, order states, stock, webhooks, team access, the data model) and a section per module.

## Where to look

| Question | Answer |
|---|---|
| What was asked? The spec and both addenda | [`SPEC.md`](SPEC.md) |
| What was decided where the spec is silent? | [`DECISIONS.md`](DECISIONS.md), with each module's finer calls in `docs/decisions/` |
| How did agents build and check it, and where are the harness files? | [`HARNESS.md`](HARNESS.md); the files are in `.claude/` and `harness/` |
| What does each route take and answer? | [`docs/openapi.yaml`](docs/openapi.yaml) |
| How is the code put together? | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Which test checks a given sentence of the spec? | `docs/trace/` |
| Where are the functional tests? | `tests/`, one folder per area, helpers in `tests/helpers/` |
| What load, concurrency and security scenarios exist, and what counts as a pass? | [`docs/TEST-PLAN.md`](docs/TEST-PLAN.md) |
| Does it oversell, pay twice, check in twice or lose ledger balance under load? | Results in `reports/load/`, scripts in `load/` |
| What did the security passes find? | Results in `reports/security/`, scripts in `security/` |
| Does the running API match the spec sentence by sentence, and what did a second tool find from the spec alone? | `reports/conformance/`, `reports/contract/` |
| What is logged, and what is never logged? | [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) |
| Which test, review, load run and security run covers each part of the spec, by scoring category? | [`docs/COVERAGE.md`](docs/COVERAGE.md) |
| Does a fresh clone start on Linux? | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `docker compose up` and [`harness/scripts/ci-smoke.sh`](harness/scripts/ci-smoke.sh) on every push to `main` |
| What happened when, and what is the current status? | [`TIMELINE.md`](TIMELINE.md) |
| Everything else: tests by folder, results by report, architecture by topic, the full test commands | [`docs/README.md`](docs/README.md) |

## Run the tests

```sh
docker compose up -d --wait --build   # the stack the tests talk to
npm test                              # every functional test, over HTTP, against BASE_URL (default http://localhost:8080)
npm run typecheck                     # tsc with no output
```

The tests are black-box `node:test` files. The hold-expiry and webhook-delivery files skip themselves on the default settings; they need a short hold and an allowed webhook host. Those commands, and the ones for the load and security runs, are in [Running the tests in full](docs/README.md#running-the-tests-in-full).

## Known limitations

- Reserved seats (Addendum B part 3) are on a branch, not yet on `main`; their tests are on `main` and fail until the part lands. `TIMELINE.md`
- Team create, move and delete miss the 500 ms p95 target under load (548 to 761 ms at 50 clients, no 5xx); team reads meet it. `reports/load/1455-7882441.md`, `docs/decisions/teams.md` (T19)
- Order creation with all 50 clients on one ticket type has a p95 of 1,319 ms; spread over 100 events it is 101 ms. `reports/load/1455-7882441.md`
- The attendee list of an 80,000-ticket event has a p95 of 981 ms at 50 clients. `reports/load/transfers-1428.md`
- Requests in flight while the database restarts answer 500; the API process stays up and no paid order is lost. `docs/decisions/foundation.md` (F50), `reports/load/1304-c135190.md`
- A client paging the ledger while payments are written can miss an entry that commits after a later one was read; paging again finds it, and the summary is not affected. `docs/decisions/refunds.md` (R15)
- A ledger whose sums pass 2^53 - 1 cents answers 500 instead of a rounded figure. `docs/decisions/refunds.md` (R28)
- Email addresses are printable ASCII only. `docs/decisions/foundation.md` (F7)
- One API process runs the HTTP server and every background loop; the per-webhook delivery limit holds per process. `DECISIONS.md` (E9), `docs/decisions/webhooks.md` (W15)
- CSV exports are capped in number, not in size: memory is up to 8 times the largest export. `docs/decisions/door.md` (G19, G20)
- While sales are closed, a lapsed unit with a waiting buyer shows as taken for up to one sweep. `docs/decisions/events.md` (V6)
- After an edit moves a started event's start into the future, a released unit can be out of the waitlist's reach for about a second, and a CSV import can take it. `docs/decisions/orders.md` (H29, H30)
- A list page of 100 orders with 1,000 tickets each can exceed what one JSON answer holds. `docs/decisions/transfers.md`
- DNS rebinding against webhook delivery is not tested. `reports/security/1300-a721e52.md`
- The `postgres:17-alpine` image has known vulnerabilities in its own packages. `reports/security/1300-a721e52.md`
