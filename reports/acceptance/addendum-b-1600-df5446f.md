# Acceptance: Addendum B from the spec alone, 16:00

An acceptance judge (Claude Opus 5.5, agent `acceptance-judge`) read only the Addendum B section of `SPEC.md`, plus the base spec and Addendum A sentences it refers to. It sent requests only to the running API. It read no code, tests or docs while testing.

- **Stack:** the integration stack on `http://localhost:8080`, rebuilt from `main` after each landing. Reserved seats reached the stack at 15:48 (`b441b33`). `main` was at `df5446f` when the last full rerun finished at 16:00.
- **Runs:** fees, promo codes and transfers ran three times: twice before seats landed and once after the restart. Seats ran twice. Expiry ran once, because it waits for the 600 s hold.
- **Scripts:** `acceptance/addendum-b/`. Each sets up its own org, users and events with made-up names and `example.com` addresses.

## Result

228 checks: 226 pass and 2 fail. Both failures were mistakes in the acceptance judge's own scripts (TEST). There were no REAL failures and no OPEN READING. Every amount was worked by hand before it was compared.

The counts given in the acceptance judge's chat reports, and copied into `TIMELINE.md` (237 at 15:55, then 275), were added up by hand and are wrong. The counts in this report come from the run outputs.

| Part | Script | Checks | Pass | What it covers |
|---|---|---|---|---|
| 1. Promo codes | `promo.py`, `extra2.py`, promo parts of `extra.py` | 59 | 59 | Field rules, upper-case codes, `promo_code_taken`, PATCH limits, `max_redemptions_below_used`. The four `invalid_promo_code` cases share one message; `promo_code_exhausted` and `promo_code_already_used`. One redemption per order; released on cancel, not on refund. Percent and amount discounts with fee and tax. Idempotency conflicts and replays. 8 simultaneous buyers against `max_redemptions` 2, and 8 simultaneous orders by one user. Waitlist promotions use no code. Team staff get 404 on events they don't cover. |
| 2. Fees and tax | `fees.py` | 35 | 35 | Defaults and limits. Per-ticket `price_paid_cents`, `fee_cents` and `tax_cents`, with rounding (0.65 to 1, and 6.5 to 7). Order sums. A price-0 ticket with a fee is not free. Later price, fee or tax changes don't alter existing orders. Public responses show the fee and the tax rate. A refund pays price + tax; an event cancel also pays the fee. `refunded_cents` on void tickets. Ledger gross, refunded, net, `fees_cents` and `tax_cents`. CSV-imported tickets cost 0. |
| 3. Reserved seats | `seats.py`, `seats2.py`, `seats3.py`, `seatrace.py` | 81 | 80 | Create and PATCH rules, 1 to 5,000 seats and label rules. The seat map: order, statuses, paging. Order validation, `seat_unavailable` with nothing held, `max_per_order` counted in seats, idempotency with seats in another order. `seat` on tickets, check-in, the attendee list and the CSV export (column after `ticket_type`). Seats with promo, fee and tax; transfers; refunds; event cancel; CSV import rows refused; a freed seat going to the waitlist. Races: 8 clients asking for overlapping seats, the same seats, cancel against rebuy, and transfer with refund and rebuy. |
| 4. Ticket transfers | `transfer.py`, `extra3.py`, transfer parts of `extra.py` and `extra2.py` | 37 | 36 | The current holder only (404 for anyone else, including the buyer after a pass-on and the org owner). `to_email` rules. `ticket_void`, `ticket_checked_in` and `transfer_closed` (draft, started). `transfer_limit_reached` on the fourth. New code; the old code gives 404 at check-in. `/me/tickets` for both holders. Who sees the code in order views. Attendee list and CSV show the current holder. A refund after a transfer (2291 = 1999 + 292). The `ticket.transferred` webhook is accepted and attempted. Races against transfers, check-ins and refunds. |
| Combined: expiry | `expiry.py` | 8 | 8 | An expired order releases its promo redemption and both seats. The waitlist takes one seat at full price: 2000 + 300 + 299 = 2599. The same user can use the code again. |
| Team lead amounts | lead parts of `extra.py` | 8 | 8 | The lead refunds an event they lead (1090). Their ledger summary covers only those events, with `fees_cents` and `tax_cents`. The owner's summary covers the whole org. The lead can't refund another event. |

## TEST: misreadings or bad setup in the acceptance judge's scripts

1. **Webhook address.** `extra.py` registered `https://example.com/hook` for `ticket.transferred` and got 400. That name does not resolve to a public address inside the container, so refusing it is correct. With a public IP literal the registration answers 201, and an unknown event type answers 400.
2. **Refund in the seat race.** `seats3.py` expected 1356 for a seated ticket refunded during a transfer. The spec gives price + tax without the fee: 1000 + (1000 + 200) × 13% = 1156. The API answered 1156.

One more misreading was fixed before any count was taken. The transfer response leaves out the new code, which the spec requires: only the new holder and the org's owners and staff may see it.

## OPEN READING

None. One behaviour fits the spec as written and is noted here: seat labels that differ only in case (`a1` and `A1`) are refused at create. That is consistent with "unique within the ticket type" and "orders match them, ignoring case".

## Not tested

- The `ticket.transferred` webhook body (`data` without `code`, with `from_email` and `to_email`). No receiver on an allowed host was available, so only the delivery attempt was checked.
- Expiry with a promo code was run once. The hold is 600 s.

## Scripts

All in `acceptance/addendum-b/`. Set `BASE_URL` to point at another stack (default `http://localhost:8080`). `lib.py` holds the helpers. `waitseats.py` only waits for seats to be deployed.
