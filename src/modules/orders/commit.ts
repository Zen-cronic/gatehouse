import type { TransactionOptions } from '../../db/transaction';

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
