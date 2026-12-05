# Documents under docs/

The index of this folder: what each document is for, in reading order, and the code or tests it describes. The repository's own index is [`README.md`](../README.md); the judgment calls are in [`DECISIONS.md`](../DECISIONS.md) and how the repo was built is in [`HARNESS.md`](../HARNESS.md).

## Read in this order

| Document | What it is for | Describes |
|---|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | How the API is put together: layout, the request pipeline, the shared seams, each module, tables and migrations | `src/`, `migrations/` |
| [`WALKTHROUGH.md`](WALKTHROUGH.md) | A five-minute `curl` tour: register, org, event, order, pay, tickets | the running API |
| [`openapi.yaml`](openapi.yaml) | The API contract, every route and shape | `src/modules/` |
| [`TEST-PLAN.md`](TEST-PLAN.md) | The load, stress and security scenarios (P, C and S ids) with pass criteria, and who runs each | `load/`, `security/`, results in `reports/` |

## Module decisions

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
| [`decisions/pricing.md`](decisions/pricing.md) | M | fees and tax: `src/modules/orders/pricing.ts`, `src/modules/refunds/amounts.ts`, `migrations/0700_fees_and_tax.sql` |
| [`decisions/transfers.md`](decisions/transfers.md) | T (the same letter as teams; see the ids in each file) | `src/modules/transfers/` |
| [`decisions/pricing.md`](decisions/pricing.md) | M | Addendum B fees and tax: `src/modules/orders/pricing.ts`, the amounts on orders and tickets, `src/modules/refunds/amounts.ts`, the ledger summary |
| [`decisions/promo.md`](decisions/promo.md) | PR | `src/modules/promo/` |

## Trace: each spec sentence to the test that checks it

The Status column in each trace file records the state when the test was written (often `failing`, before the code existed). The current state of every test is the gate's result (`harness/scripts/land.sh`), not that column.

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
| [`trace/pricing-promo.md`](trace/pricing-promo.md) | Addendum B parts 1 and 2: promo codes (not on `main` yet), fees and tax (on `main`) | `tests/promo/`, `tests/pricing/`, `tests/door/` |
| [`trace/seats.md`](trace/seats.md) | Addendum B part 3: reserved seats (not on `main` yet) | `tests/seats/` |
| [`trace/transfers.md`](trace/transfers.md) | Addendum B part 4: ticket transfers (on `main`) | `tests/transfers/` |

Regression tests (`tests/regression/`, one file per bug found in review) are not traced here; each file's first line says what it pins.

## Results

Load, stress, contract and security results live outside `docs/`, one file per run, most named `<HHMM>-<commit>.md`; the scenarios they run are in `TEST-PLAN.md`.

| Folder | What is in it |
|---|---|
| [`../reports/load/`](../reports/load/) | 13 load runs: `1216-e7e1b2f.md` to `1321-6efa193.md` (P1 to P10, C1 to C13), `1402-2ec47d9.md` to `1434-2ec47d9.md` (Addendum A: P11 to P14, C14 to C20, P1 to P8 again) |
| [`../reports/security/`](../reports/security/) | 5 security passes (`1240-40b1549.md`: S1 to S4 and S11; `1300-a721e52.md`: pass 2; `1420-0a6c509.md`: teams, S13 to S18; `ft-fees-tax.md`: fees and tax, scripts `security/ft-*.mjs`; `transfers-1406.md`: transfers, scripts `security/transfers-*.mjs`), with the raw scanner output beside them (`*.sarif`, `npm-audit.json`, the `schemathesis` folder) |
| [`../reports/contract/`](../reports/contract/) | Outside contract and concurrency runs, written by another model from the spec alone: `1420-1fdac72-fees-tax-codex.md` (fees and tax), its scripts in the `codex-fees-tax` folder beside it |

Pointers in every document are checked by `node harness/scripts/check-doc-links.mjs`.
