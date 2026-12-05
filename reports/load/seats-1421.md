# Reserved seats load pass, 2026-12-05 (14:05 to 14:21 local)

Contract under test: SPEC.md, Addendum B, part 3 "Reserved seats". Black box only.

Stack: http://localhost:8191, default settings (hold 600 s). Shared during the run with a test run and a security run, so single slow responses can be noise. Clients: Node v24.20.0 on the same machine (k6 is not installed on the host, and the house k6 runs go through Docker, which this pass did not use). No database or container stats were read.

Build: every run here finished before the stack owner's 14:21 notice that the stack was being rebuilt with fees and tax. All figures are for the build without fees and tax, and no run spanned the restart.

Scripts (all new): `load/seats-lib.mjs`, `load/seats-perf.mjs`, `load/scenarios/seats-c1-one-seat.mjs`, `seats-c2-overlap.mjs`, `seats-c3-sellout-50.mjs` (also C4), `seats-c5-refund-waitlist.mjs`, `seats-c6-cancel-mid-sale.mjs`, `seats-c7-hold-lapse.mjs`.

Every correctness round reads back: org orders, attendee tickets, the whole public seat map and `remaining`, and checks no seat is in two live orders or on two valid tickets, held = in a pending order, sold = on a valid ticket of a paid order, the rest available, `remaining` = available count. Every response must be 2xx or a 4xx the spec names, and under 2 s.

## Correctness

| Scenario | Command | Rounds passed | Worst response | Notes |
|---|---|---|---|---|
| C1 one seat, 20 buyers | `BASE_URL=http://localhost:8191 node load/scenarios/seats-c1-one-seat.mjs` | 10/10 | 94 ms | 1 x 201, 19 x 409 `seat_unavailable` every round (half asked in lower case) |
| C2 overlapping pairs | `... node load/scenarios/seats-c2-overlap.mjs` | 10/10 (50 bursts) | 26 ms | exactly one pair won each burst, never half-held |
| C3 50 seats, 200 buyers, 1-3 seats | `... node load/scenarios/seats-c3-sellout-50.mjs` | run 1: 3/10; run 2: 7/10 | run 1: 9.6 s; run 2: 3.9 s | sold out (50 sold, 0 held, 0 available) and all invariants held in 20/20 rounds; the bad rounds are only responses over 2 s. Run 1 overlapped C5 and C4 on my side |
| C4 5,000 seats, 200 buyers, 1-10 seats | `SEATS=5000 MAX_SEATS=10 ID=SEATS-C4 BASE_URL=http://localhost:8191 node load/scenarios/seats-c3-sellout-50.mjs` | run 1: 0/10; run 2: 0/10 | run 1: 9.2 s; run 2: 5.2 s | all invariants held in 20/20 rounds (about 1,000 seats sold per round, 0 held); every round had order or pay responses over 2 s. Run 2 per-round order p95 0.9 to 3.7 s, pay p95 1.6 to 4.5 s |
| C5 refund with waitlist and walk-ins | `... node load/scenarios/seats-c5-refund-waitlist.mjs` | run 1: 9/10; run 2: 10/10 | run 1: 4.1 s; run 2: 62 ms | the freed seat went to the first in line as a pending order for that seat in 20/20 rounds; all 900 walk-in tries got 409 `seat_unavailable`; positions moved up. Run 1's one bad round (refund 4.1 s, walk-ins 3.7 s) overlapped my own C3 and C4 |
| C6 cancel mid-sale | `... node load/scenarios/seats-c6-cancel-mid-sale.mjs` | 10/10 | 868 ms | afterwards no order pending or paid (222 refunded, 258 cancelled), every ticket void, org ledger nets to 0; answers were 201, 200, 409 `seat_unavailable`, 409 `invalid_order_state`, 404 |
| C7 holds lapsing | `ORDER_HOLD_SECONDS=3 BASE_URL=http://localhost:8191 node load/scenarios/seats-c7-hold-lapse.mjs` | not run | | written only; exits with a "skipped" line unless ORDER_HOLD_SECONDS is 1 to 5, and skips if the stack's real hold differs |

## Performance (50 closed-loop clients, 10 s ramp then 45 s; every request counted, ramp included)

| Scenario | Command | p50 / p95 / p99 / max | Requests, errors | Limit |
|---|---|---|---|---|
| P1 seat map, 5,000 seats, paged | `BASE_URL=http://localhost:8191 node load/seats-perf.mjs P1` | 16 / 38 / 207 / 1014 ms | 121,247, 0 errors | pass (p95 < 500) |
| P2 seat orders, 5,000 seats, half paid | `... node load/seats-perf.mjs P2` | run 1: 174 / 1179 / 2654 / 8779 ms; run 2: 165 / 1251 / 2267 / 5335 ms | 3,776 and 3,750 orders, all 201, 0 errors; 68 orders/s | **fail** both runs |
| P2 at 1 client (for reference) | `CLIENTS=1 RAMP_S=0 STEADY_S=20 ... P2` | 8 / 17 / 32 / 117 ms | 1,026, 51 orders/s | |
| P3 public event detail, 2,000 of 5,000 seats held or sold | `... node load/seats-perf.mjs P3` | 14 / 32 / 51 / 274 ms | 157,320, 0 errors | pass |
| P4 unseated order creation (method of `load/k6/p7.js`) | `RAMP_S=10 STEADY_S=50 ... P4` | run 1: 49 / 205 / 762 / 2020 ms; run 2: 53 / 251 / 1051 / 2235 ms | 35,410 and 29,172, all 201 | **outside 25%** of the baseline p95 40 ms |

P4 baseline: P7 in `reports/load/1321-6efa193.md` (p50 22 / p95 40 / p99 188 ms), measured on another stack (port 8186) on the same machine, with k6 and an org of 100 events. This run used Node clients, 10 events of 1,000,000 tickets, and a stack shared with other runs, so the comparison is indicative only.

P2 note: the orders spread over two 5,000-seat types. One client gets 51 orders/s at p95 17 ms; fifty clients get 68 orders/s at p95 about 1.2 s.

## Not run

- C7 (needs a stack with a hold of 1 to 5 s).
- No server-side readings (pool, locks, CPU): no docker commands were allowed.

## Updated 2026-12-05 15:10: reruns by the seats builder

The pass above was run by an independent agent. These reruns are the builder's own, with the same scripts, after three changes: the stack was recreated from empty volumes, fees and tax, transfers and promo codes were merged in, and the seat map stopped checking for lapsed orders on every request. Two script changes were made by the builder and are marked in the files: `SLOW_MS`, `MIN_SEATS` and `BUYERS` can be set from the environment, `EVENTS` and `SEATS` spread P2 over many events, and C7 waits a full second longer than the hold (it failed 1 of 10 rounds before, because it waited 3.6 s for a hold that lasts up to 4 s; the API's answers in that round were right for a live hold).

The figures, the machine's state at each run and the commands are in `docs/TEST-PLAN.md`, "Reserved seats", "Results". In short: C1, C2, C3, C4, C5, C7 and the new C8 (50 buyers on random pairs of 30 seats) pass 10 of 10 rounds; C6 holds every invariant in 30 of 30 rounds and misses the 2 s limit in 2 of them (2,103 ms and 2,505 ms); P1 p95 20 ms; P2 spread over 100 events p95 109 ms; P2 on two ticket types p95 1,123 ms (the known limit); P3 p95 25 ms; P4 alternated between main's build and the branch shows no difference beyond the spread between runs.

A rerun at 14:37 to 14:46 was discarded. The P4 runs above leave 10,000 to 17,000 unpaid orders each; ten minutes later they lapse together, the sweeper needs many minutes to expire them (113,889 were waiting at 14:47), and until it has, every order creation reads that whole set first. Figures taken on a stack in that state say nothing about the code under test.

## Updated 2026-12-05 16:02: after the review of the landing

The review found that three of these scripts could pass without doing their work; all three were changed. A sell-out scenario (`seats-c3-sellout-50.mjs`, also C8) now fails unless every seat is sold. A performance run (`seats-perf.mjs`) fails unless every measured request got its expected status. P2 with `EVENTS=100` keeps its events in one org; it had made an org for each. Rerun after the changes and after three code fixes: P1 p95 16 ms; P2 in one org with 100 events p95 59 ms at 626 orders a second, all 201; C3 and C8 3 of 3 rounds; C7 as recorded in `docs/TEST-PLAN.md`.

## Updated 2026-12-05 16:19: after the second review

`seats-perf.mjs` now judges every request against its own expected status (an order 201; a payment, a cancellation and a read 200), P3 stops unless its setup left 3,000 of 5,000 seats, and P2 can seed the org before timing. `SEED_ORDERS=5000 EVENTS=100 SEATS=500 node load/seats-perf.mjs P2`, the org holding 100 events, 10,000 tickets and 5,000 ledger entries before the first timed request: p50 24, p95 93, p99 267 ms, 632 orders a second, no request with an unexpected status. `seats-c3-sellout-50.mjs` expects a sell-out only when the buyers must take every seat.

