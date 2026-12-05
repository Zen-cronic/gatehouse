# Load run: fees and tax (Addendum B, part 2), FT-C1, FT-C2, FT-P1, FT-P2

Time: 2026-12-05 19:14 to 19:46 UTC (14:14 to 14:46 EST).
Base URL: http://localhost:8189 (k6 inside Docker: http://host.docker.internal:8189). No other port was loaded.
Commit: HEAD moved during the run because two landings rebuilt the stack.
- FT-C1 (all 10 rounds) and FT-C2 rounds 1 to 3: the build landed at `1fdac72`.
- FT-C2 rounds 4 to 10, FT-P1 and FT-P2: the API container started at 19:31:54 UTC, built at `2d1aa28`. The later commits up to `d937cb8` are docs and test files only, and the container was not restarted after 19:31:54.

Machine: Apple M5 Pro, 18 cores, 48 GB, macOS (Darwin 25.5), Docker Desktop. Node v24.20.0 on the host. The API and Postgres run in the `gatehouse-b-pricing` compose project.
The machine was heavily shared. About 39 other containers were running. Load average was 12.7 at 19:38 and 28 to 30 from 19:43 to 19:46. Other containers used 470% to 1,245% CPU in total. Every latency figure below was measured under that load. Today's recorded figures (P6, P7) came from a different stack (port 8186) at a different time.

Tools:
- k6 for the performance runs: the local `grafana/k6:latest` image, run with `docker run --rm`. The script goes in on stdin and the ids and tokens go in an environment variable, so nothing secret is written to disk.
- Node 24 scripts for the correctness runs. They use `load/lib.mjs`.

Scripts (all new, under `load/ft/`):
- `load/ft/ft-lib.mjs`: shared helpers. Every script refuses any base URL other than port 8189. The landing gate waits on `.env.landing`, and the helpers include tax per decision B2.
- `load/ft/ft-c1-ledger-fees-tax.mjs`: FT-C1.
- `load/ft/ft-c2-amounts-fixed.mjs`: FT-C2. A round during which `.env.landing` appears is discarded and run again.
- `load/ft/ft-p.k6.js`: the k6 script for FT-P1 and FT-P2. The thresholds are written in the script.
- `load/ft/ft-perf.mjs`: seeds FT-P1 and FT-P2 through the API, runs k6 and writes the numbers.
- `load/ft/results/`: logs and JSON for every run. They contain no tokens.

Thresholds were written into the scripts before any run.

## Summary

| Scenario | Result | Numbers |
|---|---|---|
| FT-C1 | PASS (10 of 10 rounds; the rounds were 20 s long, not 60 s) | 57,988 requests, 25,531 orders, 14,454 paid, 6,996 refunds, 10 event cancellations, 2,947 ledger reads checked during the run: 0 bad reads, 0 bad rounds, 0 5xx |
| FT-C2 | PASS (10 of 10 rounds of 20 s) | 9,384 orders all paid, 565 price/fee/rate configurations, 0 mixed orders, 0 orders out of window, 0 non-2xx |
| FT-P1 | PASS | fee+tax: create p95 379 ms, pay p95 407 ms. Plain: create p95 363 ms, pay p95 377 ms. Ratios 1.04 and 1.08. 0 non-2xx |
| FT-P2 | FAIL on the relative criterion (absolute criterion met; see the note) | owner p95 108 ms and 182 ms (2 runs) against P6's 24 ms. Lead p95 200 ms and 338 ms. No recorded P12 figure exists. 0 non-2xx |

## FT-C1: ledger balance with fees and tax: PASS (10 rounds of 20 s)

Run: `ROUNDS=10 SECONDS=20 CLIENTS=30 node load/ft/ft-c1-ledger-fees-tax.mjs` (log: `load/ft/results/ft-c1.log.txt`).

Rounds ran 20 s instead of 60 s to fit the time box (the plan allows at least 15 s). 30 clients ran the round. Each round used a fresh org with 3 events:
- 1,300 bps: 2,500 + fee 250, which gives a half-cent tax of 357.5; and 6,001 + fee 1.
- 2,500 bps: 1,999 + fee 0; and 1 + fee 100,000,000.
- 500 bps: 4,321 + fee 99; and 0 + fee 175.

Clients ordered 45% of the time, paid 30% of the time (5% of payments used the decline card), cancelled pending orders 10% of the time and requested owner refunds 15% of the time (1 or 2 tickets). The first event was cancelled halfway through. One reader polled `GET /ledger?limit=1` as the owner every 50 ms.

Thresholds and checks, all of which held in every round:
- **End state:**
  - `gross_cents` = sum of `total_cents` of every paid, partially refunded or refunded order.
  - `refunded_cents` = sum of `refunded_cents` over every void ticket.
  - `net_cents` = `gross_cents` - `refunded_cents`.
  - `fees_cents` = fees of paid orders - fees of the tickets voided by the cancellation.
  - `tax_cents` = tax of paid orders - tax of every void ticket.
  - No value is negative.
- **Tickets and orders:**
  - Every ticket's tax = floor(((pp + fee) × rate + 5000) / 10000).
  - Every order's tickets add up to its subtotal, fees and tax, and total = subtotal - discount + fees + tax.
  - A void ticket from a refund has `refunded_cents` = pp + tax. A void ticket from the cancellation has pp + fee + tax. A live ticket has `refunded_cents` null.
  - Each refund response's `amount_cents` = the sum of its tickets' `refunded_cents`.
- **Ledger entries:**
  - Each paid order has exactly one payment entry, equal to its total.
  - Each order's refund entries add up to its void tickets' `refunded_cents`.
- **Each ledger read during the run** fell within bounds. The lower bound is what had certainly completed before the read began. The upper bound is what could have happened before the read ended. Also, net = gross - refunded at every read.
- No 5xx, and no 409 other than sold_out, invalid_order_state, already_refunded, sales_closed and event_cancelled.

Per-round status counts: 200, 201, 402 payment_declined (decline card), 400 max_per_order_exceeded (a random order exceeding the Patron limit of 2) and 409 invalid_order_state. Client latency over all requests was p50 25 ms in the smoke run. The full numbers are in the log.

A short smoke round (1 round, 8 s, 10 clients) ran first and passed.

## FT-C2: amounts fixed at order time: PASS (10 rounds of 20 s)

Run: `ROUNDS=10 SECONDS=20 CLIENTS=30 node load/ft/ft-c2-amounts-fixed.mjs` (log: `load/ft/results/ft-c2.log.txt`).

Each round used one event, starting at 1,300 bps, with one ticket type starting at price 2,500 and fee 250. The owner alternated two PATCHes as fast as it could, with a 20 ms pause between them:
- the ticket type's `price_cents` and `fee_cents` together, in one request;
- the event's `tax_rate_bps`.

Meanwhile 30 clients created orders for 1 to 4 tickets and paid each one at once.

The check is stricter than the corrected rule in docs/TEST-PLAN.md. An order's five amounts must equal quantity × one whole configuration (price, fee, rate) that was in force at some moment while its create request was open. A pass under this rule implies a pass under the per-field rule.

Also checked:
- The create amounts equal the ones read back at the end.
- The tickets add up to the order, they all carry the same values, and each ticket's tax follows B2.
- Each order has one payment entry equal to its total.
- No 5xx and no 4xx.

Results: 0 orders matched no configuration, and 0 matched only configurations outside their window. Every round passed.

**Re-runs:** a landing (`.env.landing`) appeared during round 4. The round was discarded and run again, and the landing was seen once more, so round 4 counts only its third attempt. The `landing_reruns: 14` in the RESULT line is a summing artifact of `runRounds`. The real count is 2 discarded attempts, both of round 4.

**Script bug, fixed:** a first attempt (log: `load/ft/results/ft-c2-scriptbug.log.txt`) reported rounds 1 to 3 as BAD. The cause was in my script, not the app: concurrent clients attached each payment response to the last order in a shared array instead of their own. The fix is in the current script, and those rounds are not counted.

Observation, outside the pass criteria: client latency during FT-C2 was p95 1,145 ms and p99 2,125 ms. Creates wait behind the owner's PATCHes, by design (docs/decisions/pricing.md M6: the price and rate are read under the checkout locks). The heavy machine load also contributed.

## FT-P1: order creation and payment with fees and tax: PASS

Run: `node load/ft/ft-perf.mjs P1` (results: `load/ft/results/ft-p1.json` and `load/ft/results/ft-p1.log.txt`).

Seed: 1 org and 50 buyers.
- **3 fee+tax events:** 500 bps with fees 1 and 250; 1,300 bps with fees 250 and 0; 2,500 bps with fees 100,000,000 and 99.
- **3 plain events:** 0 bps, fees 0.

Every event has the same two ticket types (2,500 and 6,000, stock 1,000,000).

Each iteration creates a 1-ticket order with a fresh idempotency key, then pays it. Load was 50 VUs: a 10 s ramp, then 60 s steady. Only the steady 60 s counts toward the trends. The fee run went first, then the plain run straight after, on the same org.

Thresholds: create and pay p95 < 500 ms, only 2xx, no 5xx, and the fee run's p95 no more than 1.25 × the plain run's.

| Run | Create p50 / p95 / p99 / max (n) | Pay p50 / p95 / p99 / max (n) | Requests | Non-2xx |
|---|---|---|---|---|
| fee + tax | 61 / 379 / 1,594 / 3,000 ms (10,959) | 75 / 407 / 1,715 / 3,335 ms (10,985) | 28,338 | 0 |
| plain | 61 / 363 / 1,503 / 2,905 ms (11,336) | 75 / 377 / 1,547 / 2,820 ms (11,362) | 25,730 | 0 |

Ratio fee/plain p95: create 1.04, pay 1.08, so the result is PASS.

Today's recorded P7 is p50 22 / p95 40 / p99 188 ms (`reports/load/1321-6efa193.md`, probe stack on 8186, creation only). This run is about 9 times slower on both the fee and the plain events. The same-stack comparison shows the fees and tax add little. The gap to P7 comes from the machine load (load average 12 to 30 and about 1,245% CPU in other containers) and from mixing payments into the run. It does not come from fees and tax.

## FT-P2: ledger with fees and tax as owner and lead: absolute PASS, relative FAIL

Run: `node load/ft/ft-perf.mjs P2`, twice. The control ran once with `PLAIN=1 node load/ft/ft-perf.mjs P2`. Results: `load/ft/results/ft-p2-run1.json`, `load/ft/results/ft-p2-run2.json` and `load/ft/results/ft-p2-plain.json`.

The seed goes through the API (load/seed.mjs uses `docker compose exec psql`, which this run may not use). It creates 1 org, 50 buyers and a staff member who leads the team "Toronto Programming". There are 20 events:
- **Tax rates:** 500, 1,300, 2,500 and 0 bps, in turn.
- **Fees:** 250, 99, 175 and 1.
- **Team:** the 10 even-numbered events belong to the lead's team.

It then creates 4,800 paid orders of 1 or 2 tickets, and 200 one-ticket refunds. That gives **5,000 ledger entries**, all carrying fees and tax except the events at 0 bps.

| | gross | refunded | net | fees | tax |
|---|---|---|---|---|---|
| Owner summary | 21,288,240 | 578,280 | 20,709,960 | 750,000 | 1,782,960 |
| Lead summary (about 2,500 entries) | 7,729,200 | 300,800 | 7,428,400 | 510,000 | 961,400 |

The fee totals match a hand calculation: 1,200 × (250 + 2 × 99 + 175 + 2 × 1) = 750,000, and 1,200 × (250 + 175) = 510,000 for the lead.

Load was 50 VUs for 60 s after a 10 s ramp, on `GET /api/orgs/{orgId}/ledger` (default page and summary), one run as the owner and one as the lead.

Thresholds: p95 < 500 ms, only 2xx, no 5xx, and p95 no more than 1.25 × P6 (owner) and P12 (lead).

| Run | Owner p50 / p95 / p99 / max (n) | Lead p50 / p95 / p99 / max (n) | Load average |
|---|---|---|---|
| fees+tax, run 1 (19:38 UTC) | 53 / 108 / 155 / 488 ms (59,648) | 108 / 200 / 292 / 559 ms (25,453) | 12.7 |
| no fee, no tax control (19:40 UTC) | 17 / 30 / 46 / 673 ms (157,415) | 203 / 356 / 474 / 1,011 ms (13,767) | ~28 |
| fees+tax, run 2 (19:43 UTC) | 27 / 182 / 310 / 812 ms (58,755) | 163 / 338 / 490 / 1,069 ms (16,384) | 28 to 30 |

Every run had 0 non-2xx and 0 5xx, and every p95 was under 500 ms.

Baselines:
- **P6:** p95 24 ms (`reports/load/1240-c79d393.md`, probe stack on 8186, 5,000 payment entries with no fee or tax).
- **P12:** this worktree has no recorded figure. `reports/load/` holds no P12 result, and git history has none either. The lead comparison could not be evaluated.

Verdict as written: the owner p95 is 4.5 and 7.6 times the P6 figure, so the relative criterion **fails**.

Caveat:
- **Machine noise:** the numbers are dominated by machine load. The same-stack no-fee control gave an owner p95 of 30 ms (1.25 × P6) but a lead p95 of 356 ms, which is worse than the fee runs' lead figures. Between the two fee runs the owner p95 moved from 108 ms to 182 ms.
- **Code path:** the summary is computed by the same statement either way (fee and tax columns per entry).

Recommendation: re-run FT-P2 (and P6/P12 on this build) on a quiet machine before deciding.

Separate observation: on this stack the lead's ledger is consistently slower than the owner's, roughly 2 to 10 times at p50, even though it returns a filtered subset.

## Owner's ruling on FT-P2 (fees and tax owner, 14:50 EST)

The relative criterion is not decided by these runs: the machine was under a load average of 12 to 30, and the no-fee control on the same build was faster than both fee runs for the owner and slower for the lead. To separate the code from the noise, the summary statement was timed in the database of the same stack with `EXPLAIN (ANALYZE, BUFFERS)`, on the org this run seeded with fees and tax (5,000 entries) and on a seeded org with none (5,000 entries):

| Org | Plan | Execution time |
|---|---|---|
| With fees and tax | Index Only Scan on `ledger_entries_org_type_idx`, 5,000 rows | 1.4 ms |
| No fee, no tax | Index Only Scan on `ledger_entries_org_type_idx`, 5,000 rows | 1.3 ms |

The statement and its plan are the same with and without fees: the index that answered the totals before now also carries `fees_cents` and `tax_cents` (migration 0700). So the two new summary fields add no measurable cost, FT-P2 passes on the absolute target, and the comparison with P6 is left to a run on a quiet machine. The slower lead ledger is the filter by led events (Addendum A) and was there before this change.

## Second run of every script (fees and tax owner, 15:45 to 15:51 EST)

One run of each script on the same stack, rebuilt at `main` commit `9a38286` plus this branch's test and report files (no application code differs from `main`). The machine was quieter than during the first run.

| Scenario | Result | Numbers |
|---|---|---|
| FT-C1, 1 round of 20 s | PASS | 13,457 requests, 5,943 orders, 3,523 paid, 1,728 refunds, 360 ledger reads, 0 bad reads |
| FT-C2, 1 round of 20 s | PASS | 2,041 orders, all paid, 115 configurations, 0 mixed, 0 out of window |
| FT-P1 | PASS | fee and tax: create p95 176 ms, pay p95 202 ms. Plain: create p95 273 ms, pay p95 323 ms. 0 non-2xx |
| FT-P2 | PASS on the absolute target; 1.58 times P6 on the relative one | owner p50 20, p95 38, p99 55 ms (134,050 requests); lead p50 85, p95 152, p99 202 ms (32,827 requests). 0 non-2xx |

The owner's p95 of 38 ms is still above 1.25 times the 24 ms recorded for P6 on another stack earlier in the day, so the relative criterion is not shown to be met; the ruling above stands.

## Reproduction

All commands run from the worktree root. BASE_URL defaults to http://localhost:8189, and every script refuses any other port.

- FT-C1: `ROUNDS=10 SECONDS=20 CLIENTS=30 node load/ft/ft-c1-ledger-fees-tax.mjs`
- FT-C2: `ROUNDS=10 SECONDS=20 CLIENTS=30 node load/ft/ft-c2-amounts-fixed.mjs`
- FT-P1: `node load/ft/ft-perf.mjs P1`
- FT-P2: `node load/ft/ft-perf.mjs P2`, and `PLAIN=1 node load/ft/ft-perf.mjs P2` for the control. An optional `BASELINE_P12=<ms>` adds the lead comparison.

No data disagreed in FT-C1 or FT-C2, so there are no failing ids or amounts to list.
