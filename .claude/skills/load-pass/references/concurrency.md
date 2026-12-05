# Correctness under concurrency

What breaks when requests overlap, how to test it, and the usual fix.

## Lost updates and read-modify-write races

- **Symptom:** a counter, balance or stock level ends lower or higher than the number of successful requests implies.
- **Test:** fire N concurrent increments (the k6 `burst` scenario, or `Promise.all` / `asyncio.gather` in a test), then assert the final value equals the start plus N successes.
- **Fix:** do the change in one statement (`UPDATE ... SET stock = stock - 1 WHERE id = $1 AND stock > 0`), use row locks (`SELECT ... FOR UPDATE`) inside a transaction, or optimistic concurrency with a version column and a retry.

## Transactions

- Multi-step writes (create order, reserve stock, charge) run in one transaction or a saga with compensation. A failure halfway leaves no partial state.
- Keep transactions short: no network calls (payment APIs, email) inside a database transaction. Use an outbox table for side effects.
- Know the isolation level. Postgres defaults to READ COMMITTED: two transactions can both read "1 left" and both sell it unless the write is guarded.
- Test: kill or fail the second step and assert nothing from the first step remains.

## Unique constraints

- Business uniqueness (one account per email, one vote per user per poll) is enforced by a database unique index, not only by a "check then insert" in code. Two concurrent inserts both pass the check.
- Handle the unique-violation error and map it to 409 (or return the existing row for an idempotent create).
- Test: two concurrent creates with the same key give exactly one row and one success.

## Idempotency keys

- Write endpoints that clients may retry (payments, orders, webhooks) accept an `Idempotency-Key` header or a natural key.
- Store the key with the request hash and the response, under a unique index, in the same transaction as the effect.
- Same key and same body returns the stored response. Same key and a different body returns 422 (or 409). A concurrent duplicate waits or returns 409, never runs twice.
- Webhook consumers dedupe on the provider's event id.
- Test: the k6 `burst` scenario with one key across all virtual users, then assert one effect.

## Connection pools

- Pool size per process times the number of processes stays under the database's connection limit, with headroom for migrations and admin.
- Serverless and many-worker setups need a pooler (PgBouncer, a managed proxy) or a small per-instance pool.
- Every connection is released on error (use the driver's transaction helper or `try/finally`).
- Watch pool wait time under load. Rising wait with idle CPU means pool starvation or long transactions.
- Node: one pool per process, created once, not per request. Python: one engine per process. With async drivers, do not share a connection across tasks.

## Other overlap bugs

- Background jobs picked up twice: claim with `UPDATE ... WHERE status = 'queued' ... RETURNING` or `SKIP LOCKED`.
- Caches: a stampede on expiry (use a lock or stale-while-revalidate), and stale reads after a write.
- Files and uploads: two writers to the same path. Use unique names and atomic renames.
- Time: ordering by timestamp with ties. Use a sequence or a tiebreaker column.
