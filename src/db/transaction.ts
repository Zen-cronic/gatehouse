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
  /**
   * Only with 'after-commit', and only asked when the wait for the disk had
   * to be repeated on a fresh connection. A wait that succeeds there does
   * not prove the transaction is on disk: if the database crashed after the
   * COMMIT and before the first wait, recovery has discarded the
   * transaction, and the wait on the new connection succeeds all the same.
   * So after that wait, on the same connection, this is called with the
   * transaction's result and must return true only if what the transaction
   * wrote is still there. False means it was lost: the caller is told the
   * outcome is not confirmed (`DurabilityNotConfirmed`) and never gets the
   * result.
   */
  survived?: (query: SqlQuery, result: unknown) => Promise<boolean>;
}

/** Runs one statement on the connection a check was handed. */
export type SqlQuery = (text: string, params?: unknown[]) => Promise<unknown>;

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
  query(text: string, params?: unknown[]): Promise<unknown>;
  /** Gives the connection back; `true` discards it instead of reusing it. */
  release(discard?: boolean): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Thrown when a transaction is committed but no attempt to wait for it to
 * reach the disk succeeded: the database cannot say whether the commit is
 * durable yet. The work is done and must not be run again. The caller
 * answers "try again later" (503), never "failed" (500): a client that
 * repeats the request with its idempotency key gets the stored answer once
 * the database is healthy.
 */
export class DurabilityNotConfirmed extends Error {
  /** `cause` is the last failure of the wait. */
  constructor(cause: unknown) {
    super('The transaction is committed, but its arrival on disk could not be confirmed', { cause });
    this.name = 'DurabilityNotConfirmed';
  }
}

/** Fresh connections tried, one after another, when the wait on the transaction's own connection failed. */
export const FLUSH_RETRIES = 3;
/** No new try is started this long after the first failure: the length of one statement timeout. */
export const FLUSH_RETRY_WINDOW_MS = 20_000;
const FLUSH_RETRY_PAUSES_MS = [50, 250, 1000];

/**
 * The wait for the disk failed on the connection that committed (the
 * statement was cancelled, the connection was lost). A wait on any other
 * connection does the same job, because it waits for everything written to
 * the log before it. So it is tried again on fresh connections from the
 * pool, a bounded number of times; the first that succeeds is enough.
 */
async function confirmOnDisk<C extends TransactionClient>(
  connect: () => Promise<C>,
  firstFailure: unknown,
  pause: (ms: number) => Promise<void>,
  survived: TransactionOptions['survived'],
  result: unknown,
): Promise<void> {
  const giveUpAt = Date.now() + FLUSH_RETRY_WINDOW_MS;
  let last = firstFailure;
  for (let attempt = 0; attempt < FLUSH_RETRIES && Date.now() < giveUpAt; attempt += 1) {
    await pause(FLUSH_RETRY_PAUSES_MS[attempt] ?? 1000);
    let fresh: C;
    try {
      fresh = await connect();
    } catch (err) {
      last = err;
      continue;
    }
    let stillThere: boolean;
    try {
      await fresh.query(FLUSH_SQL);
      // The wait succeeded, which says the log is on disk now. It does not
      // say the transaction is in it: a crash and recovery in between would
      // have discarded it. Read back, here, what the transaction wrote.
      stillThere = survived ? await survived((text, params) => fresh.query(text, params), result) : true;
      fresh.release(false);
    } catch (err) {
      last = err;
      fresh.release(true);
      continue;
    }
    if (stillThere) return;
    // Lost in a recovery. No further try can bring it back.
    throw new DurabilityNotConfirmed(new Error('The committed transaction is not in the database any more'));
  }
  throw new DurabilityNotConfirmed(last);
}

/**
 * Runs `run` in one database transaction on a connection from `connect`
 * and commits when it returns. Any throw rolls everything back. A deadlock
 * (40P01) or a serialization failure (40001) rolls back and runs `run`
 * again from the start, so `run` must only touch the database.
 *
 * With `flush: 'after-commit'` the commit does not wait for the disk; the
 * wait happens right after it, on the same connection, and the result is
 * returned only when it is over. If that wait fails (the statement is
 * cancelled, the connection is lost), the connection is discarded and the
 * wait is tried again on fresh connections (`confirmOnDisk`); when one
 * succeeds, and `options.survived` confirms on that connection that what
 * the transaction wrote is still there, the result is returned as if
 * nothing had happened. Otherwise this throws `DurabilityNotConfirmed`: the caller must not
 * report success for something that may not be on disk, and must not
 * report failure for work that is done. `run` is never run again after its
 * COMMIT succeeded, so the work cannot be done twice.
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
    let result: T | undefined;
    let waitFailure: { error: unknown } | undefined;
    try {
      await client.query(begin);
      result = await run(client);
      await client.query('COMMIT');
      committed = true;
      if (options.flush === 'after-commit') {
        try {
          await client.query(FLUSH_SQL);
        } catch (err) {
          // The transaction is committed; only the wait for the disk failed.
          // This connection is in an unknown state: it is not reused.
          waitFailure = { error: err };
          discard = true;
        }
      }
    } catch (err) {
      failure = err;
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
    } finally {
      client.release(discard);
    }
    if (committed) {
      // Nothing after a COMMIT that succeeded may fail the caller for the
      // wait alone: the work is done and must not be answered as an error.
      if (waitFailure) await confirmOnDisk(connect, waitFailure.error, pause, options.survived, result);
      return result as T;
    }
    const code = pgErrorCode(failure);
    if (code !== undefined && RETRYABLE.has(code) && attempt < maxAttempts) {
      await pause(5 * attempt + Math.random() * 20 * attempt);
      continue;
    }
    throw failure;
  }
}

/**
 * Binds the steps to a source of connections. The result is the
 * `withTransaction` every module calls (tx.ts binds it to the pool), so the
 * options a caller passes reach `runTransaction` through this function and
 * nothing else.
 *
 * `wrap` turns a connection into the handle the callback receives, and
 * `beforeCommit` runs the steps the callback registered on that handle,
 * after it has returned and right before COMMIT.
 */
export function transactionRunner<C extends TransactionClient, X>(
  connect: () => Promise<C>,
  wrap: (client: C) => X,
  beforeCommit: (handle: X) => Promise<void>,
): <T>(fn: (handle: X) => Promise<T>, options?: TransactionOptions) => Promise<T> {
  return function withTransaction<T>(fn: (handle: X) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
    return runTransaction(
      connect,
      async (client) => {
        const handle = wrap(client);
        const result = await fn(handle);
        await beforeCommit(handle);
        return result;
      },
      options,
    );
  };
}
