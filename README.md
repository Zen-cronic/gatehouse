# Gatehouse

**Start here**, in this order: this file, [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`DECISIONS.md`](DECISIONS.md), [`HARNESS.md`](HARNESS.md), [`docs/TEST-PLAN.md`](docs/TEST-PLAN.md).

Gatehouse is a multi-tenant event-ticketing API built to [`SPEC.md`](SPEC.md), including Addendum A (teams) and, from Addendum B, fees and tax and ticket transfers (promo codes and reserved seats are not on `main` yet): organizations create events and sell tickets, buyers order and pay, staff check people in, and webhooks report what happened. It is one Node 24 process (TypeScript, Fastify 5, the `pg` driver) in front of PostgreSQL 17, run by Docker Compose. This file is the index: it holds how to run the service and its tests, and points to where everything else lives.

## Run it

From a fresh clone, with no `.env` file:

```sh
docker compose up
curl http://localhost:8080/api/health        # 200 {"status":"ok"} once the app is ready
docker compose down -v                       # reset: removes the data and the generated secrets
```

The API listens on port 8080 and every route is under `/api`. The compose file passes three settings through to the API:

| Setting | Default in `docker-compose.yml` | Meaning |
|---|---|---|
| `ORDER_HOLD_SECONDS` | `600` | How long a pending order holds stock |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Base delay of the webhook retry backoff |
| `WEBHOOK_ALLOWED_HOSTS` | empty | Host names exempt from the private-address block |

No credential is written in the repo. A one-shot `init` service generates the database passwords and the application key the first time the stack starts; the header of `docker-compose.yml` and the "Configuration" section of `docs/ARCHITECTURE.md` explain it.

A five-minute `curl` walkthrough (register, org, event, order, pay, tickets) is in [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md). The API contract is [`docs/openapi.yaml`](docs/openapi.yaml); a readable route reference will sit beside it.

## Run the tests

**Functional tests** are black-box HTTP tests run with `node:test` against a running stack (`BASE_URL`, default `http://localhost:8080`). This is the command in `package.json` and `.agent-harness.json`:

```sh
docker compose up -d --wait --build
npm test        # node --test --test-force-exit --test-timeout=60000 "tests/**/*.test.mjs"
```

The landing gate, `harness/scripts/land.sh`, runs every test file on its own against a rebuilt stack. It then restarts the stack with a 3 second hold and an allowed webhook host and runs the 19 timing files (`*.expiry.test.mjs`, `*.delivery.test.mjs`) again, because hold expiry and webhook delivery cannot be tested in reasonable time with a 600 second hold and every private address blocked. To run that second pass by hand:

```sh
ORDER_HOLD_SECONDS=3 WEBHOOK_RETRY_BASE_SECONDS=1 WEBHOOK_ALLOWED_HOSTS=host.docker.internal \
  docker compose up -d --wait --build
ORDER_HOLD_SECONDS=3 WEBHOOK_RETRY_BASE_SECONDS=1 WEBHOOK_TEST_HOST=host.docker.internal \
  node --test --test-force-exit --test-timeout=60000 tests/**/*.expiry.test.mjs tests/**/*.delivery.test.mjs
```

**Load and correctness under load** (`load/`). `load/run.sh` takes scenario ids (`P1` to `P14`, `C1` to `C20`; none means `P1` to `P10` and `C1` to `C13`) and runs them against a separate probe stack (`BASE_URL`, default `http://localhost:8186`). `RESEED=1` resets that stack and seeds it with `load/seed.mjs`. The P scenarios run in k6 (`grafana/k6` image), the C scenarios as Node scripts. Each run writes `reports/load/<HHMM>-<commit>.md`.

```sh
RESEED=1 load/run.sh            # every scenario
load/run.sh P1 P8 C1 C8         # only these
```

**Security** (`security/`). The commands from `reports/security/1300-a721e52.md`:

```sh
node security/setup-tenants.mjs           # two peer tenants, tokens for the fuzzer
node security/tenant-matrix.mjs           # S1 to S4: every route as every kind of caller
uvx schemathesis --config-file security/schemathesis.toml run docs/openapi.yaml --url http://localhost:8187
node security/s5-auth.mjs
node security/s6-webhook-addresses.mjs    # needs WEBHOOK_ALLOWED_HOSTS=host.docker.internal
node security/s7-s8-files.mjs
node security/s9-s10-secrets.mjs          # needs WEBHOOK_ALLOWED_HOSTS=host.docker.internal
node security/s12-bad-input-cost.mjs
```

The static scanners (Semgrep CE, Gitleaks, Trivy 0.77.0 pinned by digest, `npm audit --omit=dev`) and how each was run are listed in `reports/security/1240-40b1549.md`, section "S11 static layer, triaged".

## Where the tests are

| Kind | What it checks | Path | Files | Results |
|---|---|---|---|---|
| Functional, by area | The spec, area by area: `door` 12, `events` 15, `identity` 7, `ledger` 5, `orders` 12, `platform` 4, `refunds` 7, `waitlist` 6, `webhooks` 10 | `tests/<area>/` | 78 | gate output |
| Regression | One file per bug found in review, failing without its fix | `tests/regression/` | 68 | gate output |
| Teams | Addendum A: the team routes | `tests/teams/` | 8 | gate output |
| Team access | Addendum A: team rules on events, door, money and webhooks | `tests/team-access/` | 23 | gate output |
| Addendum B | On `main`: fees and tax `pricing` 5, transfers `transfers` 11. Not on `main` yet: promo codes `promo` 8, reserved seats `seats` 9. Written from the spec before the code; the gate shows which pass | `tests/promo/`, `tests/pricing/`, `tests/seats/`, `tests/transfers/` | 33 | gate output |
| Trace | Each spec sentence mapped to the test that checks it; index in [`docs/README.md`](docs/README.md) | `docs/trace/` | 11 | |
| Load and stress | P1 to P14 (performance), C1 to C20 (correctness under load) | `load/`, plan in `docs/TEST-PLAN.md` | | `reports/load/` |
| Security | S1 to S18: two-tenant matrix, fuzzing, attack scripts, static scans | `security/`, plan in `docs/TEST-PLAN.md` | | `reports/security/` |

Shared test helpers are in `tests/helpers/`. 210 test files in all.

Latest results, from the report files themselves:

- `reports/load/1240-c79d393.md`: P2 to P8 pass at 50 clients; P8 (mixed traffic) p95 59 ms. P1 passed in `reports/load/1235-40b1549.md` (p95 28 ms), P10 in `reports/load/1216-e7e1b2f.md` (p95 27 ms).
- `reports/load/1321-6efa193.md`: P9 (stress at 200 clients) p95 219 ms with no 5xx, and p95 50 ms once back at 50 clients; P10 reads p95 25 ms during a login burst; C8 (ledger balance under mixed traffic) 10 rounds, 0 bad.
- C1 to C7, C9 to C11 and C13 pass with no bad round (10 rounds each; C11 20, C13 3) across `reports/load/1216-e7e1b2f.md` to `reports/load/1250-10bd96c.md`. C12 (restart during mixed traffic) keeps every paid order and a balanced ledger in 10 of 10 rounds, but is marked fail for 500 answers during the outage: `reports/load/1304-c135190.md`.
- `reports/security/1300-a721e52.md`: 650 of 650 two-tenant checks pass; Schemathesis 4.35.0 on all 43 operations finds no 5xx and no cross-tenant read; S5 to S10 and S12 pass; no open finding on the API.

- Addendum A under load, on the team code (`reports/load/1402-2ec47d9.md` to `reports/load/1434-2ec47d9.md`): C14 to C20 pass with 0 bad rounds; P11 to P13 pass; P1 to P8 pass again; P14 fails its target (p95 984 ms in `reports/load/1421-2ec47d9.md`, with no 5xx).
- `reports/security/1420-0a6c509.md`: S13 to S18 (teams) find no security finding.
- `reports/security/ft-fees-tax.md`: fees and tax, 331 checks, no finding. `reports/contract/1420-1fdac72-fees-tax-codex.md`: an outside contract run on fees and tax, 1,568 checks, no difference from the spec.
- `reports/security/transfers-1406.md`: transfers, one medium finding (a passed-on ticket's code shown to staff outside its team), fixed with a regression test; two low ones kept, with reasons in `docs/decisions/transfers.md`.

**Who ran what.** See `HARNESS.md`. Tests are written from the spec by a different model from the one that builds the module. Every landing is reviewed by another model, and each finding is reproduced before it is fixed.

## Architecture

A modular monolith: one folder per area of the spec under `src/modules/`, one request pipeline in `src/http/`, and a few shared seams in `src/shared/` that modules call instead of each other. Detail, with the rules for module builders, is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```mermaid
flowchart LR
  client["Client"]
  subgraph apiBox["api container, port 8080"]
    pipeline["Request pipeline: 401, 404, 403, 400, then the handler"]
    mods["Modules: auth, orgs, events, orders, refunds, door, webhooks, teams"]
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

Nine more diagrams (start-up, the API process, the pipeline, buying a ticket, order states, stock and the waitlist, webhooks, team access and the data model) are in [The system in diagrams](docs/ARCHITECTURE.md#the-system-in-diagrams).

| Topic | Where to read it | Code |
|---|---|---|
| Request pipeline and its fixed check order (401, 404, 403, 400, then the handler) | [The request pipeline](docs/ARCHITECTURE.md#the-request-pipeline) | `src/http/route.ts` |
| Identity: auth, orgs, members | [Identity](docs/ARCHITECTURE.md#identity-auth-and-orgs-modules) | `src/modules/auth/`, `src/modules/orgs/` |
| Events and ticket types | [Events module](docs/ARCHITECTURE.md#events-module) | `src/modules/events/` |
| Orders, payments, idempotency, expiry | [Orders module](docs/ARCHITECTURE.md#orders-module) | `src/modules/orders/` |
| Refunds, ledger, waitlist, event cancellation | [Refunds module](docs/ARCHITECTURE.md#refunds-module) | `src/modules/refunds/` |
| Check-in, attendees, CSV, covers | [Door module](docs/ARCHITECTURE.md#door-module) | `src/modules/door/` |
| Webhook routes and the delivery worker | [Webhooks module](docs/ARCHITECTURE.md#webhooks-module) | `src/modules/webhooks/` |
| Teams and team members | [Teams module](docs/ARCHITECTURE.md#teams-module) | `src/modules/teams/` |
| Fees and tax: amounts fixed per ticket at order time | [Fees and tax](docs/ARCHITECTURE.md#fees-and-tax) | `src/modules/orders/pricing.ts`, `src/modules/refunds/amounts.ts` |
| Reading and passing on a ticket | [Transfers module](docs/ARCHITECTURE.md#transfers-module) | `src/modules/transfers/` |
| Stock: counters, CHECK constraint, release to the waitlist | [Stock](docs/ARCHITECTURE.md#stock-srcsharedstockts) | `src/shared/stock.ts` |
| Money: integer cents, row locks in a fixed order, the append-only ledger | [Lock order](docs/ARCHITECTURE.md#lock-order), [Paying a ticket back exactly once](docs/ARCHITECTURE.md#paying-a-ticket-back-exactly-once) | `src/modules/orders/locks.ts`, `migrations/` |
| Webhook outbox (events written in the action's transaction) | [Webhook outbox](docs/ARCHITECTURE.md#webhook-outbox-srcsharedwebhook-eventsts) | `src/shared/webhook-events.ts` |
| Team access: the one place team rules live | [Team access](docs/ARCHITECTURE.md#team-access-srcsharedaccessts) | `src/shared/access.ts` |
| Background loops (expiry, waitlist catch-up, cleanup, delivery) | [Background loops](docs/ARCHITECTURE.md#background-loops-srcsharedloopsts) | `src/shared/loops.ts` |

## Decisions

[`DECISIONS.md`](DECISIONS.md) holds the judgment calls where the spec is silent: A, behaviour the spec leaves open (ids such as D12, which tests carry in their titles); B, engineering choices; C, the addenda, with Addendum A's open points A1 to A20 and Addendum B's B1 to B14; D, answers from the organizer. Each module's builder recorded finer calls in `docs/decisions/<module>.md` (`foundation`, `events`, `orders`, `refunds`, `door`, `webhooks`, `teams`, `pricing`, `transfers`).

## How it was built

[`HARNESS.md`](HARNESS.md): the rules every agent follows, which agent and model did what, the commands that gate the work and the review log. [`TIMELINE.md`](TIMELINE.md): the lead's steering log. The harness itself is in `.claude/` and `harness/`.

## Known limitations

- Promo codes and reserved seats (Addendum B parts 1 and 3) are not on `main` yet; their tests are, and fail until each part lands. `TIMELINE.md`
- Team writes and team lists under load (P14: create, move and delete in a 40-team tree) miss the 500 ms p95 target, at 984 ms with no 5xx. `reports/load/1421-2ec47d9.md`
- After a transfer, `holder_name` stays the buyer's: the spec's transfer changes only the email and the code. `docs/decisions/transfers.md`
- A client paging the ledger while payments are written can miss an entry that commits after a later one was read; paging again finds it, and the summary is not affected. `docs/decisions/refunds.md` (R15)
- Email addresses are printable ASCII only. `docs/decisions/foundation.md` (F7)
- Requests in flight while the database restarts answer 500; the API process stays up. `docs/decisions/foundation.md` (F50), `reports/load/1304-c135190.md`
- One API process runs the HTTP server and every background loop; the per-webhook delivery limit holds per process. `DECISIONS.md` (E9), `docs/decisions/webhooks.md` (W15)
- CSV exports are capped in number, not in size: memory is up to 8 times the largest export. `docs/decisions/door.md` (G19, G20)
- While sales are closed, a lapsed unit with a waiting buyer shows as taken for up to one sweep. `docs/decisions/events.md` (V6)
- DNS rebinding against webhook delivery is not tested. `reports/security/1300-a721e52.md`
- The `postgres:17-alpine` image has known vulnerabilities in packages we do not build. `reports/security/1300-a721e52.md`

## Repository map

| Path | What it is |
|---|---|
| `src/` | The API: `server.ts`, `config.ts`, `db/`, `http/`, `shared/`, `modules/` |
| `migrations/` | SQL migrations, applied by the one-shot `migrate` service |
| `tests/` | Functional, regression, team and Addendum B tests; helpers in `tests/helpers/` |
| `load/` | Load and correctness-under-load scripts, seed, runner |
| `security/` | Attack scripts and fuzzer settings |
| `reports/` | Load and security results, one file per run |
| `docs/` | Architecture, test plan, OpenAPI, walkthrough, trace, module decisions; index in [`docs/README.md`](docs/README.md) |
| `harness/`, `.claude/` | Agent rules, hooks, scripts, skills and agent definitions |
| `SPEC.md` | The spec, with Addenda A and B appended |
| `DECISIONS.md`, `HARNESS.md`, `TIMELINE.md`, `AGENTS.md` | Decisions, how it was built, the steering log, agent rules |
| `Dockerfile`, `docker-compose.yml`, `package.json` | Build and run |
