import type { Tx } from '../db/pool';

// The stock seam. Stock for a ticket type is two counters on its row:
//   held  units reserved by pending orders
//   sold  units with a live ticket (valid or checked in), comps included
// remaining = quantity - held - sold, and the database CHECK
// `ticket_types_stock_check` refuses any change that would oversell.
//
// Every function here is one UPDATE that locks the ticket type row until the
// caller's transaction ends. A transaction that touches several ticket types
// must do so in ascending id order (sort the ids first) so that two
// transactions can never wait on each other.

/**
 * Called after stock for a ticket type became available. It must offer the
 * free units to the waitlist (first come, first served) inside the same
 * transaction, and do nothing when the waitlist is empty or sales are closed.
 */
export type WaitlistPromoter = (tx: Tx, ticketTypeId: string) => Promise<void>;

let promoter: WaitlistPromoter = async () => undefined;

/** The orders module registers the real promotion here at startup. The default does nothing. */
export function setWaitlistPromoter(fn: WaitlistPromoter): void {
  promoter = fn;
}

/**
 * Reserves `units` if that many remain. Returns false, changing nothing,
 * when they do not (the caller answers 409 `sold_out`).
 *   into 'held'  a pending order's hold
 *   into 'sold'  tickets issued at once (a free order, a CSV import)
 */
export async function reserveStock(
  tx: Tx,
  ticketTypeId: string,
  units: number,
  into: 'held' | 'sold',
): Promise<boolean> {
  const column = into === 'held' ? 'held' : 'sold';
  const result = await tx.query(
    `UPDATE ticket_types
        SET ${column} = ${column} + $2
      WHERE id = $1 AND quantity - held - sold >= $2`,
    [ticketTypeId, units],
  );
  return result.rowCount === 1;
}

/** Moves `units` from held to sold when a pending order is paid. */
export async function commitHeldStock(tx: Tx, ticketTypeId: string, units: number): Promise<void> {
  await tx.query('UPDATE ticket_types SET held = held - $2, sold = sold + $2 WHERE id = $1', [ticketTypeId, units]);
}

export interface ReleaseStock {
  ticketTypeId: string;
  units: number;
  /** 'held' for a cancelled or expired pending order, 'sold' for a refunded or voided ticket. */
  from: 'held' | 'sold';
  /** Pass false to skip the waitlist (an event cancellation clears it instead). Default true. */
  promote?: boolean;
}

/**
 * The one place stock is given back. Lowers the counter, then offers the
 * freed units to the waitlist through the registered promoter, all inside
 * the caller's transaction. Used by order cancel, order expiry, refunds and
 * event cancellation.
 */
export async function releaseStock(tx: Tx, release: ReleaseStock): Promise<void> {
  if (release.units <= 0) return;
  const column = release.from === 'held' ? 'held' : 'sold';
  await tx.query(`UPDATE ticket_types SET ${column} = ${column} - $2 WHERE id = $1`, [
    release.ticketTypeId,
    release.units,
  ]);
  if (release.promote !== false) {
    await promoter(tx, release.ticketTypeId);
  }
}

/**
 * Call after raising a ticket type's quantity, in the same transaction, so
 * the new units go to the waitlist first like any other release (D34).
 */
export async function stockIncreased(tx: Tx, ticketTypeId: string): Promise<void> {
  await promoter(tx, ticketTypeId);
}
