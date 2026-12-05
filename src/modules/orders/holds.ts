import { db } from '../../db/pool';
import type { Tx } from '../../db/pool';
import { withTransaction } from '../../db/tx';
import type { OrderRow } from '../../shared/rows';
import { releaseStock } from '../../shared/stock';
import { lockEvent, lockEventTicketTypes, lockTicketTypes } from './locks';
import type { OrderLine } from './locks';
import { expireLapsedOrders, ORDER_COLUMNS, transitionOrder } from './state';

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
//
// Two things keep this cheap when many holds lapse at once:
//
//   - every read of lapsed holds is for one event (or the events of the
//     given ticket types) and uses orders_event_pending_expiry_idx, so its
//     cost follows the lapsed holds of that event, never those of others;
//   - lapsed orders are expired many at a time (`expireLockedOrders`): one
//     statement changes the orders and releases their promo redemptions,
//     and each ticket type gets its units back in one `releaseStock`.

/** Locks an order row. Take the event and ticket type locks first (see locks.ts). */
export async function lockOrder(tx: Tx, orderId: string): Promise<OrderRow | null> {
  return tx.maybeOne<OrderRow>(
    `SELECT ${ORDER_COLUMNS}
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

/** The most orders one statement expires. It bounds the statement, not the work: larger lists go in several. */
const EXPIRE_CHUNK = 1000;

/**
 * `expireLockedOrder` for many orders: each one that is pending and whose
 * hold has lapsed becomes `expired` (and gives back its promo redemption),
 * and then every ticket type gets back the units those orders held, in one
 * `releaseStock` per ticket type, ascending id. Returns how many orders were
 * expired here.
 *
 * The caller holds the locks on the event and on every ticket type these
 * orders hold, as for the single form. The end state is the same as
 * expiring the orders one by one: stock comes back once per expired hold,
 * and the waitlist of each ticket type is served in its own order, one
 * person per unit, because `releaseStock` promotes as many people as units
 * came back, first in line first.
 */
export async function expireLockedOrders(tx: Tx, orderIds: readonly string[]): Promise<number> {
  let expired = 0;
  for (let start = 0; start < orderIds.length; start += EXPIRE_CHUNK) {
    const result = await expireLapsedOrders(tx, orderIds.slice(start, start + EXPIRE_CHUNK));
    expired += result.expired;
    for (const line of result.freed) {
      await releaseStock(tx, { ticketTypeId: line.ticket_type_id, units: line.units, from: 'held' });
    }
  }
  return expired;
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
  // Only the lapsed orders of the events these ticket types belong to are
  // read, from orders_event_pending_expiry_idx (pending orders by event and
  // hold end). Lapsed orders of other events are never touched, so a
  // backlog elsewhere costs nothing here.
  return tx.rows<LapsedOrder>(
    `SELECT o.id, t.ticket_type_ids
       FROM orders o
      CROSS JOIN LATERAL (
              SELECT array_agg(i.ticket_type_id ORDER BY i.ticket_type_id) AS ticket_type_ids
                FROM order_items i
               WHERE i.order_id = o.id
            ) t
      WHERE o.event_id = ANY (ARRAY(SELECT DISTINCT event_id FROM ticket_types WHERE id = ANY ($1::uuid[])))
        AND o.status = 'pending' AND o.expires_at <= statement_timestamp()
        AND t.ticket_type_ids && $1::uuid[]
      ORDER BY o.seq`,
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
  const within: string[] = [];
  for (const order of lapsed) {
    const held = locked;
    const missing = held === 'all' ? [] : order.ticket_type_ids.filter((id) => !held.has(id));
    if (missing.length > 0) {
      for (const id of missing) unlocked.add(id);
      continue;
    }
    within.push(order.id);
  }
  // Every ticket type of these orders is locked: expire them together.
  const expired = await expireLockedOrders(tx, within);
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
  // One probe of orders_event_pending_expiry_idx: this event's pending orders by hold end.
  const due = await db.maybeOne(
    `SELECT 1
       FROM orders
      WHERE event_id = $1 AND status = 'pending' AND expires_at <= statement_timestamp()
      LIMIT 1`,
    [eventId],
  );
  if (!due) return;
  await withTransaction(async (tx) => {
    if (!(await lockEvent(tx, eventId))) return;
    const ticketTypes = await lockEventTicketTypes(tx, eventId);
    await releaseLapsedHolds(tx, ticketTypes.map((row) => row.id), { locked: true });
  });
}

/** Lapsed orders read per pass of the sweeper, oldest first. */
const SWEEP_BATCH = 2000;
/** The most orders one sweeper transaction expires: it holds its ticket type locks for one such batch. */
const SWEEP_TRANSACTION_ORDERS = 500;

/** The ticket types the given orders hold, in ascending id. An order's lines never change. */
async function ticketTypesOfOrders(tx: Tx, orderIds: readonly string[]): Promise<string[]> {
  const rows = await tx.rows<{ ticket_type_id: string }>(
    `SELECT DISTINCT ticket_type_id
       FROM order_items
      WHERE order_id = ANY ($1::uuid[])
      ORDER BY ticket_type_id`,
    [orderIds],
  );
  return rows.map((row) => row.ticket_type_id);
}

/**
 * One pass of the expiry sweeper: every pending order whose hold has lapsed
 * becomes `expired` and its stock is released (to the waitlist first).
 *
 * The oldest lapsed orders are read `SWEEP_BATCH` at a time and expired
 * event by event, at most `SWEEP_TRANSACTION_ORDERS` in one short
 * transaction with the usual lock order: the event, the ticket types those
 * orders hold in ascending id, then the orders. A transaction is a handful
 * of statements whatever the number of orders in it, so a backlog clears
 * at thousands of orders a second, and between two transactions the ticket
 * type locks are free for checkout. Safe with several API instances: an
 * order another instance has just expired is no longer pending and is
 * skipped by the statement that expires.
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
    // Grouped by event, in the order each event first appears (oldest hold first).
    const byEvent = new Map<string, string[]>();
    for (const order of due) {
      const ids = byEvent.get(order.event_id);
      if (ids) ids.push(order.id);
      else byEvent.set(order.event_id, [order.id]);
    }
    for (const [eventId, ids] of byEvent) {
      for (let start = 0; start < ids.length; start += SWEEP_TRANSACTION_ORDERS) {
        const batch = ids.slice(start, start + SWEEP_TRANSACTION_ORDERS);
        await withTransaction(async (tx) => {
          await lockEvent(tx, eventId);
          await lockTicketTypes(tx, await ticketTypesOfOrders(tx, batch));
          await expireLockedOrders(tx, batch);
        });
      }
    }
    if (due.length < SWEEP_BATCH) return;
  }
}
