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

## Trace: each spec sentence to the test that checks it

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
| [`trace/pricing-promo.md`](trace/pricing-promo.md) | Addendum B parts 1 and 2: promo codes, fees and tax | `tests/promo/`, `tests/pricing/`, `tests/door/` |
| [`trace/seats.md`](trace/seats.md) | Addendum B part 3: reserved seats | `tests/seats/` |
| [`trace/transfers.md`](trace/transfers.md) | Addendum B part 4: ticket transfers | `tests/transfers/` |

Regression tests (`tests/regression/`, one file per bug found in review) are not traced here; each file's first line says what it pins.

Pointers in every document are checked by `node harness/scripts/check-doc-links.mjs`.
