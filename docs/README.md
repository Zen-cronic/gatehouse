# Documents under docs/

The index of this folder: what each document is for, in reading order, and the code or tests it describes. The repository's own index is [`README.md`](../README.md); the judgment calls are in [`DECISIONS.md`](../DECISIONS.md) and how the repo was built is in [`HARNESS.md`](../HARNESS.md).

## Reading order

| Document | What it is for | Describes |
|---|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | How the API is put together: nine diagrams, layout, the request pipeline, the shared seams, each module, tables and migrations | `src/`, `migrations/` |
| [`WALKTHROUGH.md`](WALKTHROUGH.md) | A five-minute `curl` tour: register, org, event, order, pay, tickets | the running API |
| [`openapi.yaml`](openapi.yaml) | The API contract, every route and shape | `src/modules/` |
| [`TEST-PLAN.md`](TEST-PLAN.md) | The load, stress and security scenarios (P, C and S ids) with pass criteria, and who runs each | `load/`, `security/`, results in `reports/` |
| [`OBSERVABILITY.md`](OBSERVABILITY.md) | What the service logs, what it never logs, health, and what production would add | `src/http/app.ts`, `src/shared/safe-error.ts` |
| [`COVERAGE.md`](COVERAGE.md) | Every part of the spec mapped to the harness stage that tested or documented it, by scoring category, with the gaps | the whole repository |

## Decisions

The judgment calls each module's builder made below the level of `DECISIONS.md`. Each file names the `DECISIONS.md` ids it follows.

| Document | Ids | Describes |
|---|---|---|
| [`decisions/foundation.md`](decisions/foundation.md) | F | `src/http/`, `src/db/`, `src/shared/`, `src/modules/auth/`, `src/modules/orgs/`, `migrations/` |
| [`decisions/events.md`](decisions/events.md) | V | `src/modules/events/` |
| [`decisions/orders.md`](decisions/orders.md) | H | `src/modules/orders/` |
| [`decisions/refunds.md`](decisions/refunds.md) | R | `src/modules/refunds/` |
| [`decisions/door.md`](decisions/door.md) | G | `src/modules/door/` |
| [`decisions/webhooks.md`](decisions/webhooks.md) | W | `src/modules/webhooks/` |
| [`decisions/teams.md`](decisions/teams.md) | T | `src/modules/teams/` |
| [`decisions/transfers.md`](decisions/transfers.md) | K | `src/modules/transfers/` |
| [`decisions/pricing.md`](decisions/pricing.md) | M | Addendum B fees and tax: `src/modules/orders/pricing.ts`, the amounts on orders and tickets, `src/modules/refunds/amounts.ts`, the ledger summary |
| [`decisions/promo.md`](decisions/promo.md) | PR | `src/modules/promo/` |
| [`decisions/seats.md`](decisions/seats.md) | SE | `src/modules/seats/`, migration `0720` |

## Traceability

Each spec sentence, mapped to the test that checks it. The Status column in each trace file records the state when the test was written (often `failing`, before the code existed). The current state of every test is the gate's result (`harness/scripts/land.sh`), not that column.

| Document | Spec part | Tests |
|---|---|---|
| [`trace/identity.md`](trace/identity.md) | Auth, orgs, members, runtime contract | `tests/identity/`, `tests/platform/` |
| [`trace/events.md`](trace/events.md) | Events, time zones, ticket types, public routes | `tests/events/` |
| [`trace/orders.md`](trace/orders.md) | Orders, idempotency, payments, expiry | `tests/orders/` |
| [`trace/refunds.md`](trace/refunds.md) | Refunds, ledger, waitlist, event cancellation | `tests/refunds/`, `tests/ledger/`, `tests/waitlist/` |
| [`trace/door-webhooks.md`](trace/door-webhooks.md) | Check-in, attendees, CSV, covers, webhooks | `tests/door/`, `tests/webhooks/` |
| [`trace/teams.md`](trace/teams.md) | Addendum A: the team routes | `tests/teams/`, `tests/team-access/` |
| [`trace/team-access-events-door.md`](trace/team-access-events-door.md) | Addendum A: team rules on events and the door | `tests/team-access/` |
| [`trace/team-access-money-webhooks.md`](trace/team-access-money-webhooks.md) | Addendum A: team rules on orders, refunds, ledger, webhooks | `tests/team-access/` |
| [`trace/pricing-promo.md`](trace/pricing-promo.md) | Addendum B parts 1 and 2: promo codes and fees and tax (both on `main`) | `tests/promo/`, `tests/pricing/`, `tests/door/` |
| [`trace/seats.md`](trace/seats.md) | Addendum B part 3: reserved seats (on `main`) | `tests/seats/` |
| [`trace/transfers.md`](trace/transfers.md) | Addendum B part 4: ticket transfers (on `main`) | `tests/transfers/` |

Regression tests (`tests/regression/`, one file per bug found in review) are not traced here; each file's first line says what it pins.

## Results

Load, stress, contract and security results live outside `docs/`, one file per run, most named `<HHMM>-<commit>.md`; the scenarios they run are in `TEST-PLAN.md`.

| Folder | What is in it |
|---|---|
| [`../reports/load/`](../reports/load/) | 47 load runs: `1216-e7e1b2f.md` to `1321-6efa193.md` (P1 to P10, C1 to C13), `1402-2ec47d9.md` to `1434-2ec47d9.md` (Addendum A: P11 to P14, C14 to C20, P1 to P8 again), `1443-40b1549.md` to `1539-4993a74.md` (lock fixes, the combined workload, lapsed holds, the order-commit change), `1547-97c563e-backlog.md` to `1552-97c563e.md` (the order path's pass of record, with and without a backlog of lapsed holds), `1554-a9be58d.md` (stress with reserved seats), `1558-a9be58d-soak.md` (a five-minute soak), `1611-85e5562.md` (the race scenarios on the order path review fixes), `ft-fees-tax.md`, `promo-codes.md`, `seats-1421.md` and `transfers-1428.md` (Addendum B parts) |
| [`../reports/security/`](../reports/security/) | 8 security passes (`1240-40b1549.md`: S1 to S4 and S11; `1300-a721e52.md`: pass 2; `1420-0a6c509.md`: teams, S13 to S18; `ft-fees-tax.md`: fees and tax, scripts `security/ft-*.mjs`; `transfers-1406.md`: transfers, scripts `security/transfers-*.mjs`; `promo-codes.md`: promo codes, scripts `security/promo-*.mjs`; `1526-7882441-round3.md`: round 3 over everything on `main`, scripts `security/combined-*.mjs`; `seats-1410.md`: reserved seats), with the raw scanner output beside them (`*.sarif`, `npm-audit.json`, the `schemathesis` folder) |
| [`../reports/acceptance/`](../reports/acceptance/) | The spec-only acceptance runs (base spec, Addendum A, Addendum B), indexed in its own `README.md`; scripts in `acceptance/` |
| [`../reports/e2e/`](../reports/e2e/) | End-to-end journeys across features (`tests/combined/`): `1517-4cf8482.md` |
| [`../reports/conformance/`](../reports/conformance/) | 8 conformance rounds (`1410-b087d2a.md` to `1621-e8ff94f.md`): the running API checked sentence by sentence against the spec, by the scripts in `conformance/` (how to run them: the top of `conformance/lib.mjs`) |
| [`../reports/contract/`](../reports/contract/) | Outside contract and concurrency runs, written by another model from the spec alone: `1420-1fdac72-fees-tax-codex.md` (fees and tax), its scripts in the `codex-fees-tax` folder beside it |

## Reports

From the report files themselves, for the runs up to 14:34. Later runs (`reports/load/1443-40b1549.md` onward, `reports/security/promo-codes.md`, `reports/conformance/`) are not summarised here; the first lines of each report give its result.

- `reports/load/1240-c79d393.md`: P2 to P8 pass at 50 clients; P8 (mixed traffic) p95 59 ms. P1 passed in `reports/load/1235-40b1549.md` (p95 28 ms), P10 in `reports/load/1216-e7e1b2f.md` (p95 27 ms).
- `reports/load/1321-6efa193.md`: P9 (stress at 200 clients) p95 219 ms with no 5xx, and p95 50 ms once back at 50 clients; P10 reads p95 25 ms during a login burst; C8 (ledger balance under mixed traffic) 10 rounds, 0 bad.
- C1 to C7, C9 to C11 and C13 pass with no bad round (10 rounds each; C11 20, C13 3) across `reports/load/1216-e7e1b2f.md` to `reports/load/1250-10bd96c.md`. C12 (restart during mixed traffic) keeps every paid order and a balanced ledger in 10 of 10 rounds, but is marked fail for 500 answers during the outage: `reports/load/1304-c135190.md`.
- `reports/security/1300-a721e52.md`: 650 of 650 two-tenant checks pass; Schemathesis 4.35.0 on all 43 operations finds no 5xx and no cross-tenant read; S5 to S10 and S12 pass; no open finding on the API.
- Addendum A under load, on the team code (`reports/load/1402-2ec47d9.md` to `reports/load/1434-2ec47d9.md`): C14 to C20 pass with 0 bad rounds; P11 to P13 pass; P1 to P8 pass again; P14 fails its target (p95 984 ms in `reports/load/1421-2ec47d9.md`, with no 5xx); after the lock fixes its team writes have a p95 of 548 to 761 ms (`reports/load/1455-7882441.md`, `reports/load/1501-7882441.md`).
- `reports/security/1420-0a6c509.md`: S13 to S18 (teams) find no security finding.
- `reports/security/ft-fees-tax.md`: fees and tax, 331 checks, no finding. `reports/contract/1420-1fdac72-fees-tax-codex.md`: an outside contract run on fees and tax, 1,568 checks, no difference from the spec.
- `reports/security/1526-7882441-round3.md`: round 3 over all of `main` at `7882441`, one medium finding (a staff member being removed reads another team's data for one request), fixed by `5addc8a` (membership, role and teams read in one statement; F61).
- `reports/security/transfers-1406.md`: transfers, one medium finding (a passed-on ticket's code shown to staff outside its team) and two low ones (the holder name after a transfer, recipient addresses that cannot receive mail). All three were fixed, each with a regression test; the rulings are in `decisions/transfers.md`.

## Known limitations

Every limit below is recorded in the decision row or report it points to. This is the only list; `README.md` points here.

- Team create, move and delete miss the 500 ms p95 target with 50 clients in one org: 548 to 761 ms, no 5xx; team reads meet it. `decisions/teams.md` (T19), `../reports/load/1455-7882441.md`, `../reports/load/1501-7882441.md`
- A member change takes one advisory lock per owner, so an org with several thousand owners may exceed PostgreSQL's lock table and answer 500 (an untested estimate). `decisions/teams.md` (T22)
- The line in which an org's tree writes wait has no length limit and no timeout; it is bounded by the open connections. `decisions/teams.md` (T21)
- 50 clients ordering and then paying or cancelling on one or two ticket types wait for each other under the stock lock: p95 959 ms for seats and 878 ms unseated, measured at 14:25, before the order-commit change (E11). `decisions/seats.md` (SE17), `TEST-PLAN.md` "Known limit: many buyers on one ticket type"
- The attendee list of an 80,000-ticket event has a p95 of 981 ms at 50 clients. `../reports/load/transfers-1428.md`
- Requests in flight while the database restarts answer 500; the API stays up and no paid order is lost. `decisions/foundation.md` (F50), `../reports/load/1304-c135190.md`
- A client paging the ledger while payments are written can miss an entry that commits late; paging again finds it, and the summary is right. `decisions/refunds.md` (R15)
- A ledger whose sums pass 2^53 - 1 cents answers 500 instead of a rounded figure. `decisions/refunds.md` (R28)
- The API's database role may update and delete rows in every table except the ledger, promo and refund tables included; only the ledger is append-only in the database. `decisions/foundation.md` (F46)
- Logout accepts and ignores any body, including one that is only a byte-order mark. `decisions/foundation.md` (F57)
- Email addresses are printable ASCII only. `decisions/foundation.md` (F7)
- One API process runs the HTTP server and every background loop; the per-webhook delivery limit holds per process. `../DECISIONS.md` (E9), `decisions/webhooks.md` (W15)
- CSV exports are capped in number, not in size: memory is up to 8 times the largest export. `decisions/door.md` (G19, G20)
- While sales are closed, a lapsed unit with a waiting buyer shows as taken for up to one sweep. `decisions/events.md` (V6)
- After an edit moves a started event's start into the future, a released unit can be out of the waitlist's reach for about a second, and a CSV import can take it. `decisions/orders.md` (H29, H30)
- A list page of 100 orders with 1,000 tickets each can exceed what one JSON answer holds. `decisions/transfers.md`
- DNS rebinding against webhook delivery is not tested. `../reports/security/1526-7882441-round3.md`
- The `postgres:17-alpine` image has known vulnerabilities in its own packages. `../reports/security/1526-7882441-round3.md`

## Testing

**Functional tests** are black-box HTTP tests run with `node:test` against a running stack (`BASE_URL`, default `http://localhost:8080`). This is the command in `package.json` and `.agent-harness.json`:

```sh
docker compose up -d --wait --build
npm test        # node --test --test-force-exit --test-timeout=60000 "tests/**/*.test.mjs"
```

The landing gate, `harness/scripts/land.sh`, runs every test file on its own against a rebuilt stack. It then restarts the stack with a 3 second hold and an allowed webhook host and runs the 20 timing files (`*.expiry.test.mjs`, `*.delivery.test.mjs`) again, because hold expiry and webhook delivery cannot be tested in reasonable time with a 600 second hold and every private address blocked. On the default settings those files skip themselves. To run that second pass by hand:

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

**Who ran what.** See [`HARNESS.md`](../HARNESS.md). Tests are written from the spec by a different model from the one that builds the module. Every landing is reviewed by another model, and each finding is reproduced before it is fixed.

## Test suites

Counted at commit `f89a1bf`; the transfers fix landing (`420efb1`) ran 250 of 250 test files green. The current state of every test is the gate's result (`harness/scripts/land.sh`).

| Kind | What it checks | Path | Files | Results |
|---|---|---|---|---|
| Functional, by area | The spec, area by area: `door` 12, `events` 15, `identity` 7, `ledger` 5, `orders` 12, `platform` 4, `refunds` 7, `waitlist` 6, `webhooks` 10 | `tests/<area>/` | 78 | gate output |
| Regression | One file per bug found in review, failing without its fix | `tests/regression/` | 96 | gate output |
| Combined journeys | End-to-end journeys across the base spec and both addenda, written from the spec alone | `tests/combined/` | 12 | gate output; report in `../reports/e2e/1517-4cf8482.md` |
| Teams | Addendum A: the team routes | `tests/teams/` | 8 | gate output |
| Team access | Addendum A: team rules on events, door, money and webhooks | `tests/team-access/` | 23 | gate output |
| Addendum B | All four parts on `main`: promo codes `promo` 8, fees and tax `pricing` 5, reserved seats `seats` 9, transfers `transfers` 11. Written from the spec before the code | `tests/promo/`, `tests/pricing/`, `tests/seats/`, `tests/transfers/` | 33 | gate output |
| Trace | Each spec sentence mapped to the test that checks it; index above | `docs/trace/` | 11 | |
| Load and stress | P1 to P14 (performance), C1 to C20 (correctness under load) | `load/`, plan in `TEST-PLAN.md` | | `reports/load/` |
| Security | S1 to S18: two-tenant matrix, fuzzing, attack scripts, static scans | `security/`, plan in `TEST-PLAN.md` | | `reports/security/` |

Shared test helpers are in `tests/helpers/`. 250 test files in all.

## Architecture

Nine diagrams beyond the one in [`README.md`](../README.md) (start-up, the API process, the pipeline, buying a ticket, order states, stock and the waitlist, webhooks, team access and the data model) are in [The system in diagrams](ARCHITECTURE.md#the-system-in-diagrams).

| Topic | Where to read it | Code |
|---|---|---|
| Request pipeline and its fixed check order (401, 404, 403, 400, then the handler) | [The request pipeline](ARCHITECTURE.md#the-request-pipeline) | `src/http/route.ts` |
| Identity: auth, orgs, members | [Identity](ARCHITECTURE.md#identity-auth-and-orgs-modules) | `src/modules/auth/`, `src/modules/orgs/` |
| Events and ticket types | [Events module](ARCHITECTURE.md#events-module) | `src/modules/events/` |
| Orders, payments, idempotency, expiry | [Orders module](ARCHITECTURE.md#orders-module) | `src/modules/orders/` |
| Refunds, ledger, waitlist, event cancellation | [Refunds module](ARCHITECTURE.md#refunds-module) | `src/modules/refunds/` |
| Check-in, attendees, CSV, covers | [Door module](ARCHITECTURE.md#door-module) | `src/modules/door/` |
| Webhook routes and the delivery worker | [Webhooks module](ARCHITECTURE.md#webhooks-module) | `src/modules/webhooks/` |
| Teams and team members | [Teams module](ARCHITECTURE.md#teams-module) | `src/modules/teams/` |
| Fees and tax: amounts fixed per ticket at order time | [Fees and tax](ARCHITECTURE.md#fees-and-tax) | `src/modules/orders/pricing.ts`, `src/modules/refunds/amounts.ts` |
| Reading and passing on a ticket | [Transfers module](ARCHITECTURE.md#transfers-module) | `src/modules/transfers/` |
| Promo codes | [Promo module](ARCHITECTURE.md#promo-module) | `src/modules/promo/` |
| Reserved seats: seat maps and buying seats | [Seats module](ARCHITECTURE.md#seats-module) | `src/modules/seats/` |
| Stock: counters, CHECK constraint, release to the waitlist | [Stock](ARCHITECTURE.md#stock-srcsharedstockts) | `src/shared/stock.ts` |
| Money: integer cents, row locks in a fixed order, the append-only ledger | [Lock order](ARCHITECTURE.md#lock-order), [Paying a ticket back exactly once](ARCHITECTURE.md#paying-a-ticket-back-exactly-once) | `src/modules/orders/locks.ts`, `migrations/` |
| Webhook outbox (events written in the action's transaction) | [Webhook outbox](ARCHITECTURE.md#webhook-outbox-srcsharedwebhook-eventsts) | `src/shared/webhook-events.ts` |
| Team access: the one place team rules live | [Team access](ARCHITECTURE.md#team-access-srcsharedaccessts) | `src/shared/access.ts` |
| Background loops (expiry, waitlist catch-up, cleanup, delivery) | [Background loops](ARCHITECTURE.md#background-loops-srcsharedloopsts) | `src/shared/loops.ts` |

## Configuration

The compose file passes three settings through to the API. The full list, with the database settings, is in the "Configuration" section of `ARCHITECTURE.md`.

| Setting | Default in `docker-compose.yml` | Meaning |
|---|---|---|
| `ORDER_HOLD_SECONDS` | `600` | How long a pending order holds stock |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Base delay of the webhook retry backoff |
| `WEBHOOK_ALLOWED_HOSTS` | empty | Host names exempt from the private-address block |

## Repository layout

Reading order for the whole repository: [`README.md`](../README.md), [`ARCHITECTURE.md`](ARCHITECTURE.md), [`DECISIONS.md`](../DECISIONS.md), [`HARNESS.md`](../HARNESS.md), [`TEST-PLAN.md`](TEST-PLAN.md).

`DECISIONS.md` has four parts: A, behaviour the spec leaves open (ids such as D12, which tests carry in their titles); B, engineering choices; C, the addenda, with Addendum A's open points A1 to A20 and Addendum B's B1 to B14; D, answers from the organizer. `HARNESS.md` holds the rules every agent follows, which agent did what, the commands that gate the work and the review log. `TIMELINE.md` is the lead's steering log.

| Path | What it is |
|---|---|
| `src/` | The API: `src/server.ts`, `src/config.ts`, `src/db/`, `src/http/`, `src/shared/`, `src/modules/` |
| `migrations/` | SQL migrations, applied by the one-shot `migrate` service |
| `tests/` | Functional, regression, team and Addendum B tests; helpers in `tests/helpers/` |
| `load/` | Load and correctness-under-load scripts, seed, runner |
| `security/` | Attack scripts and fuzzer settings |
| `reports/` | Load, security, conformance and contract results, one file per run |
| `docs/` | Architecture, test plan, OpenAPI, walkthrough, observability, coverage, trace, module decisions; this file is its index |
| `harness/`, `.claude/` | Agent rules, hooks, scripts, skills and agent definitions |
| `conformance/` | Conformance scripts, one per area (`a_openapi.mjs` to `z_seats_changes.mjs`; `x_order_races.mjs` for the order path fixes, `z_seats_changes.mjs` for the seats review fixes), results in `reports/conformance/` |
| `acceptance/` | Acceptance judge scripts, one folder per part (base spec, Addendum A, Addendum B), results in `reports/acceptance/` |
| `.github/workflows/ci.yml` | CI on every push to `main`: a fresh clone started with plain `docker compose up` on Linux, then `harness/scripts/ci-smoke.sh` (the walkthrough as a smoke test); first green run 47565457534 |
| `SPEC.md` | The spec, with Addenda A and B appended |
| `DECISIONS.md`, `HARNESS.md`, `TIMELINE.md`, `AGENTS.md` | Decisions, how it was built, the steering log, agent rules |
| `Dockerfile`, `docker-compose.yml`, `package.json` | Build and run |

Pointers in every document are checked by `node harness/scripts/check-doc-links.mjs`.
