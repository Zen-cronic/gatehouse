import type { PoolClient } from 'pg';
import { getPool, Tx } from './pool';
import { pgErrorCode, transactionRunner } from './transaction';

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
 * Steps registered with `tx.beforeCommit` run after `fn`, right before
 * COMMIT.
 *
 * The steps, and what `options.flush` changes about when the transaction
 * waits for the disk, are in transaction.ts. This is `transactionRunner`
 * bound to the pool and nothing more, so what a caller passes as options
 * is what the steps receive.
 */
export const withTransaction = transactionRunner(
  (): Promise<PoolClient> => getPool().connect(),
  (client: PoolClient) => new Tx(client),
  (tx: Tx) => tx.runBeforeCommit(),
);
