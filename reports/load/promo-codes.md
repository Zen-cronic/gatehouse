# Load and concurrency pass: promo codes (Addendum B, section 1)

Date: 2026-12-05, about 14:00 to 14:16 EST (19:00 to 19:16 UTC).
Target: http://localhost:8192 (local disposable stack, ORDER_HOLD_SECONDS=3). Addendum B section 2 (fees and tax) is not deployed on this stack, so no discount amounts are asserted.
Method: black box over HTTP against SPEC.md only; src/, migrations and decision files were not read. Invariants are read back through `GET /api/orgs/{orgId}/events/{eventId}/promo-codes` (the `redemptions` field) and `GET /api/orders/{id}` / `GET /api/me/orders`, not only from status codes. Thresholds were fixed in the brief and in each script header before the runs.

## Environment

- Machine: Apple M5 Pro, 18 cores, 48 GB RAM, macOS (Darwin 25.5.0). Client: Node 24.20.0, global fetch, same machine as the stack.
- Database: a local container in the same Docker stack (not a managed database).
- Concurrent traffic: two other testers were using the same stack at the same time with light traffic. Other stacks on other ports were also running on the machine: the host load average was 17.7 to 23.3 on 18 cores during the L-P5 runs (from `uptime`), so the host was near saturation. The latency numbers below are measured under those conditions and are not a clean single-tenant figure.

## Results

| Scenario | Result | Rounds | Tallies per round |
|---|---|---|---|
| L-P1: 30 users, one code with max 5, at once | PASS | 10/10 | every round: 5 x 201, 25 x 409 `promo_code_exhausted`; redemptions 5 right after the burst and 5 after paying the 5 orders; 5/5 pays 200; no 5xx, no timeout |
| L-P2 A: one user, 10 orders with the code at once, 10 different keys | PASS | 10/10 | every round: 1 x 201, 9 x 409 `promo_code_already_used`; redemptions 1; 1 order for the event in `GET /api/me/orders` |
| L-P2 B: the same with one shared Idempotency-Key | PASS | 10/10 | every round: 10 x 201, all bodies identical (compared as data); 1 distinct order id; redemptions 1; 1 order in `GET /api/me/orders` |
| L-P3: holds lapsing while others order with the code | PASS | 10/10 (second run; see note) | per round 33 to 47 waves, 5 x 201 and 460 to 621 x 409 `promo_code_exhausted`; max sampled redemptions 5 (39 to 51 samples per round); first wave 201 arrived 16 to 775 ms after the first hold's stated `expires_at`; lapsed user reuse: 1 x 201 + 1 x 409 `promo_code_already_used`; holds read back `expired`; end redemptions 1 |
| L-P4: lowering max_redemptions during 20 orders, plus cancels during 10 more orders | PASS | 10/10 | see table below |
| L-P5: 50 clients, order creation with a code, 30 s | FAIL (p95 threshold) | 3 runs | correctness held (error rate 0, no 5xx, redemptions 0 after every order was cancelled); p95 1,590 to 2,015 ms against a 500 ms threshold |

L-P4 per round (phase 1: 20 orders at once while PATCH 12, 8, 5, 3 with 0 to 40 ms random gaps; phase 2: half of the phase-1 orders cancelled while 10 other users order, the rest paid):

| Round | Phase 1 orders | PATCH 12 / 8 / 5 / 3 | Stored max after | Cancels | Phase 2 orders | End redemptions = live orders |
|---|---|---|---|---|---|---|
| 1 | 8 x 201, 12 x 409 exhausted | 200 / 200 / 409 / 409 | 8 | 4 x 200 | 4 x 201, 6 x 409 exhausted | 8 = 8 |
| 2 | 5 x 201, 15 x 409 exhausted | 200 / 200 / 200 / 409 | 5 | 3 x 200 | 3 x 201, 7 x 409 exhausted | 5 = 5 |
| 3 | 8 / 12 | 200 / 200 / 409 / 409 | 8 | 4 | 4 / 6 | 8 = 8 |
| 4 | 5 / 15 | 200 / 200 / 200 / 409 | 5 | 3 | 3 / 7 | 5 = 5 |
| 5 | 8 / 12 | 200 / 200 / 409 / 409 | 8 | 4 | 4 / 6 | 8 = 8 |
| 6 | 5 / 15 | 200 / 200 / 200 / 409 | 5 | 3 | 3 / 7 | 5 = 5 |
| 7 | 8 / 12 | 200 / 200 / 409 / 409 | 8 | 4 | 4 / 6 | 8 = 8 |
| 8 | 8 / 12 | 200 / 200 / 409 / 409 | 8 | 4 | 4 / 6 | 8 = 8 |
| 9 | 8 / 12 | 200 / 200 / 409 / 409 | 8 | 4 | 4 / 6 | 8 = 8 |
| 10 | 12 / 8 | 200 / 409 / 409 / 409 | 12 | 6 | 5 / 5 | 11 = 11 |

Every 409 on a PATCH was `max_redemptions_below_used`; every non-201 order was 409 `promo_code_exhausted`; created phase-1 orders never exceeded the stored maximum; end redemptions never exceeded the stored maximum. In round 10 phase 2 one place stayed free (11 of 12) because the cancels and new orders raced; that is allowed. Not every PATCH 200 body was checked for its own `redemptions`: the script checks it only when the body carries `promo_code`, and the binding check is the read-back (created orders vs stored max).

## L-P5 latency

50 clients, each its own registered user; one event, one ticket type with quantity 1,000,000; one code with no maximum. Per iteration each client sends `POST /api/events/{eventId}/orders` (1 unit, with or without `promo_code`) and then `POST /api/orders/{id}/cancel`. Choice: cancel after each order, so the same user can use the code again (the cancel releases the redemption). Only the order POSTs are timed. Requests per second count both calls; orders per second counts the order POSTs only.

| Run | Variant | Orders | Orders/s | Total req/s | p50 ms | p95 ms | p99 ms | max ms | Errors |
|---|---|---|---|---|---|---|---|---|---|
| 1 (code first) | with code | 1,107 | 36 | 72 | 499 | 2,015 | 3,123 | 4,293 | 9 cancel 409s (not classified in this run, see below) |
| 1 | without code | 1,803 | 59 | 117 | 286 | 1,234 | 2,454 | 4,668 | 1 cancel 409 (same) |
| 2 (REVERSE=1, no code first) | with code | 1,848 | 60 | 120 | 253 | 1,590 | 2,590 | 3,905 | 4 cancel 409s (sent before `expires_at` by the client clock; see below) |
| 2 | without code | 1,433 | 45 | 89 | 301 | 1,945 | 2,958 | 4,819 | 6 cancel 409s (same) |
| 3 (code first, final script) | with code | 1,379 | 45 | 90 | 404 | 1,610 | 2,517 | 3,204 | 0 (2 cancel 409s, both on orders that read back `expired`) |
| 3 | without code | 1,216 | 39 | 79 | 343 | 2,087 | 4,388 | 8,287 | 0 (26 cancel 409s, all on orders that read back `expired`) |

- Every order POST in all runs answered 201; no 5xx and no timeout in any run.
- Cancel 409 `invalid_order_state`: under this load an order can take up to about 4 s, longer than the 3 s hold, so the cancel reaches the server after `expires_at`. The spec calls for 409 there ("Paying or cancelling after `expires_at` returns 409 `invalid_order_state`"). Run 3 reads each such order back and every one was `expired`, so the error rate is 0. Runs 1 and 2 used the earlier version of the script that did not read them back.
- Redemptions read 0 after every with-code order was cancelled (runs 1 and 3).
- Verdict: the p95 threshold (under 500 ms) fails in every run, with or without a code. The promo code adds no consistent cost: with-code p95 was higher than without in run 1 and lower in runs 2 and 3. The latency comes from the order path under 50 clients on a saturated host, not from promo codes. A rerun on an idle host is needed before treating 1.6 to 2.0 s as the service's own number.

## Broken invariants and failed thresholds

1. L-P5 p95 threshold. Reproduce: `BASE_URL=http://localhost:8192 node load/scenarios/promo-p5-latency.mjs` (add `REVERSE=1` to run the no-code comparison first). Spec: "Under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation." Observed p95 of order creation with a code 1,590 to 2,015 ms (without a code 1,234 to 2,087 ms); expected under 500 ms. Caveats: the host load average was 17.7 to 23.3 on 18 cores, two other testers were on the stack, and the spec measures it on a seeded org (100 events, 10,000 tickets, 5,000 ledger entries) that this run did not build.

No promo-code correctness invariant broke in the final runs.

## Observations (not a promo-code failure)

- The first L-P3 run (10 rounds, 3 BAD) flagged wave orders whose `created_at` was before the first hold's `expires_at`. Server timestamps are whole seconds (`created_at` like `2026-12-05T19:12:28Z`, `expires_at` like `2026-12-05T19:12:29.000Z`), so that comparison cannot order events within one second: it was a flaw in the check, not a proven violation. The script now compares the client receive time of each wave 201 with the hold's stated `expires_at`. On that check 0 of 50 wave orders came early, and redemptions never read above 5 in 447 samples. The first run's log is kept in the report text only: rounds 3, 7 and 9 flagged 2, 5 and 4 orders by `created_at`.
- Holds are shorter than ORDER_HOLD_SECONDS. The stated `expires_at` was 64 to 777 ms earlier than the client's send time plus 3 s (median about 690 ms, from `hold_shortfall_ms` in L-P3). This fits `expires_at` being computed from a `created_at` that was truncated to whole seconds. Spec: "A successful order holds its inventory for `ORDER_HOLD_SECONDS` and returns `expires_at`." With the default 600 s the shortfall is under 0.2 %, but with ORDER_HOLD_SECONDS=3 a hold lasts about 2.3 to 2.9 s. This belongs to the core order rules, not to promo codes. Reproduce: `BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/promo-p3-lapse.mjs` and read `hold_shortfall_ms`.

## Scripts

All under `load/scenarios/`, Node 24, no packages, reusing `load/lib.mjs`:

- `promo-lib.mjs`: shared helpers (create, read back, patch a code; order with a code; read and cancel an order).
- `promo-p1-exhaust.mjs`: L-P1.
- `promo-p2-same-user.mjs`: L-P2, both variants.
- `promo-p3-lapse.mjs`: L-P3.
- `promo-p4-lower-max.mjs`: L-P4 with the cancel mix.
- `promo-p5-latency.mjs`: L-P5 (`CLIENTS`, `DURATION_S`, `REVERSE`).

Run any of them with `BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/<file>`.

## Not tested, and why

- Discount amounts, `subtotal_cents`, `discount_cents` and totals: section 2 is not deployed on this stack (per the brief).
- Paid orders and redemption release on refund ("Refunds never release a redemption"): out of the brief's scope, not run.
- Idempotency conflict under load (same key, different or missing code, 409 `idempotency_conflict`) and "a replay doesn't count as another redemption" beyond L-P2 B: only L-P2 B covers replays.
- Codes edited to `active: false` or with `ends_at` passing during a burst (400 `invalid_promo_code`): not in the brief, not run.
- Team staff scoping on the promo routes: not a load concern, not run.
- Server-side signals (connection pool, lock waits, slow queries, event-loop lag): not watched. The brief allows HTTP only and no Docker commands, so the cause of the L-P5 latency is not isolated.
- L-P5 on the spec's seeded data size and on an idle host: not done (shared host, no reseeding allowed).

## Updated 2026-12-05 14:24: the builder's rerun and ruling

Rerun by the promo builder on the same stack with no other tester on it (the machine still ran other stacks, load average 15 to 19), after the redemption checks were cut from five statements to three and the discount was wired in (`5214824`):

| Run | Variant | Orders/s | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
| before the change | with code | 40 | 454 | 1,655 | 2,515 |
| before the change | without code | 48 | 319 | 1,813 | 2,594 |
| after the change | with code | 56 | 296 | 1,340 | 2,405 |
| after the change | without code | 65 | 261 | 1,000 | 1,812 |

Ruling: L-P5 is reproduced and stays open as a property of this scenario, not of promo codes. All 50 clients order and cancel on one ticket type, so every request waits for that ticket type's row lock, with or without a code; a code adds about 35 ms at the median. The base order scenario (P7 in the earlier reports) spreads clients over the seeded events and passes. No promo invariant broke in any run.

## Updated 2026-12-05 15:05: two corrections from the review of the landing

- The observation "Holds are shorter than ORDER_HOLD_SECONDS" above is withdrawn. The scenario took the hold length from `expires_at - created_at`, which are whole seconds with `expires_at` rounded up, so it read 4 s on a stack configured for 3 s and reported the difference as a shortfall. A hold is never shorter than configured (`tests/regression/orders-hold-length.expiry.test.mjs`). `load/scenarios/promo-p3-lapse.mjs` now measures against `ORDER_HOLD_SECONDS`.
- `load/scenarios/promo-p1-exhaust.mjs` now fails when a payment of a created order does not answer 200 or the order does not read back as paid. Before, a round could pass with unpaid orders that were still pending.
