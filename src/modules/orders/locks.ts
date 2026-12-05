import type { Tx } from '../../db/pool';
import type { EventStatus, TicketTypeRow } from '../../shared/rows';

// Lock order. Every transaction that changes orders or stock takes its row
// locks in this order, so two of them can never wait on each other:
//
//   1. the idempotency key (order creation, refunds)
//   2. the event: its place in line,    queueOnEvent (inside lockEvent)
//      then the row, shared             lockEvent
//   3. ticket type rows, ascending id   lockTicketTypes
//      then at most one promo code row, when the order names a code
//      (lockPromoCode in src/modules/promo/redeem.ts)
//   4. the order row                    lockOrder
//   5. waitlist entries, tickets
//
// The shared lock on the event makes an order transaction and an event
// cancellation (which updates the event row) run one after the other: a
// cancellation never misses an order that is being created or paid, and no
// order or promotion slips in behind it.
//
// A row lock alone is not enough for that. PostgreSQL lets a new shared row
// lock join the ones already held even while an exclusive request waits, so
// under a steady stream of orders the shared locks overlap without a gap and
// a cancellation would wait until its statement timed out. `queueOnEvent`
// therefore comes first: an advisory lock per event, which is granted in
// arrival order. Once a change to the event is waiting, every later order
// waits behind it, and the change waits only for the transactions that were
// already in.

export interface LockedEvent {
  id: string;
  org_id: string;
  status: EventStatus;
  starts_at: Date;
  /** The event's tax rate in basis points. It cannot change while the lock is held. */
  tax_rate_bps: number;
  /** The database clock when the lock statement started, before any wait. */
  now: Date;
}

/**
 * Takes this transaction's place in the line for an event and waits for its
 * turn. 'shared' is for work under the event (orders, payments, refunds,
 * promotions): any number run together. 'exclusive' is for a change to the
 * event itself (cancel, publish, edit): it runs alone. The line is strict
 * first come, first served, so neither side can keep the other waiting for
 * ever. Call it before any row lock; it is released at commit or rollback.
 */
export async function queueOnEvent(tx: Tx, eventId: string, mode: 'shared' | 'exclusive'): Promise<void> {
  const lock = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await tx.query(`SELECT ${lock}(hashtextextended($1, 0))`, [`event:${eventId}`]);
}

/**
 * Waits for a turn on the event (shared) and takes a shared lock on its row.
 * The row is read after the wait, so its status is the current one. Returns
 * null for an unknown id.
 */
export async function lockEvent(tx: Tx, eventId: string): Promise<LockedEvent | null> {
  await queueOnEvent(tx, eventId, 'shared');
  return tx.maybeOne<LockedEvent>(
    `SELECT id, org_id, status, starts_at, tax_rate_bps, statement_timestamp() AS now
       FROM events
      WHERE id = $1
        FOR SHARE`,
    [eventId],
  );
}

/**
 * Locks the given ticket types in ascending id order and returns their rows
 * in that order. With `eventId`, only ticket types of that event are found.
 */
export async function lockTicketTypes(tx: Tx, ticketTypeIds: readonly string[], eventId?: string): Promise<TicketTypeRow[]> {
  if (ticketTypeIds.length === 0) return [];
  return tx.rows<TicketTypeRow>(
    `SELECT *
       FROM ticket_types
      WHERE id = ANY ($1::uuid[]) AND ($2::uuid IS NULL OR event_id = $2)
      ORDER BY id
        FOR UPDATE`,
    [ticketTypeIds, eventId ?? null],
  );
}

/**
 * The database clock now. Read it after the ticket type locks are held, so
 * that a decision about time (the sales window) is made at the moment the
 * stock is this transaction's to take, not when it started to wait.
 */
export async function clockAfterLocks(tx: Tx): Promise<Date> {
  const row = await tx.one<{ now: Date }>('SELECT statement_timestamp() AS now');
  return row.now;
}

/** Locks every ticket type of an event, in ascending id order. */
export async function lockEventTicketTypes(tx: Tx, eventId: string): Promise<TicketTypeRow[]> {
  return tx.rows<TicketTypeRow>('SELECT * FROM ticket_types WHERE event_id = $1 ORDER BY id FOR UPDATE', [eventId]);
}

/**
 * True while a ticket type is on sale (D20): from `sales_start` (inclusive)
 * to the earlier of `sales_end` and the event start (exclusive), on a
 * published event.
 */
export function salesOpen(
  ticketType: Pick<TicketTypeRow, 'sales_start' | 'sales_end'>,
  event: Pick<LockedEvent, 'status' | 'starts_at'>,
  now: Date,
): boolean {
  if (event.status !== 'published') return false;
  const at = now.getTime();
  if (ticketType.sales_start && at < ticketType.sales_start.getTime()) return false;
  if (at >= event.starts_at.getTime()) return false;
  if (ticketType.sales_end && at >= ticketType.sales_end.getTime()) return false;
  return true;
}

export interface OrderLine {
  ticket_type_id: string;
  quantity: number;
}

/** The lines of an order, by ticket type id. They never change once the order exists. */
export async function readOrderLines(tx: Tx, orderId: string): Promise<OrderLine[]> {
  return tx.rows<OrderLine>(
    'SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1 ORDER BY ticket_type_id',
    [orderId],
  );
}
