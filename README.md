# Gatehouse

Gatehouse is a multi-tenant event-ticketing API built to [`SPEC.md`](SPEC.md) and its two addenda: organizations create events and sell tickets, buyers order and pay, staff check people in, and webhooks report what happened. It is one Node 24 process (TypeScript, Fastify 5, the `pg` driver) in front of PostgreSQL 17, started by Docker Compose.

Built by coding agents working under the agent harness at https://github.com/Zen-cronic/agent-harness (rules, skills, review and landing workflow); [`HARNESS.md`](HARNESS.md) shows how it was used here.

## Getting started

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

## Features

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
| Addendum B part 3: reserved seats | `src/modules/seats/` | `tests/seats/` | Landed, tests pass |
| Addendum B part 4: ticket transfers | `src/modules/transfers/` | `tests/transfers/` | Landed, tests pass |

The status is the landing gate's result (`harness/scripts/land.sh`): it runs every test file on its own against a rebuilt stack before a change reaches `main`. The count at the last landing is at the top of [`TIMELINE.md`](TIMELINE.md). `tests/regression/` holds one file per bug found in review.

## Architecture

```mermaid
flowchart LR
  client["Client"]
  subgraph apiBox["api container, port 8080"]
    pipeline["Request pipeline: 401, 404, 403, 400, then the handler"]
    mods["Modules: auth, orgs, events, orders, refunds, door, webhooks, teams, promo, seats, transfers"]
    loops["Background loops: hold sweeper in batches per event, waitlist catch-up, webhook worker, cleanup"]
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
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has nine detailed diagrams (start-up, the API process, the pipeline, buying a ticket, order states, stock and the waitlist, webhooks, team access, the data model) and a section per module.

## Documentation

| Question | Answer |
|---|---|
| What was asked? The spec and both addenda | [`SPEC.md`](SPEC.md) |
| What was decided where the spec is silent? | [`DECISIONS.md`](DECISIONS.md), with each module's finer calls in `docs/decisions/` |
| How did agents build and check it, and where are the harness files? | [`HARNESS.md`](HARNESS.md); the files are in `.claude/` and `harness/`, copied from the agent harness at https://github.com/Zen-cronic/agent-harness |
| What does each route take and answer? | [`docs/openapi.yaml`](docs/openapi.yaml) |
| How do I click through the live demo, and which endpoint does each step call? | [`docs/CLICK-THROUGH.md`](docs/CLICK-THROUGH.md) |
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
| What has a known limit, and why? | [`docs/README.md`](docs/README.md#known-limitations), one line each with the decision or report behind it |
| What happened when, and what is the current status? | [`TIMELINE.md`](TIMELINE.md) |
| Everything else: tests by folder, results by report, architecture by topic, the full test commands | [`docs/README.md`](docs/README.md) |

## Testing

```sh
docker compose up -d --wait --build   # the stack the tests talk to
npm test                              # every functional test, over HTTP, against BASE_URL (default http://localhost:8080)
npm run typecheck                     # tsc with no output
```

The tests are black-box `node:test` files. The hold-expiry and webhook-delivery files skip themselves on the default settings; they need a short hold and an allowed webhook host. Those commands, and the ones for the load and security runs, are in [Testing](docs/README.md#testing).
