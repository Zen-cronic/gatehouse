import type { Tx } from '../../db/pool';
import type { OrderRow } from '../../shared/rows';

/**
 * Writes the one `payment` entry of an order, for the order's total: prices
 * after the discount, plus fees and tax. The entry also keeps how much of
 * that total is fees and how much is tax, which the ledger summary adds up.
 * A free order writes none (D24). The unique index on `ledger_entries`
 * refuses a second payment for the same order even if a caller got it wrong.
 */
export async function recordPayment(
  tx: Tx,
  order: Pick<OrderRow, 'id' | 'org_id' | 'total_cents' | 'fees_cents' | 'tax_cents'>,
): Promise<void> {
  if (order.total_cents <= 0) return;
  await tx.query(
    `INSERT INTO ledger_entries (org_id, order_id, type, amount_cents, fees_cents, tax_cents)
     VALUES ($1, $2, 'payment', $3, $4, $5)`,
    [order.org_id, order.id, order.total_cents, order.fees_cents, order.tax_cents],
  );
}
