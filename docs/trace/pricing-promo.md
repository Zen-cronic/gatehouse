# Trace: promo codes, fees and tax (Addendum B, parts 1 and 2)

Spec: `SPEC.md` "Addendum B", sections "1. Promo codes" and "2. Fees and tax", plus the routes of the original spec and Addendum A they change. Readings from `DECISIONS.md` section C, rows B1 to B5, B7, B9 to B11, and section A where they still apply (D1, D2, D7, D22, D24, D27, D32, D33). Reserved seats and transfers are covered by other files.

Tests are black-box over HTTP, built on `tests/helpers/pricing.mjs`. Every expected amount is worked out by hand in the test file's comments. Status is `failing` until the code lands: on 2026-12-05 every file was run against the stack on main, which does not have the fields or routes yet, and each failure is the missing field (`tax_rate_bps is not a known field`), the missing route (`promo-codes` 404) or the missing amounts.

Origin: SPEC (a sentence of the addendum), DECISION (a `DECISIONS.md` id), DERIVED (a usual hidden check), ASSUMED (see the list at the end; nothing beyond what is written there is asserted).

## Fees and tax: fields

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| F1 | `fee_cents`: "Integer from 0 to 100,000,000. Defaults to 0. Settable on create and PATCH." | SPEC | tests/pricing/fields.test.mjs: "fee_cents on ticket types" (default, 0, 1, 375, 100,000,000; -1, 100,000,001, string, decimal, null, boolean, list, object on create and on PATCH; PATCH keeps the value when not sent; a rejected PATCH changes nothing) |
| F2 | `tax_rate_bps`: "Integer from 0 to 2,500. Defaults to 0. Settable on create and PATCH." | SPEC | fields.test.mjs: "tax_rate_bps on events" (same cases, 2,500 and 2,501) |
| F3 | "Public ticket type responses include `fee_cents`, and public event responses include `tax_rate_bps`" | SPEC | fields.test.mjs: "buyers see the full price before ordering" (public detail, public list, member view) |

## Fees and tax: amounts

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| A1 | "Each ticket is priced when its order is created"; amounts on the order from creation | SPEC, B1 | tests/pricing/amounts.test.mjs: every B2 case asserts the order at creation and after payment |
| A2 | `tax_cents` = `(price_paid + fee) x rate / 10,000`, nearest cent, halves up | SPEC, B2 | amounts.test.mjs: "exactly half a cent rounds up", "just below half", "just above half", "half a cent on a small amount", "below half on a small amount" |
| A3 | Rate 0 and rate 2,500 | DERIVED | amounts.test.mjs: "rate 0 means no tax", "rate 2,500 (25%)" |
| A4 | Tax is per ticket, then summed | B2 | amounts.test.mjs: "per ticket, not per order", "several ticket types in one order" (per-order rounding would give 1,033.5 for type A, not 1,035) |
| A5 | `price_paid_cents`, `fee_cents`, `tax_cents` on each ticket | SPEC | amounts.test.mjs (all cases), amounts-rules.test.mjs |
| A6 | Orders return `subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `total_cents`; `total = subtotal - discount + fees + tax`; each the sum over the tickets | SPEC | amounts.test.mjs: "B1: each amount is the sum over the tickets"; `assertOrderMoney` also checks the table adds up |
| A7 | Several quantities and ticket types in one order; split lines | DERIVED | amounts.test.mjs: "several ticket types in one order", "split lines for the same ticket type price the same" |
| A8 | Fee with price 0 | SPEC | amounts.test.mjs: "fee with price 0"; amounts-rules.test.mjs: "price 0 with a fee is pending and needs payment" |
| A9 | With no fee, tax or code every amount is the original one | SPEC (part 2 intro, DECISIONS "Stored data") | amounts-rules.test.mjs: "the new amounts are 0 and the total is the original spec total" (also `unit_price_cents` and the ticket's `price_cents`, D27) |
| A10 | "An order is free only when its `total_cents` is 0. A ticket with price 0 but a fee is not free." | SPEC, B5, D24 | amounts-rules.test.mjs: "B5" describe (price 0 fee 0 with 13% tax is paid at once; price 0 with fee is pending; a free order writes no ledger entry) |
| A11 | "Changing a ticket type's price or fee, or an event's tax rate, never changes orders that already exist." | SPEC, B1 | amounts-rules.test.mjs: "a pending order keeps its amounts and pays the old total", "a paid order and its tickets keep their amounts; a new order uses the new values" |
| A12 | A waitlist promotion is priced at the current values | B3 | amounts-rules.test.mjs: "B3: a waitlist promotion is priced at the current price, fee and tax rate" |
| A13 | "Tickets issued by CSV import cost nothing: price, fee and tax are all 0." | SPEC | amounts-rules.test.mjs: "CSV-imported tickets cost 0 in price, fee and tax" |

## Refunds and ledger

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| R1 | "A refund returns each ticket's `price_paid_cents + tax_cents`. Fees are not refunded." | SPEC | tests/pricing/refunds-ledger.test.mjs: "a refund returns price_paid + tax per ticket and keeps the fee" |
| R2 | "Each void ticket records `refunded_cents`"; "A refund's `amount_cents` is the sum of its tickets' `refunded_cents`." | SPEC | refunds-ledger.test.mjs: "a refund's amount_cents is the sum of its tickets' refunded_cents" |
| R3 | "Cancelling an event refunds everything paid, fees included" | SPEC, D33 | refunds-ledger.test.mjs: "refunds price_paid + fee + tax per ticket, and void tickets show it", "after a partial refund, cancellation returns price + fee + tax for the tickets still valid" |
| R4 | A ticket that cost nothing refunds 0 and records 0; the entry is still written | B9, D32 | refunds-ledger.test.mjs: "B9" |
| L1 | "A payment entry is the order's `total_cents`." | SPEC | amounts.test.mjs: "GET /api/orders/{id} and the payment ledger entry show the same total"; amounts-rules.test.mjs: "price 0 with a fee", "a pending order keeps its amounts" |
| L2 | "`summary` gains `fees_cents` and `tax_cents`: the fees and tax that have been charged and not refunded." | SPEC | refunds-ledger.test.mjs: "ledger after a refund" (fees stay, refunded ticket's tax leaves), cancellation (both go to 0); amounts.test.mjs ledger check |
| L3 | "`gross_cents` equals the total of every order that was ever paid, and `refunded_cents` equals the sum of `refunded_cents` over every void ticket. `net_cents = gross_cents - refunded_cents`" | SPEC | refunds-ledger.test.mjs: every summary assertion; "after a partial refund" checks `refunded_cents` against the tickets |
| L4 | Pending orders cancelled by an event cancellation charge nothing | SPEC (original), D33 | refunds-ledger.test.mjs: "pending orders are cancelled and charge nothing" |
| L5 | A team lead's ledger (Addendum A) has the same fields, for their events only | SPEC, A9 | tests/pricing/ledger-teams.test.mjs |

## Promo codes: routes

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| P1 | `POST .../promo-codes` returns `201 {promo_code}`; "Responses also include `id`, `redemptions` ... and `created_at`" | SPEC | tests/promo/create.test.mjs: "201 {promo_code} with every field, defaults and a redemption count of 0", "every optional field is stored and returned" |
| P2 | `code`: "4 to 32 characters: letters, digits and hyphens" | SPEC | create.test.mjs: 4, 32, digits only accepted; 3, 33, underscore, inner space, dot, number, empty, missing rejected |
| P3 | "Matched without regard to case, and returned in upper case." Spaces are not trimmed | SPEC, B10 | create.test.mjs: "B10: the code is returned in upper case", "B10: code with surrounding spaces"; tests/promo/apply.test.mjs: "B10: a code is matched without regard to case" |
| P4 | "Unique within the event, otherwise 409 `promo_code_taken`." | SPEC | create.test.mjs: "the same code in another case on the same event is 409 promo_code_taken", "the same code is allowed on another event" |
| P5 | `discount_type` required, `percent` or `amount`; `discount_value` 1 to 100 for percent, at least 1 for amount | SPEC | create.test.mjs: accepted bounds and the 400 cases |
| P6 | `max_redemptions` optional integer of at least 1, null unlimited | SPEC | create.test.mjs: default null, 0, -1, decimal, string |
| P7 | `ticket_type_ids`: this event's only; another event's returns 400; omitted or empty means all | SPEC | create.test.mjs: "another event's ticket type", "an empty ticket_type_ids is accepted"; apply.test.mjs: "omitted ticket_type_ids discounts every ticket type" |
| P8 | `starts_at`, `ends_at`: "`ends_at` must be after `starts_at`" | SPEC | create.test.mjs: equal and before are 400, bad timestamps 400 |
| P9 | `active` defaults to `true` | SPEC | create.test.mjs: default and `active: 'yes'` |
| P10 | Unknown body fields | D2 | create.test.mjs: "D2: an unknown field"; tests/promo/list-patch.test.mjs: `redemptions` on PATCH |
| P11 | `GET .../promo-codes`: paginated list | SPEC | list-patch.test.mjs: "list" describe (limit, cursor, oldest first, only this event, empty list, limit 0 and a made-up cursor 400) |
| P12 | PATCH: "Only `max_redemptions`, `ends_at` and `active` can change. Any other field returns 400." | SPEC | list-patch.test.mjs: "changes max_redemptions, ends_at and active, and nothing else", the seven "400 when the body has ..." cases, value checks |
| P13 | PATCH validates the merged window | D22 | list-patch.test.mjs: "D22: ends_at before the stored starts_at is 400" |
| P14 | "Lowering `max_redemptions` below the current `redemptions` returns 409 `max_redemptions_below_used`." | SPEC | list-patch.test.mjs: "lowering max_redemptions below the current redemptions ..." (equal is allowed) |
| P15 | "Promo codes can't be deleted." | SPEC, D5 | list-patch.test.mjs: "promo codes cannot be deleted: DELETE is 404" |
| P16 | Who: owner and staff; non-member and other org 404 | SPEC, D1 | tests/promo/access.test.mjs: "org roles" |
| P17 | "staff in teams can only use them for events they cover" | SPEC, B7 | access.test.mjs: "B7: team rules" (member of Music, member of Sports, lead of Music, staff in no team, on the Music, Sports and no-team events) |

## Promo codes: using one

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| U1 | Percent discount `floor(price x value / 100)` | SPEC | apply.test.mjs: "percent 25 ...", "percent rounds the discount down", "percent 33 of 101" |
| U2 | Amount discount `min(value, price)` | SPEC | apply.test.mjs: "amount 500 off", "amount larger than the price stops at the price" |
| U3 | "It only applies to tickets of eligible ticket types." | SPEC | apply.test.mjs: "only eligible ticket types are discounted" |
| U4 | "Promo codes never discount fees."; tax on the discounted price | SPEC | apply.test.mjs: "amount larger than the price ...", "percent 100 leaves the fee and its tax", "percent 25 ... tax is on the discounted price" |
| U5 | The four `invalid_promo_code` cases, same message | SPEC | tests/promo/errors.test.mjs: "all four cases, with one message, and nothing held or counted"; inactive by PATCH, `ends_at` moved to the past |
| U6 | "A code that has reached `max_redemptions` returns 409 `promo_code_exhausted`." | SPEC | errors.test.mjs: "409 promo_code_exhausted" describe |
| U7 | `promo_code_already_used` while the first order is pending or was paid | SPEC | errors.test.mjs: "B4: a second order while the first is pending"; tests/promo/redemptions.test.mjs: "a paid order keeps blocking the same user", "refunds never release a redemption" |
| U8 | Check order: 400 before 409; sales window, then already used, then exhausted, then stock | B4, D1 | errors.test.mjs: "B4: invalid_promo_code comes before sold_out", "B4: promo_code_exhausted comes before sold_out", "B4: ... already used comes before exhausted", "order sales_closed comes before already used" |
| U9 | "Each order with a code counts as one redemption, however many tickets it has. The redemption counts from the moment the order is created." | SPEC | redemptions.test.mjs: "one redemption per order from creation, whatever its size" |
| U10 | Expired or cancelled before payment releases: count down, usable again | SPEC | redemptions.test.mjs: "cancelling a pending order releases ...", "a cancelled order frees an exhausted code ..."; tests/promo/redemptions.expiry.test.mjs (three tests, gated on `ORDER_HOLD_SECONDS` 1 to 5) |
| U11 | "Refunds never release a redemption." | SPEC | redemptions.test.mjs: "refunds never release a redemption" |
| U12 | A failed order counts nothing | DERIVED | redemptions.test.mjs: "a failed order (sold out) counts nothing"; errors.test.mjs counts after each 400 |
| U13 | Idempotency: replay with the same code, no extra redemption; different code, or a code where there was none, 409 `idempotency_conflict` | SPEC | redemptions.test.mjs: "idempotency" describe |
| U14 | The reverse (no code where there was one) is also a different body | DERIVED (original idempotency rule) | redemptions.test.mjs: "the same key without the code that was sent ..." |
| U15 | A free order made free by a code is paid at once and counts | B5 | apply.test.mjs: "B5: a 100 percent code on a ticket with no fee makes a paid free order that counts" |
| U16 | "Waitlist promotions never use promo codes." | SPEC, B3, B11 | redemptions.test.mjs: "B3, B11: a waitlist promotion never uses a code" |
| U17 | No code, no discount | DERIVED | apply.test.mjs: "an order without a code is not discounted while a code exists" |
| U18 | Races: max never exceeded, one redemption per user, under concurrency | SPEC | tests/promo/races.test.mjs: 30 users and max 5 (exactly 5, the rest `promo_code_exhausted`), one user with 10 keys (exactly 1, the rest `promo_code_already_used`), lowering `max_redemptions` during 20 orders (redemptions equal accepted orders and never above the final max); 10 rounds each |

## Not tested, and why

- A code on a seated ticket type (B11): seats belong to the reserved seats writer.
- Whether `ticket_type_ids` comes back as `[]` or as every id when it was omitted: the addendum names its meaning, not its shape.
- `ends_at` passing on its own while the test waits: needs a sleep; covered instead by creating a window already over and by moving `ends_at` into the past.
- A code for a draft or cancelled event, and creating codes on a cancelled event: the addendum says nothing about event state on these routes.
- The shape of `promo_code` on the order object (whether the order echoes the code): the addendum does not say.
- Rounding of the discount for `amount` (it is exact) and for a price of 0 (always 0): nothing to round.
- Webhook payloads with the new amounts: they carry "the objects the API returns", already covered by the webhook files.

## ASSUMED

- ASSUMED: a code with a window already over, and one whose `ends_at` is moved into the past by PATCH, can be created or saved (nothing says `ends_at` must be in the future). The tests that make an expired window rely on this.
- ASSUMED: after a partial refund, an event cancellation does not pay back the fee that the earlier refund kept (the original rule refunds only tickets that are not already void). Not asserted: that test checks only the tickets still valid and the restated ledger rule.
- ASSUMED: a `promo_code` of the wrong JSON type in the order body is a 400 of some code. Not asserted.
- ASSUMED: an id in `ticket_type_ids` that exists nowhere is a 400 like another event's. Not asserted; only another event's ticket type is tested.
- ASSUMED: PATCH accepts `max_redemptions: null` to make a code unlimited again ("Null means unlimited" on the field). Asserted in list-patch.test.mjs: "each field alone".
- ASSUMED: timestamps on promo codes come back in the D3 form, so a value sent as `YYYY-MM-DDTHH:mm:ssZ` is returned as sent. Asserted in create.test.mjs and list-patch.test.mjs.
- ASSUMED: the existing test that pins the ledger `summary` as exactly `{gross_cents, refunded_cents, net_cents}` (tests/door/csv-import.test.mjs) will need the two new keys; that file belongs to another writer and is not changed here.
