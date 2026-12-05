# Order recovery across real database restarts, commit b8cb643

Run 2026-12-05 21:42 to 21:46 UTC (16:42 to 16:46 EST) on the perf worktree's own stack (port 8196), rebuilt from empty volumes at `b8cb643`, default settings (600 s hold). No code was changed for this. Machine load average 4 to 10 during the runs.

Asked for by an outside review: does an order that was answered survive a database restart, clean or hard, with its idempotency record, and does a retry of its key return it and never make a second one.

## Method

Each run starts a new event with one ticket type (100,000 units, 2,500 cents) and 20 buyers. Each buyer creates orders without pause, every request with its own new `Idempotency-Key` and a quantity of 1, 2 or 3. Every request is recorded: key, body, status, order id, total. Four seconds in, the database is stopped one of two ways:

- **clean**: `docker compose restart db`
- **hard**: `docker compose kill -s SIGKILL db`, then `docker compose up -d db`

The buyers keep going through the outage and for four seconds after the API answers a database read again. Then everything is read back:

1. For every request answered 201: the idempotency record of that user and key exists, points at the answered order, holds status 201 and the same total; the order row exists with the same total and the units asked for.
2. Every answered key is sent again with the same body: it must return 201 with the same order id and total, and the number of orders of the event must not change.
3. Every request that was not answered 201 is checked for an order that was committed anyway, then sent again with the same key and body.
4. Stock: `held` against the units of the pending orders, `held + sold` against the quantity, `remaining` as the API shows it, keys that point at more than one order, orders with no key.

The database log confirms the hard runs were crashes: seven times "database system was not properly shut down; automatic recovery in progress". The API container was never restarted (restart count 0, same start time throughout).

The script that drove this is not in the repository.

## Results

| Run | Requests | Answered 201 | Answered 201 and missing afterwards (order, key or amounts) | Replays returning the same order | Orders before and after the replays | Held units and pending units | Oversold |
|---|---|---|---|---|---|---|---|
| clean restart | 4,756 | 4,676 | 0 | 4,676 of 4,676 | 4,676 and 4,676 | 9,523 and 9,523 | no |
| hard kill 1 | 4,196 | 3,987 | 0 | 3,987 of 3,987 | 3,987 and 3,987 | 8,376 and 8,376 | no |
| hard kill 2 | 3,229 | 3,004 | 0 | 3,004 of 3,004 | 3,004 and 3,004 | 6,430 and 6,430 | no |
| hard kill 3 | 3,416 | 3,196 | 0 | 3,196 of 3,196 | 3,196 and 3,196 | 6,842 and 6,842 | no |
| hard kill 4 | 3,241 | 3,001 | 0 | 3,001 of 3,001 | 3,001 and 3,001 | 6,556 and 6,556 | no |
| hard kill 5 | 3,306 | 3,097 | 0 | 3,097 of 3,097 | 3,097 and 3,097 | 6,583 and 6,583 | no |
| hard kill 6 | 3,859 | 3,669 | 0 | 3,669 of 3,669 | 3,669 and 3,669 | 7,661 and 7,661 | no |
| hard kill 7 | 3,398 | 3,158 | 0 | 3,158 of 3,158 | 3,158 and 3,158 | 6,801 and 6,801 | no |

In every run: no key pointed at more than one order, no order was without a key, and `remaining` as the API shows it equalled the quantity minus `held` and `sold`.

### Answers during the outage window

The window runs from the start of the restart or kill command to three seconds after the API answered a database read again.

| Run | API answering again after | 201 | 500 `internal_error` | 503 | No answer |
|---|---|---|---|---|---|
| clean restart | 0.7 s | 1,825 | 80 | 0 | 0 |
| hard kill 1 | 1.5 s | 1,662 | 209 | 0 | 0 |
| hard kill 2 | 1.4 s | 1,153 | 225 | 0 | 0 |
| hard kill 3 | 1.4 s | 1,264 | 220 | 0 | 0 |
| hard kill 4 | 1.4 s | 1,188 | 240 | 0 | 0 |
| hard kill 5 | 1.5 s | 1,280 | 209 | 0 | 0 |
| hard kill 6 | 1.4 s | 1,648 | 190 | 0 | 0 |
| hard kill 7 | 1.4 s | 1,201 | 240 | 0 | 0 |

Every request that was answered 500 had left no order behind (0 committed anyway, in every run). Sent again with the same key and body, each of them created its order: 80, 209, 225, 220, 240, 209, 190 and 240 orders, and the event's order count afterwards was exactly the earlier count plus those.

## The window between commit and flush

An order creation commits without waiting for the disk and waits for the disk before it answers (E11). The window in question is a request that has committed and is still waiting when the database dies.

- **It cannot be placed from outside.** The kill lands when it lands; with 20 buyers on one ticket type a request spends a few milliseconds of each cycle in that wait.
- **Measured, runs 4 to 7** (the first three runs did not record this): the 20 requests in flight when the database went down. In run 4 all 20 were answered 500 within 113 ms and none left an order. In runs 5 and 6, 19 were answered 500 and one was answered 201 after 1,482 ms and 1,104 ms, and that order exists with its key. In run 7, 19 were answered 500 and one 201 after 227 ms, whose order exists.
- **Inferred, not measured:** the two late 201s of runs 5 and 6 are what the repeated wait looks like from outside. The request had committed, its wait failed with the connection, the wait was repeated on a fresh connection once the database was back, the order and its key were read back there, and only then was it answered. The API does not log which path a request took, so this is read from the timing alone.
- **Not observed:** an order that committed and was then discarded by recovery. In that case the request must answer 503 and leave the key usable. No 503 was seen in seven hard kills, so that branch was not exercised against a real crash.

## What this run does and does not establish

Established against a real PostgreSQL, clean restart once and crash recovery seven times: no order that was answered 201 was lost or changed; every answered key replays its own order and never creates a second; unanswered requests left nothing behind and their keys stayed usable; stock equalled the pending orders and was never oversold.

The remaining boundary: the branch "committed, then lost in recovery, so answer 503" is covered only by the unit tests with a recording connection (`tests/regression/orders-commit-flush.test.mjs`), not by a real crash. Hitting it deliberately needs a way to stop the database between a chosen request's COMMIT and its wait, which this run did not have.
