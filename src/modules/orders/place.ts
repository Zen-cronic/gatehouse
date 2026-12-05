import type { Tx } from '../../db/pool';
import { getConfig } from '../../config';
import { conflict } from '../../http/errors';
import type { OrderWithItemsRow, TicketRow, TicketTypeRow } from '../../shared/rows';
import { serializeOrder } from '../../shared/serializers';
import { reserveStock } from '../../shared/stock';
import { enqueueWebhookEvent } from '../../shared/webhook-events';
import { priceOrder } from './pricing';
import type { DiscountRule, PricedOrder } from './pricing';
import { insertOrder } from './state';
import { issueTickets } from './tickets';

export interface PlaceOrder {
  buyer: { id: string; email: string; name: string };
  /** The event, with its tax rate as it is under the caller's event lock. */
  event: { id: string; org_id: string; tax_rate_bps: number };
  /** One line per ticket type, in ascending ticket type id. The rows are locked by the caller. */
  lines: { ticketType: TicketTypeRow; quantity: number }[];
  source: 'checkout' | 'waitlist';
  /**
   * The discount of a promo code, for a checkout that carries one. Never set
   * for a waitlist promotion (B3). The caller has checked that the code is
   * usable; `placeOrder` only prices with it.
   */
  discount?: DiscountRule | null;
}

export interface PlacedOrder {
  order: OrderWithItemsRow;
  tickets: TicketRow[];
  /** False when a discount was given and covers no ticket type of the order: the code did not apply. */
  discountApplied: boolean;
}

/**
 * What the lines cost now: each ticket type's current price and fee, the
 * event's current tax rate and the optional discount. Checkout and a
 * waitlist promotion both price through here (B1, B3).
 */
export function priceLines(input: Pick<PlaceOrder, 'event' | 'lines' | 'discount'>): PricedOrder {
  return priceOrder(
    input.lines.map((line) => ({
      ticketTypeId: line.ticketType.id,
      quantity: line.quantity,
      unitPriceCents: line.ticketType.price_cents,
      unitFeeCents: line.ticketType.fee_cents,
    })),
    input.event.tax_rate_bps,
    input.discount ?? null,
  );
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
 * written (D24). An order is free only when its total is 0: a ticket with
 * price 0 and a fee is not free (B5).
 *
 * The amounts are fixed here, from the ticket types' current price and fee
 * and the event's current tax rate (B1), and stored on the order and its
 * lines. Nothing changes them afterwards.
 */
export async function placeOrder(tx: Tx, input: PlaceOrder): Promise<PlacedOrder> {
  const priced = priceLines(input);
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
    totals: priced,
    holdSeconds: getConfig().orderHoldSeconds,
    source: input.source,
    items: priced.lines.map((line) => ({
      ticket_type_id: line.ticketTypeId,
      quantity: line.quantity,
      unit_price_cents: line.unitPriceCents,
      unit_discount_cents: line.unitDiscountCents,
      unit_fee_cents: line.unitFeeCents,
      unit_tax_cents: line.unitTaxCents,
    })),
  });
  if (!free) return { order, tickets: [], discountApplied: priced.discountApplied };
  const tickets = await issueTickets(tx, order, input.buyer);
  await enqueueWebhookEvent(tx, { orgId: order.org_id, eventId: order.event_id, type: 'order.paid', data: { order: serializeOrder(order) } });
  return { order, tickets, discountApplied: priced.discountApplied };
}
