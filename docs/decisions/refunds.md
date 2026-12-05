# Decisions: refunds

Judgment calls made while building refunds, the ledger route, the waitlist routes and the effects of cancelling an event (`src/modules/refunds/`). `SPEC.md` and section A of `DECISIONS.md` (D1, D26, D27, D29, D31 to D34) win wherever they speak; these fill what they leave open.

## Refunds

| Id | Open point | Our call | Why |
|---|---|---|---|
| R1 | Order of the refund checks | The body's shape first, as on every route: `ticket_ids` missing, not a list of strings, empty, or naming an id twice is 400 `validation_error` before the order is looked at. Then the replay of a stored response, the order's state (409 `invalid_order_state`), a ticket that is not part of this order (400), a key used for a different request (409 `idempotency_conflict`), and the tickets one by one (`already_refunded`, `ticket_checked_in`). Updated 2026-12-05: an empty list and a repeated id used to be checked after the order's state; three independent readers of the spec expected a 400 for them whatever the order's state, and D31 was narrowed. A ticket that is not in the order stays after the state: an order that cannot be refunded has no ticket a caller could validly name, so "others return 409 `invalid_order_state`" is only reachable when the state is checked first. The review of the first landing also asked for `idempotency_conflict` ahead of the state; that was not taken. | D1 puts body validation before every 409; D31 as narrowed |
| R2 | What a ticket id may be | Any string of at most 100 characters passes the shape check. One that is not an id names no ticket: 400 at the "not in this order" step, after the order's state. Ids compare without regard to letter case, also when looking for an id named twice. | D31: "a list of strings", then the state, then the tickets |
| R3 | The answer for a ticket that cannot be named | A ticket of another order, of another org, an imported ticket and an unknown id get the same 400 and the same message. | Nothing shows that another tenant's ticket exists |
| R4 | `refund.ticket_ids` | The ids in the order the request gave them, lower-cased. | The response describes the request that was made |
| R5 | What a replay returns | The stored first response: the refund and the order as it was then. | D26, H3 |
| R6 | Who may refund at the moment of the write | The caller's membership row is read again, with a shared lock, as the first statement of the refund transaction. No row is 404 and a role other than owner is 403, also for a replay. A removal or demotion that runs at the same time either commits first and is seen, or waits for the refund. | The pipeline checks the role before the body is read; a refund must not go through on a role that was taken away in between |
| R7 | State read before the locks | Nothing. The route's `load` only decides the 404. The order's status, its tickets and their prices are read after the event, ticket type and order locks are held. | A refund racing a refund, a check-in or a cancellation must decide on the rows as they are |
| R8 | The order's status after a refund | `refunded` when no ticket of the order is left that is not void, otherwise `partially_refunded`. A checked-in ticket is not void, so an order with one stays `partially_refunded`. | The spec: "when all its tickets are void" |
| R9 | A refund after sales closed or the event started | Allowed. The units go back to the ticket type, and nobody is promoted while sales are closed (D34). | The spec limits refunds by order and ticket state only |
| R10 | Lock order | The idempotency key, the event (shared), every ticket type of the order in ascending id, the order row, then the named tickets. The ledger entry is written after the stock is released. | The orders module's order (`locks.ts`), so a refund cannot deadlock with checkout, payment, expiry or a cancellation |
| R11 | A void ticket | Final. A database trigger (migration 0300) refuses every update of a ticket whose status is `void`. | The last line of defence against paying a ticket back twice: the voiding statement is the only one that pays back, and it cannot run on the same ticket again |
| R12 | How the amount reaches the ledger | The prices are read from the locked tickets, the refund row is written, then one statement voids the tickets and returns what it changed, grouped by refund. The refund's amount must equal the sum that statement returned and every ticket must have changed, or the transaction is rolled back. The ledger entry copies the refund row's amount. | No amount is written that the voided tickets do not add up to |

## Ledger

| Id | Open point | Our call | Why |
|---|---|---|---|
| R13 | Reading the page and the summary | One SQL statement returns both, so they come from one snapshot. That statement also reads the caller's membership (R26). The summary is computed from the entries on every request (`SUM(amount_cents)::bigint` per type over the whole org); `net_cents` is computed in the same statement. No running total is stored. | "The summary always covers the whole org", and it can never drift from the entries |
| R14 | Filters | None. `limit` and `cursor` only; other query parameters are ignored (D2). | The spec lists none |
| R15 | Entries that commit out of order | Known limit, shared with every list (D7): `seq` is given when a row is inserted, not when it commits. A client that pages through the ledger while payments are being written can miss an entry that commits after a later one was already read. The summary is not affected, and a read made after the writes have finished sees every entry. | Closing it needs every ledger write of an org to run one at a time, which the payment path does not do today |

| R26 | Who may read the ledger at the moment of the read | The ledger statement reads the caller's membership row in the same snapshot as the entries, and its totals and page are empty unless that row says owner. No row is 404; staff is 403. An owner removed or demoted between the route's role check and the read gets no figures. No lock is taken. Updated 2026-12-05 after the review of the first landing. | The money shown must come from a moment at which the caller was an owner |
| R27 | An entry's `created_at` | The moment the entry is written (`clock_timestamp()` as the column default, migration 0301), not the start of its transaction. A payment that waited for a lock no longer shows an earlier time after a later entry. `seq` and the clock are both read at the insert, without a lock between writers, so two entries written within the same instant by different transactions could still differ by microseconds; responses show whole seconds. Entries written before the migration keep their time. | The list is in `seq` order, so time and sequence should agree on every page |
| R28 | Summary totals past 2^53 - 1 cents | Not changed: such a total fails the read with a 500 instead of being rounded (F26). It needs more than 90,000 orders at the highest price and quantity in one org. | F26: an exact amount or none |

## Waitlist

| Id | Open point | Our call | Why |
|---|---|---|---|
| R16 | `sales_closed` on join | Only when the event has started. The ticket type's own `sales_start` and `sales_end` are not looked at for joining; they still decide whether anyone is promoted (D34). | The spec: "a published event that hasn't started (otherwise 404 or 409 `sales_closed`)" |
| R17 | `remaining` at the moment of joining | Holds that have lapsed on the ticket type are released first, in the join's transaction, with the ticket type locked. If that frees a unit and nobody is waiting, the answer is `not_sold_out`. | D29: `remaining` and the waitlist are right at request time |
| R18 | Leave and position on other events | The three routes need a published event and a ticket type of that event: a draft, a cancelled event, an unknown id and a ticket type of another event are 404. Leaving and reading a position still work after the event has started. | Draft and cancelled events are not visible to the public; the spec gives leave and position no other error |
| R19 | Positions | The number of entries for the ticket type with a `seq` at or below the caller's. Joins for one ticket type run one after the other under the ticket type's row lock, so positions follow arrival order and no two joins share one. | "First come, first served" |

| R29 | A rejected join that released a lapsed hold | Not changed. When a join releases a lapsed hold, promotes someone and is then refused (`not_sold_out`, `already_on_waitlist`), the refusal rolls the release and the promotion back with it. The expiry sweeper does the same release and promotion within its interval (200 ms). | A refused request changes nothing; the promotion is late by one sweep at most |

## Event cancellation

| Id | Open point | Our call | Why |
|---|---|---|---|
| R20 | Which orders get a refund | An order whose tickets voided by the cancellation add up to more than 0 gets one refund, one `refund` entry for that sum and one `order.refunded`. The refund lists every ticket of the order voided then, free ones included. Tickets refunded earlier are not counted again. | D33: "each order that has paid-for tickets" |
| R21 | Free orders and imported tickets | Their tickets become void and the units are given back. No refund row, no ledger entry and no `order.refunded`. A free order becomes `refunded` like any order whose tickets are all void. | D32, D33; nothing was paid |
| R22 | Pending orders | An order whose hold is still running becomes `cancelled`. One whose hold had already lapsed becomes `expired`. Both give their units back without a promotion. | D29: a lapsed order was already expired for every caller before the cancellation |
| R23 | Order of the effects | Ticket types locked (ascending id), then orders; pending orders closed; tickets voided; paid orders set to `refunded`; ledger entries; waitlist cleared; one `order.refunded` per refund, oldest refund first. The events module queues `event.cancelled` after that. | D33; the lock order of the orders module |
| R24 | What else can run during a cancellation | Only a check-in, which the voiding statements wait for; its ticket is then voided and refunded like the others. Orders, payments, expiry, refunds, promotions, ticket type edits, imports and waitlist joins all take a shared lock on the event first, so they run before or after. | H20, V12 |

## Tests

| Id | Point | Our call | Why |
|---|---|---|---|
| R25 | `tests/waitlist/promotion.test.mjs`, R-WP8 | Reported, and corrected in the test by the lead (commit `b444e55`). It cancelled an order for a free ticket type and expected 200, but that order is created `paid`, and "cancelling an order that isn't `pending` returns 409 `invalid_order_state`". `tests/regression/refunds-free-promotion.test.mjs` covers the same behaviour (a free promotion is `paid` with its ticket and no payment entry) by freeing the unit with a refund. | The spec: "If the order total is 0, it is created directly as `paid`" |
| R30 | Regression tests that cannot be made to fail on demand | `refunds-ledger-removed-owner` and `refunds-ledger-time-order` state the two properties of R26 and R27 and run under concurrency, but the windows they guard (a removal between the role check and the read; a payment waiting on a lock across a second boundary) cannot be forced through the API, so they pass on most runs without the fix too. | Said plainly instead of claiming a failing-first test |
