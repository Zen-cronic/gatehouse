# Security pass: fees and tax (Addendum B, section 2)

- Time: 2026-12-05, runs between 19:13 and 19:22 UTC (14:13 to 14:22 EST)
- Base URL: http://localhost:8189 (health `{"status":"ok"}` before each run)
- Commit: `1fdac72` (`git rev-parse --short HEAD`) for every final run. The first runs of FT-S1 and FT-S2 were against an earlier build (`252144c`) because a landing rebuilt the stack partway through. Both were run again on `1fdac72` with the same results.
- Scope: fee and tax amounts on orders, order lines and tickets; who can set `fee_cents` and `tax_rate_bps`; limits and rounding; the lead ledger summary; refunds and event cancellation; the waitlist promotion and idempotent replay paths that price orders. Sections 1, 3 and 4 (promo codes, seats, transfers) are not built on this stack and were not tested.

## Update 2026-12-05 19:39 UTC (14:39 EST): checks tightened after review

A code review of the checks (not the API) found that some of them were too lenient. They were tightened, and every script was run again against http://localhost:8189 at commit `e7eaf2b` between 19:38 and 19:40 UTC. **332 checks pass, 0 fail, and there are still no findings.** The changes:

- `ft-lib.mjs`: setup errors now report only the step, the status and the error code, never a response body (a register or login body holds a token). Other places in the scripts that printed a body now print only the error code. Only a refused connection (ECONNREFUSED) is retried, so a write is never sent twice. A repeated ledger cursor now fails instead of looping. The S5 order and attendee list walks fail on a repeated cursor too.
- FT-S1: an amount field in the order body or in a line must now give 400 `validation_error` (D2), with no new order in `/api/me/orders` and `remaining` unchanged. A 201 is no longer accepted.
- FT-S2: staff in Beta creating an event in Alpha must get 403 `forbidden` (DECISIONS.md A6), not 404.
- FT-S4: a lead removed from their last team must get 403 `forbidden`. Any 200 fails.
- FT-S5: 15 concurrent same-key refunds must all answer 201 with the same body.
- FT-S5 race: each named ticket's `refunded_cents` is now tied to its own refund's answer:
  - a refund that answered 201 must have returned 2 × (price + tax), and its tickets must record price paid + tax;
  - a refund that lost must have answered 409 `invalid_order_state` or `already_refunded`, and its tickets must record the cancellation amount;
  - the ticket no refund named must record the cancellation amount.

  A run no longer fails when no refund lost. In this run, refunds won 46 times and lost 2.
- Extra X5: all 30 purchases must answer 201 and all 4 edits 200 before amounts are compared.

| Script | Pass | Fail |
|---|---|---|
| `ft-s1-buyer-amounts.mjs` | 68 | 0 |
| `ft-s2-who-sets.mjs` | 28 | 0 |
| `ft-s3-limits.mjs` | 114 | 0 |
| `ft-s4-lead-ledger.mjs` | 53 | 0 |
| `ft-s5-refunds.mjs` | 31 | 0 |
| `ft-s5-race.mjs 8` | 17 | 0 |
| `ft-extra.mjs` | 21 | 0 |

The sections below are from the first pass at `1fdac72`. They still describe what each scenario showed.

## Result (first pass)

**No findings.** FT-S1, FT-S2, FT-S3, FT-S4 and FT-S5 all pass on this stack, and so do the extra checks. 331 checks, 0 failures.

| Scenario | Script | Checks | Pass | Fail |
|---|---|---|---|---|
| FT-S1 buyer-set amounts | `security/ft-s1-buyer-amounts.mjs` | 68 | 68 | 0 |
| FT-S2 who sets fee and tax | `security/ft-s2-who-sets.mjs` | 28 | 28 | 0 |
| FT-S3 limits, numbers, rounding, largest order | `security/ft-s3-limits.mjs` | 114 | 114 | 0 |
| FT-S4 lead ledger | `security/ft-s4-lead-ledger.mjs` | 53 | 53 | 0 |
| FT-S5 refunds and cancellation | `security/ft-s5-refunds.mjs` | 31 | 31 | 0 |
| FT-S5 refund vs cancellation race (8 rounds) | `security/ft-s5-race.mjs 8` | 18 | 18 | 0 |
| Extra: replay, waitlist, free orders, visibility, edit race | `security/ft-extra.mjs` | 19 | 19 | 0 |

How to run any of them: `BASE_URL=http://localhost:8189 node security/<script>.mjs` (8189 is the default). Shared helpers are in `security/ft-lib.mjs`. Each script creates its own users and orgs, prints PASS or FAIL per check, and exits 1 on any FAIL.

## Findings

None. No 5xx was seen in any run. No amount was negative, rounded wrongly or short of digits.

## What each scenario showed

### FT-S1: a buyer cannot set an amount (pass)

- Each of `subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `total_cents`, `unit_price_cents`, `fee_cents`, `tax_rate_bps`, `price_paid_cents`, `price_cents`, `refunded_cents` and `amount_cents` was sent at the top of the order body, inside an order line, in the pay body, in the cancel body and in the refund body. Every one returned 400 (the schemas are strict: an unknown key is a 400).
- The order still pending after the refused cancels kept its amounts. The pay that followed the refused pays charged the server-computed total (2 × (2000 + 250 + 293) = 5086). The tickets carry `price_cents` 2000, `price_paid_cents` 2000, `fee_cents` 250, `tax_cents` 293 and `refunded_cents` null.
- Every `payment` ledger entry equals the server-computed total of its order. A buyer on the refund route gets 404.

### FT-S2: who may set `fee_cents` and `tax_rate_bps` (pass)

| Caller | PATCH event tax | PATCH ticket type fee | POST ticket type with fee | Changed? |
|---|---|---|---|---|
| No token | 401 | 401 | 401 | no |
| Buyer, no org | 404 | 404 | 404 | no |
| Owner of another org | 404 | 404 | 404 | no |
| Staff in a team (Beta) that does not cover the event (Alpha) | 404 | 404 | 404 | no |
| Member of Alpha | 200 | 200 | | yes (allowed: Addendum A rule 6) |
| Lead of Alpha | 200 | 200 | | yes (allowed) |
| Staff in no team | 200 | 200 | | yes (allowed: rule 3) |
| Owner | 200 | 200 | | yes |

Also checked: staff in Beta creating an Alpha event with a tax rate gets 403. A member removed from the org gets 404 at once. A fee or tax edit on a cancelled event gets 409 `event_cancelled`.

### FT-S3: limits and numbers (pass)

- `fee_cents` and `tax_rate_bps`, on both create and PATCH, all got 400 `validation_error` for these values: -1, limit + 1 (100,000,001 and 2,501), 1.5, `"100"`, null, true, false, a 400-digit number, its negative, 1e400, 1e20, `[1]`, `{}` and 2^53. That is 59 requests, the slowest in 28 ms.
- These values are accepted and stored exactly: the limits (100,000,000 and 2,500), 0, `-0` (stored as 0, never as `-0`), `1e3` (1000), `2.5e3` (2500), `1.0` (1) and `1e8`.
- Rounding: 17 cases at .5 boundaries and on either side of them. Tax is worked out per ticket, and each order has 3 tickets so per-ticket rounding shows. Every order and ticket matched an independent BigInt calculation of `(price_paid + fee) × bps / 10,000` with halves rounded up. Examples: 0.5 → 1, 1.5 → 2, 0.25 → 0, 0.4999 → 0, 0.5001 → 1, and 333.5 → 334 at 1,001 + 333 and 25%. Price 0 with fee 1 is `pending`, not free. Price 0 with fee 0 is `paid` at once.
- Largest order: 10 ticket types × 1,000 tickets at price 100,000,000, fee 100,000,000 and 2,500 bps. The order was 201 in 27 ms with `subtotal_cents` 1,000,000,000,000, `fees_cents` 1,000,000,000,000, `tax_cents` 500,000,000,000 and `total_cents` 2,500,000,000,000, all exact. The pay was 200 in 670 ms and issued 10,000 tickets of 1e8 + 1e8 + 5e7. The payment entry is exactly 2,500,000,000,000. A refund of 5,000 tickets returned 750,000,000,000 (fees kept). The event cancellation then returned 1,250,000,000,000. The summary is non-negative and `net = gross - refunded`.
- 11,000 tickets in one order: 400 in 5 ms. 1,001 of one type: 400 `max_per_order_exceeded`. A 400-digit quantity: 400.

### FT-S4: lead ledger (pass)

Setup: org A has teams Toronto > Toronto Music and Ottawa, with one event in each, one event with no team, and a different fee and tax rate on each event. Org B has one event. Orders were paid on every event, one ticket was refunded on each, and the Toronto Music event was then cancelled. For each caller below, the five summary fields match the figures recomputed from that caller's orders and tickets, the listed entries add up to the summary, and no listed entry belongs to another event, team or org.

| Caller | gross | refunded | net | fees | tax |
|---|---|---|---|---|---|
| Owner A (whole org) | 70405 | 21494 | 48911 | 6599 | 6980 |
| Lead of Toronto (Toronto + Toronto Music) | 35030 | 15469 | 19561 | 1349 | 2212 |
| Lead of Toronto Music only | 11015 | 10916 | 99 | 99 | 0 |
| Lead of Ottawa | 27080 | 4416 | 22664 | 5000 | 4332 |
| Owner B (own org only) | 40150 | 7730 | 32420 | 1500 | 2920 |

Refused callers: a member (not lead) of Toronto gets 403, staff in no team 403, owner B on org A's ledger 404, a lead of org A on org B's ledger 404, a buyer 404, and a lead just removed from their last team 403. A Toronto lead refunding an Ottawa order gets 404, and refunding an order of the no-team event gets 403.

### FT-S5: refunds (pass)

- A refund returns `price_paid + tax`: 2000 + 293 = 2293. The void ticket's `refunded_cents` is 2293, live tickets show null, and the order becomes `partially_refunded` with its totals unchanged.
- The same ticket again gets 409 `already_refunded`. A list that mixes a live ticket with a void one gets 409 and refunds nothing. The same key replayed returns the same refund. The same key with a different ticket gets 409 `idempotency_conflict`.
- 15 concurrent refunds of one ticket with different keys: exactly one 201 and fourteen 409. 15 concurrent refunds with the same key: one refund id, no 5xx, and exactly two refund entries on that order.
- A ticket at price 0 with fee 300 at 13% costs 339, and its refund returns 39 (the tax only).
- A partial refund followed by a cancellation: the earlier ticket keeps 2293 (fee kept), and the cancelled tickets get 2543 (price + fee + tax). An imported ticket has price, fee and tax 0 and gets `refunded_cents` 0. A refund after the cancellation gets 409 `invalid_order_state`.
- Race script, 8 rounds, with the cancellation sent 0 to 28 ms after six 2-ticket refunds. Both outcomes occurred: 37 refunds won and 11 lost. In one round the refunds and the cancellation split. In every round each ticket is void exactly once with `refunded_cents` equal to the refund amount or the cancellation amount. Ticket 3 of each order, which no refund named, always carries the cancellation amount. Refund entries equal the sum of the tickets' `refunded_cents` and never exceed what was paid. No 5xx.
- Whole-org check at the end of `security/ft-s5-refunds.mjs`: `gross_cents` 61054 = the total of every order ever paid. `refunded_cents` 56622 = the sum of `refunded_cents` over void tickets. `net` = gross - refunded. `fees_cents` 2100 and `tax_cents` 332 match fees and tax charged minus paid back. No value is negative and no ticket was refunded more than it cost.

### Extra checks (pass)

- X1: replaying an order's `Idempotency-Key` after the price, fee and rate change returns the original order and amounts (2420). A new key prices at the new values (13200). Paying the old order keeps the old amounts on its tickets and its payment entry.
- X2: a waitlist promotion after the price, fee and rate change is priced at the current values (4000 + 400 + 660 = 5060), as B3 says, and pays at those stored amounts.
- X3: price 0 with a fee is not free. Price 0 with fee 0 is free, paid at once, with no ledger entry.
- X4: another buyer cannot read an order (404). The public event shows `tax_rate_bps` and `fee_cents`, which the spec requires, and no order or ledger amounts. Staff in no team cannot read the ledger (403). Ledger entries do not expose their fee or tax parts. `/api/me/tickets` lists only the caller's tickets.
- X5: 30 orders created while the owner PATCHed price and fee 4 times. Every order matches exactly one price and fee pair, with exact tax. No 5xx.

## Code read (no defects found)

`src/modules/orders/{pricing,place,checkout,tickets,ledger,state,payment,promoter}.ts`, `src/modules/refunds/{amounts,void-tickets,refund,event-cancel,ledger}.ts`, `src/modules/events/{inputs,index}.ts`, `src/shared/serializers.ts` and `migrations/0700_fees_and_tax.sql`. Points that make the results above hold by construction:

- `v.object` is strict, so no client amount field reaches a handler. Prices are read from the locked ticket type and event rows only.
- Money columns that can exceed 2^31 (order totals, refund amounts and ledger amounts) are `bigint`, and the per-ticket columns are bounded by CHECKs. `tickets_refunded_check` caps `refunded_cents` at `price - discount + fee + tax`, and `ledger_entries_parts_check` keeps fee + tax within the amount.
- `voidTickets` pays back a ticket only in the statement that voids it (`status <> 'void'`), and the trigger from migration 0300 makes void final. A double payback would need a void ticket to change again.
- The lead ledger's summary and page share one filter in one statement.

## Not run, and why

- **Whole-repo scanners** (gitleaks, semgrep, trivy, npm audit, schemathesis) were not run. gitleaks, semgrep, trivy and schemathesis are not installed on this machine (a gap, not a pass), and installing them was out of bounds. The brief scoped the pass to this feature, so `npm audit` was skipped too.
- **Upgrade of existing rows (P12):** not testable through the API on this stack, which was created after migration 0700. I read the migration only: it sets `subtotal_cents = total_cents`, gives fees, tax and discount 0, sets `refunded_cents` to the price for void tickets with a refund and to 0 otherwise, and turns the void trigger off only for that one statement. I saw no defect, but this is not verified at runtime.
- **Webhook payload amounts** (`order.paid` and `order.refunded` carry the serialized order and refund): not checked against a receiver, since that needs a receiver host allowed by `WEBHOOK_ALLOWED_HOSTS` on this stack.
- **Load scenarios** FT-P1, FT-P2, FT-C1 and FT-C2 at full scale: not part of this security pass. The race and edit-race checks above are small versions of FT-C1 and FT-C2, run under the 20-in-flight limit.
- Promo codes, seats and transfers (sections 1, 3 and 4): not built on this stack.
