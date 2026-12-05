import type { Tx } from '../../db/pool';
import { getConfig } from '../../config';
import { conflict } from '../../http/errors';
import type { OrderWithItemsRow, TicketRow, TicketTypeRow } from '../../shared/rows';
import { serializeOrder } from '../../shared/serializers';
import { reserveStock } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { priceOrder } from './pricing';
import { insertOrder } from './state';
import { issueTickets } from './tickets';

export interface PlaceOrder {
  buyer: { id: string; email: string; name: string };
  event: { id: string; org_id: string };
  /** One line per ticket type, in ascending ticket type id. The rows are locked by the caller. */
  lines: { ticketType: TicketTypeRow; quantity: number }[];
  source: 'checkout' | 'waitlist';
}

export interface PlacedOrder {
  order: OrderWithItemsRow;
  tickets: TicketRow[];
}

/**
 * Reserves the stock for every line and writes the order: the shared core
 * of a buyer's checkout and of a waitlist promotion.
 *
 * All-or-nothing: when a line cannot be filled this throws 409 `sold_out`,
 * and the caller's rollback undoes the lines reserved before it. An order
 * with a total above zero is `pending` and holds its stock until
 * `expires_at`. A free order is `paid` at once: its units count as sold, its
 * tickets are issued here, `order.paid` is queued and no ledger entry is
 * written (D24).
 */
export async function placeOrder(tx: Tx, input: PlaceOrder): Promise<PlacedOrder> {
  const priced = priceOrder(
    input.lines.map((line) => ({
      ticketTypeId: line.ticketType.id,
      quantity: line.quantity,
      unitPriceCents: line.ticketType.price_cents,
      unitFeeCents: 0,
    })),
    0,
  );
  const free = priced.totalCents === 0;
  for (const line of priced.lines) {
    const reserved = await reserveStock(tx, line.ticketTypeId, line.quantity, free ? 'sold' : 'held');
    if (!reserved) throw conflict('sold_out', 'Not enough tickets remain');
  }
  const order = await insertOrder(tx, {
    userId: input.buyer.id,
    eventId: input.event.id,
    orgId: input.event.org_id,
    status: free ? 'paid' : 'pending',
    totalCents: priced.totalCents,
    holdSeconds: getConfig().orderHoldSeconds,
    source: input.source,
    items: priced.lines.map((line) => ({
      ticket_type_id: line.ticketTypeId,
      quantity: line.quantity,
      unit_price_cents: line.unitPriceCents,
    })),
  });
  if (!free) return { order, tickets: [] };
  const tickets = await issueTickets(tx, order, input.buyer);
  await enqueueWebhookEvent(tx, { orgId: order.org_id, eventId: order.event_id, type: 'order.paid', data: { order: serializeOrder(order) } });
  return { order, tickets };
}
