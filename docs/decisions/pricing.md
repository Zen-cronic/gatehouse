# Decisions: fees and tax

Judgment calls made while building fees and tax (Addendum B, part 2): `src/modules/orders/pricing.ts`, the amounts on orders, order lines and tickets, refund amounts and the ledger summary. `SPEC.md` and section C of `DECISIONS.md` (B1, B2, B3, B5, B9) win wherever they speak; these fill what they leave open.

## Amounts

| Id | Open point | Our call | Why |
|---|---|---|---|
| P1 | Where the amounts are kept | On the order line, per ticket: `unit_price_cents` (the ticket type's price, before any discount), `unit_discount_cents`, `unit_fee_cents`, `unit_tax_cents`. Every ticket of a line costs the same, because the price, the fee and the discount are per ticket type and the tax is worked out per ticket from those. Tickets copy the four values when they are issued at payment. The order keeps the five totals. | B1: fixed when the order is created; a pending order has no tickets yet |
| P2 | One place a price is computed | `priceOrder(lines, taxRateBps, discount?)`. Checkout and a waitlist promotion call it once per order. Issuing tickets does not price again: it copies the stored line amounts and refuses to continue if they do not add up to the order's stored totals. | An order, its tickets and its payment entry cannot disagree |
| P3 | `price_cents` on a ticket | Unchanged: the ticket type's price at order time, before any discount. The new `price_paid_cents` is that minus the promo discount. With no code the two are equal. | Existing fields keep their meaning; "price_paid_cents: the ticket type's price_cents, minus any promo discount" |
| P4 | `refunded_cents` on a ticket that is not void | `null`. It is a number, 0 included (B9), from the moment the ticket is void. The field is always present. | "Each void ticket records refunded_cents"; like `checked_in_at`, a field that does not apply yet is null |
| P5 | Order lines in the response | `items` keeps its three fields. The amounts are on the order (five totals) and on each ticket. | New fields are added only where the addendum names them |
| P6 | Where the tax rate and the fee are read | Under the locks checkout already holds: the event row (shared) for the rate, the ticket type rows for the price and the fee. An edit of either waits for orders in flight and applies to orders created after it. | "Never changes orders that already exist" |
| P7 | Editing the fee or the tax rate | Same rules as the neighbouring fields: owner or staff who can see the event; 409 `event_cancelled` on a cancelled event; allowed while orders exist, since they keep their amounts. `null` is not a value: 400. | The addendum adds fields, not rules |
| P8 | The largest amounts | One ticket costs at most 250,000,000 cents (highest price and fee, 25% tax); an order holds at most 10,000 tickets, so a total is at most 2.5e12 cents. Every step of the arithmetic is checked to be a safe integer and throws otherwise. | A wrong amount must be impossible, not unlikely |

## Refunds and the ledger

| Id | Open point | Our call | Why |
|---|---|---|---|
| P9 | What the voiding statement writes | `refunded_cents = price paid + tax` for a refund, `price paid + fee + tax` for an event cancellation, computed in the one `UPDATE` that makes the ticket void, from the ticket's own columns. Its sums per refund (amount, fee part, tax part) are checked against what the caller worked out from the locked rows. | A ticket is paid back once, and for exactly what it records |
| P10 | A cancellation after a partial refund | The cancellation pays back the tickets that are still live. A fee kept by an earlier refund stays kept, and stays in `summary.fees_cents`. | The earlier ticket is already void and a void ticket never changes; the addendum says "for each ticket" of the cancellation |
| P11 | `summary.fees_cents` and `summary.tax_cents` | Each ledger entry keeps the fee part and the tax part of its amount (not shown on the entry). The summary is fees charged by `payment` entries minus fees paid back by `refund` entries, and the same for tax, in the same statement and snapshot as the entries, with the same filter for a lead. | "Charged and not refunded"; a lead's summary covers exactly the entries they may list |
| P12 | Existing rows | A database from before the migration upgrades in place: orders get `subtotal_cents = total_cents`, every fee, tax and discount is 0, and void tickets get `refunded_cents` (their price if a refund paid them back, 0 otherwise). Ledger entries from before carry 0 fees and 0 tax. | `DECISIONS.md`, "Stored data" |
| P13 | Free orders | Free only when `total_cents` is 0 (B5). A free order still writes no ledger entry (D24); it has no fee and no tax by definition. | B5, D24 |
