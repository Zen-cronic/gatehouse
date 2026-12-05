# Contract and concurrency run: fees and tax (Codex)

- When: 2026-12-05 14:20 EST, on commit `1fdac72` (fees and tax as landed), stack on port 8189 with default settings.
- Who wrote the checks: Codex CLI, `gpt-6.2-astra` at `xhigh` effort, in a scratch folder that held only a copy of `SPEC.md` and a brief. It did not see the code or the tests in `tests/`.
- Who ran them: the fees and tax owner (Claude Fable 5.2). Codex's sandbox refused its connection to the local stack (`EPERM`), so Codex wrote the scripts and its report without running them, and the scripts were then run unchanged from outside the sandbox. The scripts are in `reports/contract/codex-fees-tax/` as they were run (base URL fixed to port 8189; `node fees-test.mjs <scenario>`).

## Result

No difference from the spec in any scenario. 11 scenarios, 793 requests, 1,568 checks, 0 findings.

| Scenario | What it covers | Requests | Checks | Findings |
|---|---|---|---|---|
| `health` | The stack answers | 1 | 1 | 0 |
| `contract` | `fee_cents` and `tax_rate_bps`: defaults, both ends of each range, public list and detail, 16 invalid create and PATCH requests, values kept after a refused edit | 50 | 50 | 0 |
| `amounts` | 35 combinations of price, fee, rate and quantity, and two carts split differently, up to 1,000 tickets at the highest price, fee and rate | 230 | 438 | 0 |
| `snapshots` | Pending and paid orders before and after each edit of the price, the fee and the rate, and payment of the older orders | 56 | 120 | 0 |
| `waitlist` | Three promotions at edited prices, fees and rates, one fee-only and one free | 52 | 82 | 0 |
| `refunds` | A partial refund of several tickets, then a cancellation, with a checked-in ticket and a second paid order | 38 | 107 | 0 |
| `differentTickets` | Eight refunds at once of different tickets of one order, then the ledger | 23 | 67 | 0 |
| `cancelRace` | Four refund and cancellation pairs at once, the ledger after each | 63 | 174 | 0 |
| `idempotency` | Ten equal order requests at once and six equal refund requests at once, the ledger after each | 36 | 82 | 0 |
| `buyers` | 44 purchases by 11 buyers during 36 edits of price, fee and rate; every order's tickets add up to it and the org ledger balances | 234 | 430 | 0 |
| `csv` | Two imported tickets on a ticket type with a price, a fee and a tax rate cost 0 | 10 | 17 | 0 |

## What Codex found ambiguous in the spec (not counted as differences)

- A refund that loses the race with an event cancellation: the spec gives 409 for both `invalid_order_state` and `already_refunded` and no order between them. The API answered `invalid_order_state` in all four pairs.
- How the refund entries of a cancellation are grouped is not stated. The API writes one per order (D33).

## One check tightened after the run

As Codex wrote it, the `buyers` scenario accepted, for each order, any combination of price, fee and rate that was set at some point in the run, so it would not have noticed an order priced with a value that had already been replaced. A later security round tightened `reports/contract/codex-fees-tax/fees-cases.mjs` (first in commit `0749a3b`, then handed to the fees and tax branch): an order sent after an edit was acknowledged must carry that version or a later one. The other scripts are as Codex wrote them. The tightened scenario was run again on port 8189 at 15:20 EST: 0 findings. The same rule is checked under load by FT-C2 (`reports/load/ft-fees-tax.md`) and by the edit-race check in `security/ft-extra.mjs`.

## Not covered by this run

Promo codes, reserved seats and transfers (not built on this stack when it ran). Load beyond 12 requests in flight: see the load report.
