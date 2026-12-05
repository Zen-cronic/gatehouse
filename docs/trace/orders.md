# Trace: orders, idempotency, payments, cancel and expiry

Spec: `SPEC.md` ("API: orders and payments", and the roles table), with `DECISIONS.md` section A. Tests live in `tests/orders/`, helpers in `tests/helpers/orders.mjs`.

Origin is `SPEC` (the spec says it), `D<n>` (a binding call in `DECISIONS.md`), `DERIVED` (a usual check implied by the spec) or `ASSUMED` (both are silent: no assertion is made). File names are relative to `tests/orders/`. Status stays `failing` until the routes land.

## Creating an order

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R1 | `POST /api/events/{id}/orders` returns `201 {order, tickets}`, order `pending` | SPEC | create.test.mjs: "creates a pending order that returns {order, tickets} with 201" | failing |
| R1.a | A pending order has `tickets: []` | D24 | create.test.mjs: "D24: a pending order has no tickets yet" | failing |
| R1.b | Order and item shapes | D10 | create.test.mjs: "creates a pending order ..."; read.test.mjs: "the buyer reads an order" | failing |
| R2 | A successful order holds stock for `ORDER_HOLD_SECONDS` and returns `expires_at` | SPEC | create.test.mjs: "a successful order returns expires_at in the future, as UTC with Z" | failing |
| R3 | `remaining` drops by the quantity held | SPEC | create.test.mjs: "remaining goes down by the quantity held" | failing |
| R4 | Total is the sum of lines; each item keeps its unit price | SPEC, D10 | create.test.mjs: "the order total sums lines across ticket types ..." | failing |
| R5 | Lines for one ticket type are added together | SPEC | create.test.mjs: "lines for the same ticket type are added together" | failing |
| R6 | Total over `max_per_order` is 400 `max_per_order_exceeded`, one line or split lines | SPEC | create-rules.test.mjs: "more than max_per_order in one line ...", "split lines that add up ..." | failing |
| R6.a | Exactly `max_per_order` succeeds; default is 10 | SPEC, DERIVED | create.test.mjs: "ordering exactly max_per_order succeeds"; create-rules.test.mjs: "max_per_order defaults to 10" | failing |
| R7 | All-or-nothing: a short line is 409 `sold_out` and nothing is held | SPEC | create-rules.test.mjs: "more than remaining ...", "all-or-nothing: one short line ..." | failing |
| R7.a | Ordering exactly the remaining stock succeeds; one more is `sold_out` | DERIVED | create.test.mjs: "ordering exactly the remaining stock succeeds, one more is sold_out" | failing |
| R8 | A ticket type of another event, or none at all, is 400 `validation_error` | SPEC | create-rules.test.mjs: "a ticket type from another event ...", "a ticket type id that does not exist ..." | failing |
| R9 | Missing items; zero, negative, fractional, string or null quantity: 400 `validation_error` | DERIVED | create-rules.test.mjs: "missing items ...", "a <kind> quantity is 400 validation_error" (5 cases) | failing |
| R9.a | Unknown body field is 400 | D2 | create-rules.test.mjs: "D2: an unknown field in the body ..." | failing |
| R10 | Before `sales_start`, after `sales_end`, or after the event started: 409 `sales_closed`; inside the window succeeds | SPEC, D20 | create-rules.test.mjs: "before sales_start ...", "after sales_end ...", "inside the sales window ...", "after the event has started ..." | failing |
| R11 | Draft (even for its owner), cancelled or unknown event: 404 | SPEC | create-rules.test.mjs: "a draft event is 404 ...", "a cancelled event is 404", "an unknown event is 404" | failing |
| R12 | Free order: created `paid` with tickets, `expires_at: null` | SPEC, D24 | create.test.mjs: "D24: a free order is created paid ..."; "a free order cannot be paid again" | failing |
| R13 | Prices are fixed at order time | D27 | create.test.mjs: "D27: a price change after ordering ..." | failing |
| R14 | Owners and staff may buy | SPEC | create.test.mjs: "the org owner may buy and pay ..."; tenancy.test.mjs: "staff may create an order ..." | failing |
| R15 | Order of errors: 401, 404, 400 before 409; `sales_closed` before `sold_out` | D1, D25 | create-rules.test.mjs: the five "D1:" and "D25:" tests; tenancy.test.mjs: "D1: an unknown event with no Idempotency-Key ..." | failing |

## Idempotency

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R20 | Key required, 1 to 255 printable ASCII, else 400 | SPEC | idempotency.test.mjs: "a missing ...", "an empty ...", "... 256 characters ...", "... 255 printable characters is accepted", "... non-ASCII character ..." | failing |
| R21 | Same key, same body: original response and status, nothing new | SPEC | idempotency.test.mjs: "the same key with the same body ..." | failing |
| R21.a | Line order and splitting do not change the body | SPEC | idempotency.test.mjs: "a replay with lines reordered and split ..." | failing |
| R21.b | Replay wins after the stock is gone; after payment it returns the stored original response (201, the whole body equal, order pending, `tickets: []`) | D25, D26 | idempotency.test.mjs: "D25: a replay returns the original 201 ...", "D26: a replay after payment returns the stored original response ..." | failing |
| R22 | Same key, different body: 409 `idempotency_conflict`; another event counts as different | SPEC, D26 | idempotency.test.mjs: "the same key with a different body ...", "D26: the same key on another event ..." | failing |
| R23 | A failed request does not use up its key (400 and 409 cases) | SPEC, D26 | idempotency.test.mjs: "a failed request does not use up its key", "a sold_out request does not use up its key ..." | failing |
| R24 | Keys are per user | SPEC | idempotency.test.mjs: "two users may use the same key" | failing |
| R25.a | One key, different bodies at the same instant: one 201, one 409 `idempotency_conflict`, only the winner's quantity held (10 rounds) | SPEC | concurrency-idempotency.test.mjs: "one key, different bodies at the same instant ..." | failing |
| R25 | Concurrent requests with one key make exactly one order, and every one of them returns 201 with the same full body | SPEC, D26 | concurrency-idempotency.test.mjs: both tests | failing |

## Payment

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R30 | Card `4242...` pays: 200 `{order, tickets}`, `paid`, `card_last4` | SPEC | pay.test.mjs: "the success card returns 200 ..." | failing |
| R31 | One ticket per unit, `valid`, `holder_email` is the buyer's | SPEC | pay.test.mjs: "payment issues one valid ticket per unit ..." | failing |
| R32 | Ticket codes have at least 128 random bits, not UUIDs | SPEC, D30 | pay.test.mjs: "D30: ticket codes are unique, not UUIDs ..." | failing |
| R33 | The full card number is never returned | SPEC | pay.test.mjs: "the full card number is never returned ..." | failing |
| R34 | Card `4000...0002`: 402 `payment_declined`, order stays pending, hold unchanged, can pay later | SPEC, D28 | pay.test.mjs: "the declined card is 402 ...", "D28: a declined card leaves the hold unchanged ..." | failing |
| R35 | Any other value: 400 `invalid_card` | SPEC | pay.test.mjs: "<kind> is 400 invalid_card" (4 cases) | failing |
| R36 | No `card_number` field: 400 `validation_error`. Any non-string value (number, the success card as a number, null, boolean, list, object): 400 `invalid_card`, order stays pending | D28 | pay.test.mjs: "D28: a body with no card_number field ...", "D28: card_number as <kind> is 400 invalid_card ..." (6 cases) | failing |
| R37 | Paying a non-pending order: 409 `invalid_order_state`, no second set of tickets | SPEC | pay.test.mjs: "paying twice ...", "paying a cancelled order ..."; create.test.mjs: "a free order cannot be paid again" | failing |
| R38 | Paying twice in parallel charges once and issues tickets once | SPEC | concurrency-pay.test.mjs: "10 parallel pay requests ..." (both); "pay and cancel racing ..." | failing |
| R39 | 400 before 409, 402 last | D1 | pay.test.mjs: "D1: an invalid card on a paid order ...", "D1: the declined card on a paid order ..." | failing |

## Cancel

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R40 | Buyer cancels a pending order: 200 `{order}`, `cancelled` | SPEC | cancel.test.mjs: "the buyer cancels a pending order ..." | failing |
| R41 | Stock is released at once and can be bought | SPEC | cancel.test.mjs: "cancelling a pending order releases its stock ...", "released stock can be bought ..." | failing |
| R42 | Cancelling a paid, free or cancelled order: 409 `invalid_order_state` | SPEC | cancel.test.mjs: "cancelling a paid order ...", "cancelling twice ...", "cancelling a free order ..." | failing |

## Expiry (run only with `ORDER_HOLD_SECONDS` 1 to 5)

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R50 | Pay or cancel after `expires_at`: 409 `invalid_order_state`, even with the declined card | SPEC, D29 | hold.expiry.test.mjs: the three "D29: ... after expires_at ..." tests | skipped (gated) |
| R51 | An unpaid order past `expires_at` becomes `expired` | SPEC | hold.expiry.test.mjs: "an unpaid order past expires_at becomes expired" | skipped (gated) |
| R52 | `remaining` recovers at once and the stock can be ordered | SPEC, D29 | hold.expiry.test.mjs: "D29: remaining recovers ...", "D29: expired stock can be ordered ..." | skipped (gated) |
| R52.a | Pay and cancel sent within 100 ms after the server's `expires_at`: both 409 `invalid_order_state`, no payment entry, stock back (no reliance on a sweep) | SPEC, D29 | hold.expiry.test.mjs: "D29: pay and cancel within 100 ms after expires_at ..." | skipped (gated) |
| R53 | A paid order does not expire | DERIVED | hold.expiry.test.mjs: "a paid order does not expire ..." | skipped (gated) |

## Reading

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R60 | Buyer reads an order: 200 `{order, tickets}` | SPEC | read.test.mjs: "the buyer reads an order ..." | failing |
| R61 | Owner and staff of the event's org read it, codes included | SPEC, D30 | read.test.mjs: "D30: owner and staff ..." | failing |
| R62 | `/api/me/orders`: only the caller's orders, oldest first, paginated | SPEC | read.test.mjs: "GET /api/me/orders lists only ...", "... pages with limit and cursor" | failing |
| R63 | `/api/me/tickets`: tickets held by the caller; none while pending | SPEC, D24 | read.test.mjs: the two "GET /api/me/tickets" tests | failing |
| R63.a | A CSV-imported attendee with a registered user's email is in that user's `/api/me/tickets` and no one else's | SPEC | read.test.mjs: "a CSV-imported attendee with a registered email ..." | failing |
| R64 | `/api/orgs/{id}/orders`: every buyer's orders for the org, oldest first, no other org's | SPEC | read.test.mjs: "owner and staff list the org orders ...", "the org order list leaves out ..." | failing |
| R65 | Pagination: `limit` paging, over 100 is 100, bad limit or foreign cursor is 400 | SPEC, D7, D8 | read.test.mjs: the "D7:" and "D8:" tests | failing |

## Tenancy and precedence

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R70 | No or invalid token: 401 on every order route | SPEC | tenancy.test.mjs: "every order route without a token ...", "... with an invalid token ..." | failing |
| R71 | A stranger or another org's owner: 404 on read, pay and cancel | SPEC | tenancy.test.mjs: "<role>: reading, paying or cancelling ..." (2 roles); "the owner of another org cannot read ..." | failing |
| R72 | Owner or staff of the event's org: read 200, pay and cancel 403 | SPEC | tenancy.test.mjs: "<role> of the event org reads ..." (2 roles) | failing |
| R73 | Org order list: owner and staff 200; stranger, buyer, other owner, unknown org 404 | SPEC | tenancy.test.mjs: "the org order list: ...", "... for an unknown org is 404", "another org's owner never sees ..." | failing |
| R74 | `/api/me/orders` never shows others' orders | SPEC | tenancy.test.mjs: "/api/me/orders never shows ..." | failing |
| R75 | When two problems apply, 401 then 404 then 403 then 400 then 409 | SPEC, D1 | tenancy.test.mjs: the "D1:" tests | failing |

## Concurrency

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| R80 | 10 tickets, 15 buyers at once: exactly 10 succeed, `remaining` 0 | SPEC | concurrency-oversell.test.mjs: all three tests | failing |
| R81 | Opposite line order across two types: no 500s, no oversell | SPEC | concurrency-deadlock.test.mjs: both tests | failing |

## ASSUMED (no assertion made)

| Req | Open point | What the tests do |
|---|---|---|
| A1 | Whether `items: []` is a 400 or creates nothing | Not tested |
| A2 | Whether `order.items` in the response merges split lines for one ticket type | Only the total and `remaining` are checked |
| A3 | Whether a malformed (non-UUID) order or event id in the path is 404 or 400 | Tests use random UUIDs only |
| A4 | A ticket's `holder_name` default | Only `holder_email` is checked |
| A5 | Whether a cursor issued to one user works for another user on the same route | Not tested |
| A6 | Ticket code alphabet: 128 bits is measured from the code's characters (hex 4 bits, base32 5, otherwise 6 per character) | A heuristic lower bound, not a proof of randomness |
