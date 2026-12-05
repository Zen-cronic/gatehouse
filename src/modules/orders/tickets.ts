import type { Tx } from '../../db/pool';
import { newTicketCode } from '../../shared/ids';
import type { OrderWithItemsRow, TicketRow } from '../../shared/rows';
import { priceOrder } from './pricing';

export interface TicketHolder {
  email: string;
  name: string;
}

/**
 * Issues one ticket per unit of a paid order, in one statement. Each ticket
 * takes its price from the pricing function's per-unit output for the
 * order's stored lines (D27), and its code is 192 random bits (D30).
 *
 * The caller has already moved the order to `paid` under its row lock, which
 * is what makes this run once per order.
 */
export async function issueTickets(tx: Tx, order: OrderWithItemsRow, holder: TicketHolder): Promise<TicketRow[]> {
  const priced = priceOrder(
    (order.items ?? []).map((item) => ({
      ticketTypeId: item.ticket_type_id,
      quantity: item.quantity,
      unitPriceCents: item.unit_price_cents,
      unitFeeCents: 0,
    })),
    0,
  );
  if (priced.totalCents !== order.total_cents) {
    throw new Error('The ticket prices of an order do not add up to its total');
  }
  const ticketTypeIds: string[] = [];
  const codes: string[] = [];
  const prices: number[] = [];
  for (const line of priced.lines) {
    for (let unit = 0; unit < line.quantity; unit += 1) {
      ticketTypeIds.push(line.ticketTypeId);
      codes.push(newTicketCode());
      prices.push(line.unitPriceCents);
    }
  }
  if (codes.length === 0) return [];
  const rows = await tx.rows<TicketRow>(
    `INSERT INTO tickets (order_id, event_id, ticket_type_id, holder_email, holder_name, code, price_cents)
     SELECT $1, $2, t.ticket_type_id, $3, $4, t.code, t.price_cents
       FROM unnest($5::uuid[], $6::text[], $7::int[]) WITH ORDINALITY AS t (ticket_type_id, code, price_cents, n)
      ORDER BY t.n
     RETURNING *`,
    [order.id, order.event_id, holder.email, holder.name, ticketTypeIds, codes, prices],
  );
  return rows.sort((a, b) => a.seq - b.seq);
}
