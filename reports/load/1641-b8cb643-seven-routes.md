# Load run 2026-12-05 21:49 UTC, commit b8cb643

The spec's latency rule on the final application revision, commit b8cb643 (main at 16:41; only docs changed since 98d2a6f). The probe stack was recreated from empty volumes and seeded with the spec's org: 100 published events, 10,000 tickets and 5,000 ledger entries, plus 20 small orgs. Each route ran alone at 50 clients: a 10 s ramp, then 60 s, closed loop with no think time; list routes at their default `limit`. Lapsed pending orders before every run: 0.

| Route (spec) | Id | p50 | p95 | p99 | Requests | Failures (5xx or no answer) | Machine load average at 40 s |
|---|---|---|---|---|---|---|---|
| Public event list | P1 | 15 ms | 25 ms | 31 ms | 207,469 | 0 | 4.21 |
| Public event detail | P2 | 9 ms | 15 ms | 21 ms | 339,420 | 0 | 7.38 |
| Order detail (buyer) | P3 | 10 ms | 16 ms | 20 ms | 316,841 | 0 | 8.94 |
| The org's order list | P4 | 17 ms | 26 ms | 33 ms | 183,919 | 0 | 9.36 |
| Attendee list | P5 | 15 ms | 22 ms | 28 ms | 215,171 | 0 | 7.82 |
| Ledger with summary | P6 | 12 ms | 18 ms | 23 ms | 265,399 | 0 | 8.75 |
| Order creation (fresh keys, spread over the 100 events) | P7 | 20 ms | 29 ms | 46 ms | 154,821 | 0 | 8.78 |

Every route is far under the spec's 500 ms p95, with no 5xx. The single non-2xx counted on P3 to P7 is each script's own setup probe, which calls the route once without a token to check it exists (a 401 by design); every measured request answered 200 or 201. Per-route docker stats are below.

Stack: probe copy of the app at `b8cb643`, http://localhost:8186, settings: defaults. k6 runs in the grafana/k6 image through host.docker.internal; the C scripts run on the host with Node v24.20.0.
Data: the seeded org (100 published events, 10,000 tickets, 5,000 ledger entries) plus 20 small orgs, and whatever earlier scenarios added.
Note: seven routes the spec's latency rule names, on the final application revision: stack recreated from empty volumes at main, the spec's seeded org (100 events, 10,000 tickets, 5,000 ledger entries), 50 clients, 10 s ramp then 60 s per route; another tester may send modest black-box traffic to this stack

Seed: made: 1 org (100 published events, 10000 tickets, 5000 payment entries, gross 60000000 cents), 20 small orgs with 3 events each, 102 users

| Scenario | Result | Numbers |
|---|---|---|
| P1 | pass | p50 15 / p95 25 / p99 31 ms; 207469 requests, 0 5xx, 0 non-2xx |
| P2 | pass | p50 9 / p95 15 / p99 21 ms; 339420 requests, 0 5xx, 0 non-2xx |
| P3 | pass | p50 10 / p95 16 / p99 20 ms; 316841 requests, 0 5xx, 1 non-2xx |
| P4 | pass | p50 17 / p95 26 / p99 33 ms; 183919 requests, 0 5xx, 1 non-2xx |
| P5 | pass | p50 15 / p95 22 / p99 28 ms; 215171 requests, 0 5xx, 1 non-2xx |
| P6 | pass | p50 12 / p95 18 / p99 23 ms; 265399 requests, 0 5xx, 1 non-2xx |
| P7 | pass | p50 20 / p95 29 / p99 46 ms; 154821 requests, 0 5xx, 1 non-2xx |

## Details

### P1: pass

- {scenario:main}: p50 15, p95 25, p99 31, max 212 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 98.18% mem 179.7MiB / 15.66GiB; gatehouse-probe-db-1 cpu 42.26% mem 108.9MiB / 15.66GiB; other containers: 29, total cpu 51%; machine load average 4.21 3.77 4.83
- lapsed pending orders on the stack before the run: 0

### P2: pass

- {scenario:main}: p50 9, p95 15, p99 21, max 100 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 107.96% mem 179.8MiB / 15.66GiB; gatehouse-probe-db-1 cpu 315.15% mem 115MiB / 15.66GiB; other containers: 29, total cpu 92%; machine load average 7.38 4.76 5.11
- lapsed pending orders on the stack before the run: 0

### P3: pass

- {scenario:main}: p50 10, p95 16, p99 20, max 211 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 107.01% mem 181.2MiB / 15.66GiB; gatehouse-probe-db-1 cpu 534.54% mem 124.1MiB / 15.66GiB; other containers: 29, total cpu 88%; machine load average 8.94 5.76 5.46
- lapsed pending orders on the stack before the run: 0

### P4: pass

- {scenario:main}: p50 17, p95 26, p99 33, max 112 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 110.65% mem 181.9MiB / 15.66GiB; gatehouse-probe-db-1 cpu 358.95% mem 129.3MiB / 15.66GiB; other containers: 29, total cpu 110%; machine load average 9.36 6.62 5.81
- lapsed pending orders on the stack before the run: 0

### P5: pass

- {scenario:main}: p50 15, p95 22, p99 28, max 87 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 112.25% mem 181.9MiB / 15.66GiB; gatehouse-probe-db-1 cpu 237.51% mem 125.9MiB / 15.66GiB; other containers: 29, total cpu 80%; machine load average 7.82 6.72 5.91
- lapsed pending orders on the stack before the run: 0

### P6: pass

- {scenario:main}: p50 12, p95 18, p99 23, max 266 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 105.66% mem 184.9MiB / 15.66GiB; gatehouse-probe-db-1 cpu 545.71% mem 128.4MiB / 15.66GiB; other containers: 29, total cpu 80%; machine load average 8.75 7.21 6.16
- lapsed pending orders on the stack before the run: 0

### P7: pass

- {scenario:main}: p50 20, p95 29, p99 46, max 281 ms
- k6 exit code 0 (99 means a threshold failed)
- docker stats at 40 s: gatehouse-probe-api-1 cpu 88.02% mem 205MiB / 15.66GiB; gatehouse-probe-db-1 cpu 272.76% mem 246.4MiB / 15.66GiB; other containers: 29, total cpu 67%; machine load average 8.78 7.60 6.40
- lapsed pending orders on the stack before the run: 0
