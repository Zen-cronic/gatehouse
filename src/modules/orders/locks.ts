import type { Tx } from '../../db/pool';
import type { EventStatus, TicketTypeRow } from '../../shared/rows';

// Lock order. Every transaction that changes orders or stock takes its row
// locks in this order, so two of them can never wait on each other:
//
//   1. the idempotency key (order creation, refunds)
//   2. the event row, shared            lockEvent
//   3. ticket type rows, ascending id   lockTicketTypes
//   4. the order row                    lockOrder
//   5. waitlist entries, tickets
//
// The shared lock on the event makes an order transaction and an event
// cancellation (which updates the event row) run one after the other: a
// cancellation never misses an order that is being created or paid, and no
// order or promotion slips in behind it.

export interface LockedEvent {
  id: string;
  org_id: string;
  status: EventStatus;
  starts_at: Date;
  /** The database clock when the lock statement started, before any wait. */
  now: Date;
}

/** Takes a shared lock on the event row. Returns null for an unknown id. */
export async function lockEvent(tx: Tx, eventId: string): Promise<LockedEvent | null> {
  return tx.maybeOne<LockedEvent>(
    `SELECT id, org_id, status, starts_at, statement_timestamp() AS now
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
