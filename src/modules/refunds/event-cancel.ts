import type { Tx } from '../../db/pool';
import { newId } from '../../shared/ids';
import type { EventRow, OrderStatus, OrderWithItemsRow } from '../../shared/rows';
import { ORDER_SELECT, serializeOrder, serializeRefund } from '../../shared/serializers';
import { releaseStock } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { lockTicketTypes, transitionOrder } from '../orders';
import type { NewRefund, TicketToVoid } from './void-tickets';
import { refundForTickets } from './amounts';
import type { TicketAmounts } from './amounts';
import { insertRefunds, unitsByTicketType, voidTickets, writeRefundEntries } from './void-tickets';

// What cancelling an event does to its orders, tickets, stock, ledger and
// waitlist (D33). The events module calls this inside the transaction that
// sets the event to `cancelled`, with the event row locked for the change.
//
// That lock is what makes this safe to do in bulk. Every transaction that
// creates, pays, cancels, expires or refunds an order, promotes the
// waitlist, edits a ticket type or imports attendees first takes a shared
// lock on the event row, so none of them is in flight here and none can
// start until the cancellation commits. Only a check-in can still be
// running; it holds one ticket row, which the statements below wait for.
//
// It can run more than once for one request (the transaction starts again
// after a deadlock), so it touches nothing but the database through `tx`.

interface LockedOrder {
  id: string;
  status: OrderStatus;
  /** A pending order whose hold had already run out when the lock was taken. */
  lapsed: boolean;
}

interface LiveTicket extends TicketAmounts {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
}

/** The event-cancellation handler, registered with `setEventCancelHandler`. */
export async function cancelEventEffects(tx: Tx, event: EventRow): Promise<void> {
  // Locks, in the orders module's order: ticket types ascending, then orders.
  const ticketTypes = await tx.rows<{ id: string }>('SELECT id FROM ticket_types WHERE event_id = $1', [event.id]);
  await lockTicketTypes(tx, ticketTypes.map((row) => row.id), event.id);
  const orders = await tx.rows<LockedOrder>(
    `SELECT id, status, (status = 'pending' AND expires_at <= statement_timestamp()) AS lapsed
       FROM orders
      WHERE event_id = $1 AND status IN ('pending', 'paid', 'partially_refunded')
      ORDER BY id
        FOR UPDATE`,
    [event.id],
  );

  await closePendingOrders(tx, orders.filter((order) => order.status === 'pending'));
  const refundIds = await voidAndRefundTickets(tx, event);

  // Every ticket is void now, so every order that had tickets is refunded.
  for (const order of orders) {
    if (order.status !== 'paid' && order.status !== 'partially_refunded') continue;
    const changed = await transitionOrder(tx, { orderId: order.id, from: order.status, to: 'refunded' });
    if (!changed) throw new Error('A paid order changed during an event cancellation');
  }

  // Ledger entries after the tickets and orders they stand for, in refund order.
  await writeRefundEntries(tx, refundIds);

  // Nobody is promoted: the list is cleared (D33).
  await tx.query('DELETE FROM waitlist_entries WHERE event_id = $1', [event.id]);

  await queueRefundEvents(tx, event, refundIds);
}

/**
 * Pending orders stop holding stock. One whose hold was still running
 * becomes `cancelled`; one whose hold had already lapsed was expired for
 * every caller before the cancellation (D29) and becomes `expired`. The
 * units go back without a promotion.
 */
async function closePendingOrders(tx: Tx, pending: readonly LockedOrder[]): Promise<void> {
  if (pending.length === 0) return;
  for (const order of pending) {
    const closed = order.lapsed
      ? await transitionOrder(tx, { orderId: order.id, from: 'pending', to: 'expired', hold: 'lapsed' })
      : await transitionOrder(tx, { orderId: order.id, from: 'pending', to: 'cancelled', hold: 'any' });
    if (!closed) throw new Error('A pending order changed during an event cancellation');
  }
  const held = await tx.rows<{ ticket_type_id: string; units: number }>(
    `SELECT ticket_type_id, SUM(quantity)::int AS units
       FROM order_items
      WHERE order_id = ANY ($1::uuid[])
      GROUP BY ticket_type_id
      ORDER BY ticket_type_id`,
    [pending.map((order) => order.id)],
  );
  for (const line of held) {
    await releaseStock(tx, { ticketTypeId: line.ticket_type_id, units: line.units, from: 'held', promote: false });
  }
}

/**
 * Voids every ticket of the event that is not void yet, checked-in ones
 * included, and gives their units back without a promotion. Each order with
 * tickets that were paid for gets one refund for everything paid for its
 * tickets voided here: price paid, fee and tax. Tickets that cost nothing
 * (a free order, an imported ticket) are voided with no refund and
 * `refunded_cents` 0. Returns the ids of the refunds, oldest first.
 */
async function voidAndRefundTickets(tx: Tx, event: EventRow): Promise<string[]> {
  const live = await tx.rows<LiveTicket>(
    `SELECT id, order_id, ticket_type_id, price_cents, discount_cents, fee_cents, tax_cents
       FROM tickets
      WHERE event_id = $1 AND status <> 'void'
      ORDER BY seq
        FOR UPDATE`,
    [event.id],
  );
  if (live.length === 0) return [];

  const byOrder = new Map<string, LiveTicket[]>();
  for (const ticket of live) {
    if (ticket.order_id === null) continue;
    const tickets = byOrder.get(ticket.order_id);
    if (tickets) tickets.push(ticket);
    else byOrder.set(ticket.order_id, [ticket]);
  }
  const refunds: NewRefund[] = [];
  const refundOfOrder = new Map<string, string>();
  for (const [orderId, tickets] of byOrder) {
    // A cancellation pays back everything paid for a ticket: price paid, fee and tax (Addendum B).
    const amounts = refundForTickets(tickets, 'event_cancelled');
    if (amounts.amountCents === 0) continue;
    const refund = { id: newId(), orderId, ticketIds: tickets.map((ticket) => ticket.id), ...amounts };
    refunds.push(refund);
    refundOfOrder.set(orderId, refund.id);
  }

  const rows = await insertRefunds(tx, { orgId: event.org_id, reason: 'event_cancelled' }, refunds);
  const toVoid: TicketToVoid[] = live.map((ticket) => ({
    ticketId: ticket.id,
    refundId: ticket.order_id === null ? null : (refundOfOrder.get(ticket.order_id) ?? null),
  }));
  await voidTickets(tx, 'event_cancelled', toVoid, refunds);

  for (const release of unitsByTicketType(live.map((ticket) => ticket.ticket_type_id))) {
    await releaseStock(tx, { ticketTypeId: release.ticketTypeId, units: release.units, from: 'sold', promote: false });
  }
  return rows.map((row) => row.id);
}

/** One `order.refunded` per refund, with the order as it is after the cancellation. */
async function queueRefundEvents(tx: Tx, event: EventRow, refundIds: readonly string[]): Promise<void> {
  if (refundIds.length === 0) return;
  const refunds = await tx.rows<Parameters<typeof serializeRefund>[0]>(
    'SELECT * FROM refunds WHERE id = ANY ($1::uuid[]) ORDER BY seq',
    [refundIds],
  );
  const orders = await tx.rows<OrderWithItemsRow>(`${ORDER_SELECT} WHERE o.id = ANY ($1::uuid[])`, [
    refunds.map((refund) => refund.order_id),
  ]);
  const orderById = new Map(orders.map((order) => [order.id, order]));
  for (const refund of refunds) {
    const order = orderById.get(refund.order_id);
    if (!order) throw new Error('A refund of an event cancellation has no order');
    await enqueueWebhookEvent(tx, {
      orgId: event.org_id,
      eventId: event.id,
      type: 'order.refunded',
      data: { order: serializeOrder(order), refund: serializeRefund(refund) },
    });
  }
}
