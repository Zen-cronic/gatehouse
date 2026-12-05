import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { OrderRow } from '../../shared/rows';
import { releaseStock } from '../../shared/stock';
import { lockEvent, lockEventTicketTypes, lockTicketTypes, readOrderLines } from './locks';
import type { OrderLine } from './locks';
import { transitionOrder } from './state';

// Holds and their release. A pending order holds its units until
// `expires_at`. Past that moment the order is expired for every request
// (D29), whether or not anything has touched the row yet:
//
//   - paying and cancelling compare `expires_at` with the database clock
//     under the order's row lock (`transitionOrder` with hold 'live');
//   - a new order, and anything else that reads stock inside a transaction,
//     first calls `releaseLapsedHolds` for the ticket types it has locked;
//   - the sweeper below expires whatever is left, several times a second.
//
// Stock goes back only through `releaseStock` in src/shared/stock.ts, which
// offers it to the waitlist first.

/** Locks an order row. Take the event and ticket type locks first (see locks.ts). */
export async function lockOrder(tx: Tx, orderId: string): Promise<OrderRow | null> {
  return tx.maybeOne<OrderRow>(
    `SELECT id, seq, user_id, event_id, org_id, status, total_cents,
            expires_at, card_last4, source, paid_at, created_at
       FROM orders
      WHERE id = $1
        FOR UPDATE`,
    [orderId],
  );
}

/** Gives back the held units of an order that has just left `pending` unpaid. */
export async function releaseHeldLines(tx: Tx, lines: readonly OrderLine[]): Promise<void> {
  for (const line of lines) {
    await releaseStock(tx, { ticketTypeId: line.ticket_type_id, units: line.quantity, from: 'held' });
  }
}

/**
 * Expires one order if it is pending and its hold has lapsed, and releases
 * its stock. The caller holds the locks on the event and on every ticket
 * type of the order. Returns true when the order was expired here.
 */
export async function expireLockedOrder(tx: Tx, orderId: string, lines: readonly OrderLine[]): Promise<boolean> {
  const order = await lockOrder(tx, orderId);
  if (!order || order.status !== 'pending') return false;
  const expired = await transitionOrder(tx, { orderId, from: 'pending', to: 'expired', hold: 'lapsed' });
  if (!expired) return false;
  await releaseHeldLines(tx, lines);
  return true;
}

interface LapsedOrder {
  id: string;
  ticket_type_ids: string[];
}

export interface LapsedHoldsResult {
  /** Orders expired by this call. */
  expired: number;
  /**
   * Only with `locked: true`: ticket types that lapsed orders also hold and
   * that the caller had not locked. Those orders were left alone.
   */
  unlockedTicketTypeIds: string[];
}

export interface LapsedHoldsOptions {
  /**
   * Pass true only when the caller has already locked exactly these ticket
   * types (ascending id). The function then takes no ticket type lock itself
   * and reports, instead of releasing, a lapsed order that also holds a
   * ticket type outside the list. A caller that has locked every ticket type
   * of the event never gets such a report: an order holds ticket types of
   * one event only.
   */
  locked?: boolean;
}

/**
 * Pending orders past their hold that hold at least one of the ticket types,
 * oldest first, each with every ticket type it holds.
 */
async function findLapsedOrders(tx: Tx, ticketTypeIds: readonly string[]): Promise<LapsedOrder[]> {
  // The lapsed set is read first, from the small index on pending orders by
  // hold end, and narrowed to the events concerned before any order line is
  // read, so a backlog of lapsed orders elsewhere costs next to nothing.
  return tx.rows<LapsedOrder>(
    `WITH lapsed AS MATERIALIZED (
       SELECT id, seq, event_id
         FROM orders
        WHERE status = 'pending' AND expires_at <= statement_timestamp()
     )
     SELECT l.id, t.ticket_type_ids
       FROM lapsed l
      CROSS JOIN LATERAL (
              SELECT array_agg(i.ticket_type_id ORDER BY i.ticket_type_id) AS ticket_type_ids
                FROM order_items i
               WHERE i.order_id = l.id
            ) t
      WHERE l.event_id IN (SELECT event_id FROM ticket_types WHERE id = ANY ($1::uuid[]))
        AND t.ticket_type_ids && $1::uuid[]
      ORDER BY l.seq`,
    [ticketTypeIds],
  );
}

/**
 * Releases every hold that has lapsed on the given ticket types, inside the
 * caller's transaction, so that the stock counters are right at this moment
 * and not only after the next sweep (D29). Each lapsed order becomes
 * `expired` and its units go back through `releaseStock`, which serves the
 * waitlist first, oldest order first.
 *
 * Call it before reading `held`, `sold` or `remaining`, or before calling
 * `reserveStock`, wherever the answer must not count a lapsed hold as taken:
 * order creation, a CSV import, joining a waitlist, a quantity edit.
 *
 * What the caller must hold: the shared lock on the event (`lockEvent`, or
 * its own `SELECT ... FROM events ... FOR SHARE`). The usual case is one
 * indexed read that finds nothing. When something has lapsed, the function
 * locks every ticket type of the events concerned in ascending id, which is
 * always enough, because an order holds ticket types of one event only. A
 * caller that already holds ticket type locks must hold them in ascending
 * id and either hold all of the event's or pass `{ locked: true }` (see
 * `LapsedHoldsOptions`).
 */
export async function releaseLapsedHolds(
  tx: Tx,
  ticketTypeIds: readonly string[],
  options: LapsedHoldsOptions = {},
): Promise<LapsedHoldsResult> {
  if (ticketTypeIds.length === 0) return { expired: 0, unlockedTicketTypeIds: [] };
  let locked: Set<string> | 'all' = new Set(ticketTypeIds);
  if (!options.locked) {
    const seen = await findLapsedOrders(tx, ticketTypeIds);
    if (seen.length === 0) return { expired: 0, unlockedTicketTypeIds: [] };
    await tx.query(
      `SELECT id
         FROM ticket_types
        WHERE event_id IN (SELECT event_id FROM ticket_types WHERE id = ANY ($1::uuid[]))
        ORDER BY id
          FOR UPDATE`,
      [ticketTypeIds],
    );
    locked = 'all';
  }
  // Read again under the locks: this is the list that is acted on.
  const lapsed = await findLapsedOrders(tx, ticketTypeIds);
  const unlocked = new Set<string>();
  let expired = 0;
  for (const order of lapsed) {
    const held = locked;
    const missing = held === 'all' ? [] : order.ticket_type_ids.filter((id) => !held.has(id));
    if (missing.length > 0) {
      for (const id of missing) unlocked.add(id);
      continue;
    }
    const lines = await readOrderLines(tx, order.id);
    if (await expireLockedOrder(tx, order.id, lines)) expired += 1;
  }
  return { expired, unlockedTicketTypeIds: [...unlocked] };
}

/**
 * For read routes: makes the stock counters of one event right at this
 * moment by expiring its lapsed holds (waitlist first), in a transaction of
 * its own. Call it before reading the event's ticket types for a response
 * that shows `remaining`. When nothing has lapsed, which is nearly always,
 * it is one indexed read and no transaction.
 */
export async function settleLapsedHoldsOfEvent(eventId: string): Promise<void> {
  const due = await db.maybeOne(
    `WITH lapsed AS MATERIALIZED (
       SELECT event_id
         FROM orders
        WHERE status = 'pending' AND expires_at <= statement_timestamp()
     )
     SELECT 1 FROM lapsed WHERE event_id = $1 LIMIT 1`,
    [eventId],
  );
  if (!due) return;
  await withTransaction(async (tx) => {
    if (!(await lockEvent(tx, eventId))) return;
    const ticketTypes = await lockEventTicketTypes(tx, eventId);
    await releaseLapsedHolds(tx, ticketTypes.map((row) => row.id), { locked: true });
  });
}

const SWEEP_BATCH = 200;

/**
 * One pass of the expiry sweeper: every pending order whose hold has lapsed
 * becomes `expired` and its stock is released (to the waitlist first). Each
 * order is its own short transaction with the usual lock order, so a sweep
 * never holds up checkout for long and is safe with several API instances.
 */
export async function sweepExpiredOrders(): Promise<void> {
  for (;;) {
    const due = await db.rows<{ id: string; event_id: string }>(
      `SELECT id, event_id
         FROM orders
        WHERE status = 'pending' AND expires_at <= statement_timestamp()
        ORDER BY expires_at
        LIMIT $1`,
      [SWEEP_BATCH],
    );
    for (const order of due) {
      await withTransaction(async (tx) => {
        await lockEvent(tx, order.event_id);
        const lines = await readOrderLines(tx, order.id);
        await lockTicketTypes(tx, lines.map((line) => line.ticket_type_id));
        await expireLockedOrder(tx, order.id, lines);
      });
    }
    if (due.length < SWEEP_BATCH) return;
  }
}
