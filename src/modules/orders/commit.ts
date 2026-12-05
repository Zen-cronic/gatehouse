import type { SqlQuery, TransactionOptions } from '../../db/transaction';

/**
 * How the order-creating transaction ends (E11; the steps are in
 * src/db/transaction.ts). The ticket type row lock is where orders for one
 * ticket type queue. 'after-commit' frees it at COMMIT without waiting for
 * the disk and waits for the disk right after, before `createOrder`
 * returns, so the answer (a new order or a stored replay) is never sent for
 * something that is not on disk. No other transaction ends this way.
 *
 * It lives in a file of its own, with no imports at run time, so that the
 * regression test runs the very options checkout passes through the very
 * function that is `withTransaction`.
 */
export const ORDER_CREATION_COMMIT: TransactionOptions = { flush: 'after-commit' };

/** The stored answer of an order creation is found again by these. */
export interface OrderKey {
  userId: string;
  key: string;
}

/** Finds the idempotency key with its stored answer and the order that answer is for. */
export const ORDER_SURVIVED_SQL = `SELECT 1
   FROM idempotency_keys k
   JOIN orders o ON o.id = k.resource_id
  WHERE k.user_id = $1 AND k.operation = 'order' AND k.key = $2
    AND k.response_status IS NOT NULL AND k.resource_id = $3`;

/**
 * True when the exact order an order creation answered with, and the key
 * that stores that answer, are in the database. Asked after the wait for
 * the disk had to be repeated on a fresh connection: if the database
 * crashed after the COMMIT and recovered without the order, the order and
 * its key are both gone, this is false, and the creation is answered 503,
 * not 201. The key went with the order, so the buyer can use it again.
 * `result` is what `createOrder` is about to return.
 */
export async function orderSurvived(query: SqlQuery, scope: OrderKey, result: unknown): Promise<boolean> {
  const body = (result as { body?: { order?: { id?: unknown } } } | null | undefined)?.body;
  const orderId = body?.order?.id;
  if (typeof orderId !== 'string') return false;
  const found = (await query(ORDER_SURVIVED_SQL, [scope.userId, scope.key, orderId])) as { rows?: unknown[] } | null;
  return (found?.rows?.length ?? 0) === 1;
}

/** `ORDER_CREATION_COMMIT` with the read-back for this request's order and key. */
export function orderCreationCommit(scope: OrderKey): TransactionOptions {
  return { ...ORDER_CREATION_COMMIT, survived: (query, result) => orderSurvived(query, scope, result) };
}
