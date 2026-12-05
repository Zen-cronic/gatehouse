// The steps of one database transaction: begin, run, commit, and when to
// wait for the disk (E11 in DECISIONS.md). This file has no imports at run
// time, so every path through it is tested with a recording connection
// (tests/regression/orders-commit-flush.test.mjs). `withTransaction` in
// tx.ts binds it to the pool.
//
// 'at-commit' is every transaction's way unless it asks otherwise: COMMIT
// returns once the transaction's part of the write-ahead log is on disk, and
// the transaction's row locks are held until then.
//
// 'after-commit' is for a transaction whose row lock is a queue. Order
// creation holds the ticket type's row lock, and orders for one ticket type
// run one after another under it. With 'after-commit' the transaction
// commits without waiting for the disk, which frees the lock for the next
// in line at once, and then waits for the disk before it returns. The
// caller is answered only after that wait, so nothing a client was told can
// be lost in a crash. What changes is that the lock no longer waits for the
// disk, and the transactions that queued on it share one write.

/** When a transaction waits for the write-ahead log to reach the disk. */
export type FlushMode = 'at-commit' | 'after-commit';

export interface TransactionOptions {
  /** Total tries when the database reports a deadlock or a serialization failure. Default 6. */
  maxAttempts?: number;
  isolation?: 'read committed' | 'repeatable read' | 'serializable';
  /**
   * Default 'at-commit'. Pass 'after-commit' only for a transaction whose
   * caller answers a client afterwards and whose row lock other requests
   * queue on; today that is order creation and nothing else. Payments,
   * refunds, cancels, expiry, check-in, transfers and team changes commit
   * the default way.
   */
  flush?: FlushMode;
}

/** Lets the current transaction, and only it, commit without waiting for the disk. `SET LOCAL` ends with the transaction. */
export const RELAX_COMMIT_SQL = 'SET LOCAL synchronous_commit = off';

/**
 * Writes an empty message to the write-ahead log and waits until the log is
 * on disk up to it. The log is one sequence, so that includes every commit
 * made before it, on any connection. The fourth argument is the wait; it
 * exists from PostgreSQL 17. Any database role may call the function.
 */
export const FLUSH_SQL = "SELECT pg_logical_emit_message(false, 'gatehouse', '', true)";

const ISOLATION_SQL = {
  'read committed': 'BEGIN ISOLATION LEVEL READ COMMITTED',
  'repeatable read': 'BEGIN ISOLATION LEVEL REPEATABLE READ',
  serializable: 'BEGIN ISOLATION LEVEL SERIALIZABLE',
} as const;

/** The statement that opens the transaction. For 'after-commit' it also relaxes this transaction's commit, in the same round trip. */
export function beginStatement(options: TransactionOptions = {}): string {
  const begin = options.isolation ? ISOLATION_SQL[options.isolation] : 'BEGIN';
  return options.flush === 'after-commit' ? `${begin}; ${RELAX_COMMIT_SQL}` : begin;
}

const RETRYABLE = new Set(['40P01', '40001']);

export function pgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/** What the steps need from a connection taken from the pool. */
export interface TransactionClient {
  query(text: string): Promise<unknown>;
  /** Gives the connection back; `true` discards it instead of reusing it. */
  release(discard?: boolean): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs `run` in one database transaction on a connection from `connect`
 * and commits when it returns. Any throw rolls everything back. A deadlock
 * (40P01) or a serialization failure (40001) rolls back and runs `run`
 * again from the start, so `run` must only touch the database.
 *
 * With `flush: 'after-commit'` the commit does not wait for the disk; the
 * wait happens right after it, on the same connection, and the result is
 * returned only when it is over. If that wait fails (the connection is
 * lost, the database stops), this throws and the connection is discarded:
 * the caller must not report success for something that may not be on
 * disk. `run` is never run again after its COMMIT succeeded, whatever the
 * failure, so the work cannot be done twice. The transaction itself is
 * committed and normally reaches the disk a moment later; a client that
 * repeats the request with its idempotency key gets the stored answer.
 */
export async function runTransaction<C extends TransactionClient, T>(
  connect: () => Promise<C>,
  run: (client: C) => Promise<T>,
  options: TransactionOptions = {},
  pause: (ms: number) => Promise<void> = sleep,
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 6;
  const begin = beginStatement(options);
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const client = await connect();
    let discard = false;
    let committed = false;
    let failure: unknown;
    try {
      await client.query(begin);
      const result = await run(client);
      await client.query('COMMIT');
      committed = true;
      if (options.flush === 'after-commit') await client.query(FLUSH_SQL);
      return result;
    } catch (err) {
      failure = err;
      if (committed) {
        // The wait for the disk failed. There is nothing to roll back, and
        // the connection is in an unknown state.
        discard = true;
      } else {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
        }
      }
    } finally {
      client.release(discard);
    }
    const code = pgErrorCode(failure);
    if (!committed && code !== undefined && RETRYABLE.has(code) && attempt < maxAttempts) {
      await pause(5 * attempt + Math.random() * 20 * attempt);
      continue;
    }
    throw failure;
  }
}
