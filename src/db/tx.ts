import { getPool, Tx } from './pool';
import { pgErrorCode, runTransaction } from './transaction';
import type { TransactionOptions } from './transaction';

export { pgErrorCode } from './transaction';
export type { FlushMode, TransactionOptions } from './transaction';

/** True for a unique violation, optionally on one named constraint or index. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (pgErrorCode(err) !== '23505') return false;
  return constraint === undefined || (err as { constraint?: string }).constraint === constraint;
}

/**
 * Runs `fn` in one database transaction and commits when it returns.
 * Any throw rolls everything back. A deadlock (40P01) or a serialization
 * failure (40001) rolls back and runs `fn` again from the start, so `fn`
 * must only touch the database: no HTTP calls, no in-memory side effects.
 *
 * The steps, and what `options.flush` changes about when the transaction
 * waits for the disk, are in transaction.ts.
 */
export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>, options: TransactionOptions = {}): Promise<T> {
  return runTransaction(
    () => getPool().connect(),
    (client) => fn(new Tx(client)),
    options,
  );
}
