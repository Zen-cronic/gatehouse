# Decisions: fees and tax

Judgment calls made while building fees and tax (Addendum B, part 2): `src/modules/orders/pricing.ts`, the amounts on orders, order lines and tickets, refund amounts and the ledger summary. `SPEC.md` and section C of `DECISIONS.md` (B1, B2, B3, B5, B9) win wherever they speak; these fill what they leave open.

## Amounts

| Id | Open point | Our call | Why |
|---|---|---|---|
| M1 | Where the amounts are kept | On the order line, per ticket: `unit_price_cents` (the ticket type's price, before any discount), `unit_discount_cents`, `unit_fee_cents`, `unit_tax_cents`. Every ticket of a line costs the same, because the price, the fee and the discount are per ticket type and the tax is worked out per ticket from those. Tickets copy the four values when they are issued at payment. The order keeps the five totals. | B1: fixed when the order is created; a pending order has no tickets yet |
| M2 | One place a price is computed | `priceOrder(lines, taxRateBps, discount?)`. Checkout and a waitlist promotion call it once per order. Issuing tickets does not price again: it copies the stored line amounts and refuses to continue if they do not add up to the order's stored totals. | An order, its tickets and its payment entry cannot disagree |
| M3 | `price_cents` on a ticket | Unchanged: the ticket type's price at order time, before any discount. The new `price_paid_cents` is that minus the promo discount. With no code the two are equal. | Existing fields keep their meaning; "price_paid_cents: the ticket type's price_cents, minus any promo discount" |
| M4 | `refunded_cents` on a ticket that is not void | `null`. It is a number, 0 included (B9), from the moment the ticket is void. The field is always present. | "Each void ticket records refunded_cents"; like `checked_in_at`, a field that does not apply yet is null |
| M5 | Order lines in the response | `items` keeps its three fields. The amounts are on the order (five totals) and on each ticket. | New fields are added only where the addendum names them |
| M6 | Where the tax rate and the fee are read | Under the locks checkout already holds: the event row (shared) for the rate, the ticket type rows for the price and the fee. An edit of either waits for orders in flight and applies to orders created after it. | "Never changes orders that already exist" |
| M7 | Editing the fee or the tax rate | Same rules as the neighbouring fields: owner or staff who can see the event; 409 `event_cancelled` on a cancelled event; allowed while orders exist, since they keep their amounts. `null` is not a value: 400. | The addendum adds fields, not rules |
| M8 | The largest amounts | One ticket costs at most 250,000,000 cents (highest price and fee, 25% tax); an order holds at most 10,000 tickets, so a total is at most 2.5e12 cents. Every step of the arithmetic is checked to be a safe integer and throws otherwise. | A wrong amount must be impossible, not unlikely |

## Refunds and the ledger

| Id | Open point | Our call | Why |
|---|---|---|---|
| M9 | What the voiding statement writes | `refunded_cents = price paid + tax` for a refund, `price paid + fee + tax` for an event cancellation, computed in the one `UPDATE` that makes the ticket void, from the ticket's own columns. Its sums per refund (amount, fee part, tax part) are checked against what the caller worked out from the locked rows. | A ticket is paid back once, and for exactly what it records |
| M10 | A cancellation after a partial refund | The cancellation pays back the tickets that are still live. A fee kept by an earlier refund stays kept, and stays in `summary.fees_cents`. | The earlier ticket is already void and a void ticket never changes; the addendum says "for each ticket" of the cancellation |
| M11 | `summary.fees_cents` and `summary.tax_cents` | Each ledger entry keeps the fee part and the tax part of its amount (not shown on the entry). The summary is fees charged by `payment` entries minus fees paid back by `refund` entries, and the same for tax, in the same statement and snapshot as the entries, with the same filter for a lead. | "Charged and not refunded"; a lead's summary covers exactly the entries they may list |
| M12 | Existing rows | A database from before the migration upgrades in place: orders get `subtotal_cents = total_cents`, every fee, tax and discount is 0, and void tickets get `refunded_cents` (their price if a refund paid them back, 0 otherwise). Ledger entries from before carry 0 fees and 0 tax. | `DECISIONS.md`, "Stored data" |
| M13 | Free orders | Free only when `total_cents` is 0 (B5). A free order still writes no ledger entry (D24); it has no fee and no tax by definition. | B5, D24 |
| M14 | Ledger sums past what a number holds exactly | Unchanged from R28: a sum past 2^53 - 1 cents makes the ledger read fail instead of returning a rounded figure. With fees and tax the largest order is 2.5e12 cents, so it would take more than 3,600 orders of 10,000 tickets each at the highest price, fee and rate in one org. | A wrong figure is worse than a refused one; raised again by the review of this landing and kept |

## Review of the landing (`3a28711..1fdac72`, Codex `gpt-6.2-astra`)

| Finding | Ruling |
|---|---|
| The load seed's bulk order insert had no `subtotal_cents` and was refused after migration 0700 | Confirmed (the same insert fails on a live stack). Fixed in `load/seed.mjs`; pinned by `tests/regression/load-seed-order-amounts.test.mjs` |
| A comma inside a one-line `description` in `docs/openapi.yaml` split the `price_cents` schema of a ticket in two keys | Confirmed by parsing the file. Fixed; pinned by `tests/regression/openapi-flow-descriptions.test.mjs` |
| FT-C2 in the test plan accepted only "all old" or "all new" amounts, but price, fee and tax rate are edited by separate requests | Confirmed: the wording was wrong, not the code. The scenario now accepts any combination that was in force |
| A ledger whose sums pass 2^53 - 1 cents answers 500 | Kept as decided (M14, R28) |
| Question: does a cancellation also return the fee an earlier refund kept? | No (M10). The ticket is already void and records what it was paid back; the ledger rule "refunded_cents equals the sum of refunded_cents over every void ticket" would not hold otherwise |

## Review of the second landing (`042186f..2d1aa28`, Codex `gpt-6.2-astra`)

No finding was about the API's code. Thirteen were about the checks added by that landing.

| Finding | Ruling |
|---|---|
| `security/ft-lib.mjs`: a failed setup step copied part of a response into its error, which could hold a session token | Confirmed by reading the helper. Fixed: an error names the step, the status and the error code only; three more prints of response text in the scripts were removed |
| M14: a ledger sum past 2^53 - 1 cents answers 500 | Kept (M14, R28). Raised twice by the reviewer; listed for the lead as an open point |
| The Codex `buyers` check accepts any price combination seen in the whole run | Confirmed. Tightened by a later security round (first in commit `0749a3b`, then carried by the fees and tax branch): an order sent after an acknowledged edit must carry that version or a later one. Re-run: 0 findings. FT-C2 and `security/ft-extra.mjs` check the same under load |
| `security/ft-s4-lead-ledger.mjs` accepted a 200 for a lead removed from their last team | Tightened: 403 `forbidden` is required. The API answers 403 |
| `security/ft-s5-race.mjs` did not tie a ticket's amount to the refund that won, counted any non-201 as a lost race, and failed a run in which no refund lost | Tightened on all three points. 46 refunds won and 2 lost in the re-run, every amount right |
| `security/ft-extra.mjs` could pass with no order created | Tightened: all 30 purchases must answer 201 and all 4 edits 200 |
| `security/ft-s5-refunds.mjs` accepted 409s for equal refund requests with one key | Tightened: all 15 must replay the same 201 and body. The API does |
| `security/ft-s1-buyer-amounts.mjs` accepted a 201 for an order that carries an amount field | Tightened: 400 `validation_error`, no order created, `remaining` unchanged. The API answers 400 |
| `security/ft-s2-who-sets.mjs` accepted 404 where A6 says 403 | Tightened: 403 for a team of the same org the caller does not cover. The API answers 403 |
| `security/ft-lib.mjs`: a repeated cursor looped for ever; a write could be sent twice after a lost response | Fixed: a repeated cursor fails the check; only a refused connection is retried |
| `tests/regression/openapi-flow-descriptions.test.mjs` refused valid mappings (a quoted description with a comma, a description followed by another key) | Confirmed with both examples. The test now splits a one-line mapping at its top-level commas and requires every piece to be `key: value`; it still catches the original fault |

After the tightening every script passes on port 8189: 332 checks, 0 failures.

