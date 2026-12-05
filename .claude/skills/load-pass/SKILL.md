---
name: load-pass
description: Load-test an HTTP service with a k6 script and check correctness under concurrency (races, transactions, unique constraints, idempotency keys and connection pools), not only latency. Use at the checks step of feature-to-merge for endpoints that write data or take traffic, before a launch, when the user asks about performance, throughput or "can it handle N users", or after a bug that only shows under load.
---

# Load pass

Two questions: does it stay fast enough, and does it stay correct when many requests arrive at once. The second matters more and is usually skipped.

## Rules that always hold

- **Never load-test production or a shared environment** without the human's explicit approval and a time window. Default target: a local or disposable environment (the `compose-check` stack works well).
- **Correctness is checked by reading the data after the run,** not only by status codes. A 200 on every request with a lost update is a failure.
- **Thresholds are written before the run** (in the script), so a pass or fail is not decided after seeing the numbers.
- **Never use real user data or real payment credentials** in a load script. Use generated data and test keys from the environment.
- Report the environment (machine, database, data size) next to every number. A number without its conditions is not evidence.

## 1. Plan

For each endpoint under test write: the expected peak (requests per second or virtual users), the latency target (p95 and p99), the error budget, and the correctness invariants that must hold after the run. Invariants come from `references/concurrency.md`. Typical ones: total stock never negative. One order per idempotency key. A counter equals the number of successful increments. No duplicate rows for a unique business key.

## 2. Script

Copy `assets/k6-template.js` (also at `scripts/k6-template.js` in this repo) and fill in the base URL, auth, request body and thresholds. It ships with four scenarios: a smoke run, a ramping load, a "same key at once" burst that fires concurrent identical requests to test idempotency and unique constraints, and an oversell run where more users than there is capacity claim at once. `setup()` creates the users and the limited resource through the API before the run, and `teardown()` reads the data back and counts each broken invariant in `invariant_failures`, whose threshold is `count==0`, so the read-back check of step 3 is part of the pass or fail. When the project must be written from scratch (a rule that all project code is written for it), treat the template as a reference: read it, then write the project's own file. Do not copy it.

```bash
k6 run -e BASE_URL=http://localhost:8080 -e API_TOKEN="$API_TOKEN" load/orders.k6.js
k6 run --scenario burst ...    # one scenario only, when the script supports it
```

Install: `brew install k6` (docs: https://grafana.com/docs/k6/latest/set-up/install-k6/). Or run the official image with no install, the script on stdin: `docker run --rm -i --network host grafana/k6 run -e BASE_URL=http://localhost:8080 - < load/orders.k6.js`. `--network host` reaches a port published on the host on Linux and in recent Docker Desktop and OrbStack; where it does not, use `BASE_URL=http://host.docker.internal:8080`. Run: https://grafana.com/docs/k6/latest/get-started/running-k6/.

## 3. Check correctness after the run

Query the database (or the API's read endpoints) and assert each invariant. Write the check as a small script or test so it can be re-run: counts, sums, duplicates by business key, orphan rows, stuck states. Record the queries in the report.

## 4. Read the server side

During the run, watch: database connection pool usage and wait time, slow query log, lock waits and deadlocks, memory and event-loop lag (Node) or worker saturation (Python), and error logs. A p95 jump with a full pool means the pool size or a long transaction, not the code path.

## 5. Report

A table per endpoint: target vs observed (RPS, p95, p99, error rate), thresholds pass or fail, invariants pass or fail with the query, and the environment. Then the top issues with `path:line` and a proposed fix. Fixes for races get a regression test (a concurrent test in the project's framework) through `spec-to-tests`.
