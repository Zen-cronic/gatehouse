# Trace: refunds, ledger, waitlist and event cancellation

Spec: `SPEC.md` ("API: refunds, ledger and waitlist", "Cancelling an event", the runtime contract), and `DECISIONS.md` section A (D1, D2, D6, D7, D8, D24, D26, D27, D31, D32, D33, D34). Tests are black-box over HTTP and use only the shared helpers plus `tests/helpers/refunds.mjs`.

Origin: SPEC (written in the spec), DECISION (pinned by a `DECISIONS.md` id), DERIVED (a usual hidden check), ASSUMED (spec and decisions both silent; nothing is asserted).

Updated 2026-12-05: D31 refined. An order with no tickets (pending, cancelled, expired) returns 409 `invalid_order_state` for any well-formed, non-empty list, so R-RS1 and R-RS5 expect 409 again. Paid, partially refunded and refunded orders are unchanged.

Updated 2026-12-05: added R-RF11 (mixed-price refund), R-WR1 (a cancel racing public orders) and R-WD1 (webhooks on a promoting refund). Ledger summaries are now checked with `assertSummary`, which allows Addendum B's `fees_cents` and `tax_cents`.

Updated 2026-12-05: D31 now follows the spec's order: every 400 before any 409, an exact replay before the ticket checks, and `idempotency_conflict` before the order's state. R-RS1 and R-RS5 now expect 400. R-RI4 and R-RI7 compare whole bodies, R-RI10 is new, and two ASSUMED rows are now settled.

Updated 2026-12-05: D34 changed. A release promotes at any time before the event starts, so R-WP10 now expects a promotion after `sales_end`, and R-WP11 is new: no promotion once the event has started.

Updated 2026-12-05: D31 narrowed. An empty or repeating `ticket_ids` is now a body fault and returns 400 before the order's state, so R-RS1 and R-RS5 no longer send an empty list expecting 409. R-RS2 now covers both states, and R-RS3a, R-RS6 and R-RS7 are new.

Updated 2026-12-05: R-WP8 frees the unit with a refund (a free order is created `paid`, so it cannot be cancelled); R-WP8a added. A run against the app on main passed 160 of 164, with the 4 expiry tests skipped.

Updated 2026-12-05: D31 now checks the order's state before the tickets (R-RE1 replaced by R-RS1 to R-RS5), and D32 covers API refund calls only (R-EC15 added).

Status is `failing` until the routes land: the tests were written before the app and only checked with `node --check`.

## Refunds

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R-RF1 | The owner refunds chosen tickets: `201 {refund, order}`, refund shape, order `partially_refunded` | SPEC, D10 | tests/refunds/full-and-partial.test.mjs: R-RF1 | failing |
| R-RF2 | Refunded tickets become `void`, the rest stay `valid` | SPEC | full-and-partial: R-RF2 | failing |
| R-RF3 | All tickets void makes the order `refunded`; second partial refund | SPEC | full-and-partial: R-RF3 | failing |
| R-RF4 | A full refund in one call equals the order total | SPEC | full-and-partial: R-RF4 | failing |
| R-RF5 | The amount is the ticket's own price, not the current price | D27 | full-and-partial: R-RF5 | failing |
| R-RF6 | Sum of prices across ticket types | SPEC, D27 | full-and-partial: R-RF6 | failing |
| R-RF7 | Refunded stock returns to `remaining` when nobody waits | SPEC | full-and-partial: R-RF7 | failing |
| R-RF8 | Released stock can be bought again | DERIVED | full-and-partial: R-RF8 | failing |
| R-RF9 | One `refund` entry per refund call | SPEC, D32 | full-and-partial: R-RF9 | failing |
| R-RF10 | A 0-amount refund still writes one entry of 0 | D32 | full-and-partial: R-RF10 | failing |
| R-RF11 | One request refunding a ticket of each price in a mixed order: amount is their sum, one entry, order `partially_refunded` | SPEC, D27, D32 | full-and-partial: R-RF11 | passing |
| R-RS1 | A pending or cancelled order (no tickets) with an unknown ticket or another order's ticket is 409 `invalid_order_state` | SPEC, D31 | tests/refunds/order-state.test.mjs: R-RS1 | failing until the D31 change lands |
| R-RS2 | A faulty body (missing, empty, repeated id, not a list, numbers) on a pending or cancelled order is 400 | D31 | order-state: R-RS2 | failing |
| R-RS3 | An empty list on a paid order is 400 | D31 | order-state: R-RS3 | failing |
| R-RS3a | A repeated id on a paid order is 400 | D31 | order-state: R-RS3a | passing |
| R-RS4 | The failed calls change no order, ticket or ledger entry | SPEC | order-state: R-RS4 | failing |
| R-RS6 | A second refund, with a new key, of an order whose tickets are all void is 409 `invalid_order_state`. On an order that has tickets this is the only way to reach it; unpaid orders reach it through R-RS1 and R-RS5. | SPEC, D31 | order-state: R-RS6 | passing |
| R-RS7 | A void ticket of a partially refunded order is 409 `already_refunded` | SPEC, D31 | order-state: R-RS7 (also errors: R-RE4) | passing |
| R-RS5 | An expired order: an empty list is 400; an unknown id or another order's ticket is 409 `invalid_order_state` | SPEC, D31 | tests/refunds/order-state.expiry.test.mjs (gated on `ORDER_HOLD_SECONDS` 1 to 5) | skipped unless gated on |
| R-RE2 | An unknown ticket id on a paid order is a 400 | D31 | errors: R-RE2 | failing |
| R-RE3 | A `refunded` order is 409 `invalid_order_state`, checked before the tickets | SPEC, D31 | errors: R-RE3 | failing |
| R-RE4 | A void ticket is 409 `already_refunded` | SPEC | errors: R-RE4 | failing |
| R-RE5 | A checked-in ticket is 409 `ticket_checked_in` | SPEC | errors: R-RE5 | failing |
| R-RE6 | If any ticket fails, nothing is refunded and nothing is written | SPEC | errors: R-RE6 | failing |
| R-RE7, R-RE8 | The first failing ticket in the list decides the code | D31 | errors: R-RE7, R-RE8 | failing |
| R-RE9 | A ticket from another order is a 400 and refunds nothing | SPEC | errors: R-RE9 | failing |
| R-RE10 | A foreign ticket (400) wins over a void ticket (409) | D1, D31 | errors: R-RE10 | failing |
| R-RE11 | Missing, empty, duplicate, wrong-type `ticket_ids` and unknown fields are 400 | D31, D2 | errors: R-RE11 | failing |
| R-RE12 | Missing, empty or over-255 `Idempotency-Key` is 400 | SPEC ("in the same way as orders"), D26 | errors: R-RE12 | failing |
| R-RE13 | A missing key (400) wins over a void ticket (409) | D1 | errors: R-RE13 | failing |
| R-RA1..RA2 | No or bad token is 401 | SPEC | tests/refunds/auth.test.mjs | failing |
| R-RA3 | Staff get 403 `forbidden` | SPEC | auth: R-RA3 | failing |
| R-RA4, R-RA5 | A non-member, including the buyer, gets 404 | SPEC | auth: R-RA4, R-RA5 | failing |
| R-RA6..RA8 | Cross-tenant access is 404 on either org's path | SPEC | auth: R-RA6, R-RA7, R-RA8 | failing |
| R-RA9, R-RA10 | Unknown order or org is 404 | SPEC | auth: R-RA9, R-RA10 | failing |
| R-RA11..RA15 | D1 order with two problems at once | D1 | auth: R-RA11 to R-RA15 | failing |
| R-RA16 | The owner may refund | SPEC | auth: R-RA16 | failing |
| R-RI1 | Same key and body returns the original 201 and refunds once | SPEC, D26 | tests/refunds/idempotency.test.mjs: R-RI1 | failing |
| R-RI2 | Ticket ids in another order are the same body | D26 | idempotency: R-RI2 | failing |
| R-RI3 | Same key, different body is 409 `idempotency_conflict` | SPEC | idempotency: R-RI3 | failing |
| R-RI4 | A replay returns the whole original 201 body, even after the order is fully refunded | SPEC, D26, D31 | idempotency: R-RI4 | failing |
| R-RI5 | A failed request does not use up its key | SPEC | idempotency: R-RI5 | failing |
| R-RI6 | Keys are scoped per operation | D26 | idempotency: R-RI6 | failing |
| R-RI7 | Identical requests with one key at the same instant: every answer is 201 with the same body; one refund and one entry | SPEC | idempotency: R-RI7 | failing |
| R-RI8 | The same ticket refunded with different keys at once: one 201, the rest `already_refunded` | SPEC | idempotency: R-RI8 | failing |
| R-RI9 | Two disjoint refunds at once both succeed and the order ends `refunded` | DERIVED | idempotency: R-RI9 | failing |
| R-RI10 | A used key with a different valid list is 409 `idempotency_conflict`, even once the order is refunded | D31 | idempotency: R-RI10 | failing |

## Event cancellation

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R-EC1 | The owner cancels: 200, status `cancelled` | SPEC | tests/refunds/event-cancel.test.mjs: R-EC1 | failing |
| R-EC2 | Every ticket becomes void, checked-in ones included | SPEC | event-cancel: R-EC2 | failing |
| R-EC3 | Orders with all tickets void become `refunded` | D33 | event-cancel: R-EC3 | failing |
| R-EC4 | One refund entry per order, only for tickets still paid for | D33 | event-cancel: R-EC4 | failing |
| R-EC5 | The summary balances after the cancel | SPEC | event-cancel: R-EC5 | failing |
| R-EC6 | Earlier entries are unchanged | SPEC (append-only) | event-cancel: R-EC6 | failing |
| R-EC7 | Pending orders become `cancelled` | SPEC | event-cancel: R-EC7 | failing |
| R-EC8 | The waitlist is cleared and nobody is promoted | SPEC, D33 | event-cancel: R-EC8 | failing |
| R-EC9 | New orders are refused with 404 | SPEC | event-cancel: R-EC9 | failing |
| R-EC10 | A second cancel is 409 `event_cancelled` | SPEC | event-cancel: R-EC10 | failing |
| R-EC11 | Refunding an order of the cancelled event is 409 `invalid_order_state` | SPEC | event-cancel: R-EC11 | failing |
| R-EC12 | The public route returns 404 | SPEC | event-cancel: R-EC12 | failing |
| R-EC13 | Cancel permissions: 401, 404 non-member, 404 other tenant, 403 staff | SPEC | event-cancel: R-EC13 | failing |
| R-EC14 | A draft can be cancelled and writes no ledger entry | SPEC | event-cancel: R-EC14 | failing |
| R-EC15 | A free order on a cancelled event: tickets void, nothing added to `refunded_cents` | D32, D33 | event-cancel: R-EC15 | failing |

## Ledger

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R-LE1 | A new org: empty items, `next_cursor` null, zero summary | SPEC | tests/ledger/entries.test.mjs: R-LE1 | failing |
| R-LE2 | A payment writes one `payment` entry for the order total; entry shape | SPEC, D10, D3 | entries: R-LE2 | failing |
| R-LE3 | Pending orders and declined payments write nothing | SPEC | entries: R-LE3 | failing |
| R-LE4 | A free order writes nothing | SPEC, D24 | entries: R-LE4 | failing |
| R-LE5 | A refund writes one positive `refund` entry; oldest first | SPEC, D32 | entries: R-LE5 | failing |
| R-LE6 | Payment entries are unchanged after a refund; gross keeps refunded orders | SPEC | entries: R-LE6 | failing |
| R-LE7 | Summary equals the entry sums and the response totals; integer cents | SPEC | entries: R-LE7 | failing |
| R-LE8 | Each org sees only its own entries | SPEC | entries: R-LE8 | failing |
| R-LE9 | A later price change does not move the ledger | D27 | entries: R-LE9 | failing |
| R-LP1 | `{items, next_cursor, summary}`, oldest first | SPEC | tests/ledger/pagination.test.mjs: R-LP1 | failing |
| R-LP2 | `limit=2` pages through once; the summary covers the whole org on every page | SPEC | pagination: R-LP2 | failing |
| R-LP3 | A limit over 100 is treated as 100 | SPEC, D8 | pagination: R-LP3 | failing |
| R-LP4 | Limit 0, negative, decimal, non-number is 400 | SPEC, D8 | pagination: R-LP4 | failing |
| R-LP5, R-LP6 | A cursor the server did not issue, or a tampered one, is 400 | SPEC, D7 | pagination: R-LP5, R-LP6 | failing |
| R-LP7 | A cursor from another route is 400 | D7 | pagination: R-LP7 | failing |
| R-LP8 | Unknown query parameters are ignored | D2 | pagination: R-LP8 | failing |
| R-LA1..LA13 | Owner 200; no token 401; staff 403; non-member, buyer, other owner, unknown org 404; D1 pairs | SPEC, D1 | tests/ledger/auth.test.mjs | failing |
| R-LC1 | After parallel orders, double payments and overlapping refunds: summary equals the responses, entry counts match, no ticket refunded twice, statuses agree | SPEC | tests/ledger/concurrency-burst.test.mjs: R-LC1 | failing |
| R-LC2 | Refunds racing an event cancel: every paid ticket refunded exactly once, the summary balances | SPEC | tests/ledger/concurrency-cancel.test.mjs: R-LC2 | failing |

## Waitlist

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R-WJ1 | Joining a sold-out type: `201 {position}`, 1 then 2 | SPEC | tests/waitlist/join.test.mjs: R-WJ1 | failing |
| R-WJ2 | Stock held by pending orders counts as sold out | SPEC (`remaining`) | join: R-WJ2 | failing |
| R-WJ3 | Joining twice is 409 `already_on_waitlist` | SPEC | join: R-WJ3 | failing |
| R-WJ4 | Stock left is 409 `not_sold_out` | SPEC | join: R-WJ4 | failing |
| R-WJ5, R-WJ6 | No token is 401, also with an unknown event | SPEC, D1 | join: R-WJ5, R-WJ6 | failing |
| R-WJ7, R-WJ8 | Unknown event or ticket type, or a type of another event, is 404 | SPEC | join: R-WJ7, R-WJ8 | failing |
| R-WJ9, R-WJ10 | Draft and cancelled events are 404 | SPEC | join: R-WJ9, R-WJ10 | failing |
| R-WJ11 | A started event is 409 `sales_closed`, before `not_sold_out` | SPEC, D34 | join: R-WJ11 | failing |
| R-WJ12 | 404 wins over `sales_closed` | D34 | join: R-WJ12 | failing |
| R-WJ14 | Owner and staff may join like anyone | SPEC | join: R-WJ14 | failing |
| R-WL1..WL2 | `GET .../waitlist/me` is `200 {position}`, or 404 when not on the list | SPEC | tests/waitlist/leave-and-position.test.mjs | failing |
| R-WL3 | Leaving is 204 with no body | SPEC, D6 | leave-and-position: R-WL3 | failing |
| R-WL4..WL6 | Leaving moves everyone behind up; new and returning joiners go to the back | SPEC | leave-and-position: R-WL4 to R-WL6 | failing |
| R-WL7, R-WL8 | Leaving without being on the list is 404 | SPEC | leave-and-position: R-WL7, R-WL8 | failing |
| R-WL9, R-WL10 | 401 without a token; 404 for unknown event or ticket type | SPEC | leave-and-position: R-WL9, R-WL10 | failing |
| R-WL11 | A place is per ticket type | DERIVED | leave-and-position: R-WL11 | failing |
| R-WL12 | Parallel joins get distinct positions 1..n that GET agrees with | SPEC | leave-and-position: R-WL12 | failing |
| R-WP1 | A cancel promotes the first in line: pending order, 1 ticket, `expires_at`, removed from the list, next moves up | SPEC | tests/waitlist/promotion.test.mjs: R-WP1 | failing |
| R-WP2 | The promoted order can be paid | DERIVED | promotion: R-WP2 | failing |
| R-WP3 | A refund promotes | SPEC | promotion: R-WP3 | failing |
| R-WP4 | Each released unit promotes one person | SPEC | promotion: R-WP4 | failing |
| R-WP5 | Released stock goes on sale only once the waitlist is empty | SPEC | promotion: R-WP5 | failing |
| R-WP6 | A promoted order is at the current price | D34 | promotion: R-WP6 | failing |
| R-WP7 | A quantity raise serves the waitlist first | D34 | promotion: R-WP7 | failing |
| R-WP8 | A refunded free ticket promotes the first in line to a `paid` order with one ticket, `expires_at` null, no payment entry, one refund entry of 0 | SPEC, D24, D32 | promotion: R-WP8 | passing |
| R-WP8a | Cancelling a paid free order is 409 `invalid_order_state` and promotes nobody | SPEC | promotion: R-WP8a | passing |
| R-WP9 | A cancelled promoted order promotes the next in line | SPEC | promotion: R-WP9 | failing |
| R-WP10 | A release after the ticket type's `sales_end`, before the event starts, still promotes: pending order for one ticket, off the list, next moves up | D34 | promotion: R-WP10 | failing until the D34 change lands |
| R-WP11 | Once the event has started, a release promotes nobody | D34 | promotion: R-WP11 | failing |
| R-WR1 | A cancel racing five public orders on one unit with two waiting: every buyer gets 409 `sold_out`, the first waiting gets exactly one order, the second moves to 1 (10 rounds) | SPEC | tests/waitlist/race.test.mjs: R-WR1 | passing |
| R-WD1 | A refund that promotes fires one `order.refunded` and one `waitlist.promoted`; a replay fires nothing more | SPEC | tests/waitlist/promotion.delivery.test.mjs (gated on `WEBHOOK_TEST_HOST`) | skipped unless gated on |
| R-WX1..WX3 | Expiry of a hold or of a promoted order promotes the next; an empty queue puts the unit back on sale | SPEC | tests/waitlist/promotion.expiry.test.mjs (gated on `ORDER_HOLD_SECONDS` 1 to 5) | skipped unless gated on |

## ASSUMED (nothing asserted)

| Point | Why nothing is asserted |
|---|---|
| Joining a waitlist when the ticket type's own sales window (`sales_start`, `sales_end`) is closed but the event has not started | Spec names only "published event that hasn't started"; D34 does not say whether the ticket type window counts for joining. |
| What happens to the waitlist and the released unit when stock is released after the event has started | D34 says nobody is promoted; whether the unit goes back to `remaining` or the entries stay is not stated. R-WP11 checks only that no order is created. |
| The status of a free order (price 0) after its event is cancelled, and whether it gets a 0-amount refund entry | D32 now covers API refund calls only and D33 gives entries to orders with paid-for tickets, but neither names the free order's status. R-EC15 asserts only that its tickets are void and `refunded_cents` does not move. |
| What `GET .../waitlist/me` returns on a cancelled event | Both "the list was cleared" and "the event is no longer public" give 404, so R-EC8 asserts 404 without telling them apart. |
| Whether promotion happens inside the releasing request or a moment later through the sweeper | Spec says "automatically". The promotion tests poll for up to 3 seconds instead of asserting it is synchronous. |
| Order of the losing codes when a refund races an event cancel (`already_refunded` or `invalid_order_state`) | Depends on which lands first; R-LC2 accepts either. |
