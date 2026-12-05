import type { Tx } from '../../db/pool';
import { newTicketCode } from '../../shared/ids';
import type { OrderWithItemsRow, TicketRow } from '../../shared/rows';
import { seatsOfOrder, sellSeatsOfOrder } from '../seats/store';
import { totalsOfLines } from './pricing';

export interface TicketHolder {
  email: string;
  name: string;
}

/**
 * Issues one ticket per unit of a paid order, in one statement. Each ticket
 * copies the amounts its order line has kept since the order was created:
 * the price, the discount, the fee and the tax (B1, D27). Nothing is priced
 * again here, so a price, fee or tax rate edited since does not reach the
 * ticket. Its code is 192 random bits (D30).
 *
 * A ticket of a line of seats takes one of the line's seats, in seat order,
 * and that seat becomes sold to it.
 *
 * The caller has already moved the order to `paid` under its row lock, which
 * is what makes this run once per order.
 */
export async function issueTickets(tx: Tx, order: OrderWithItemsRow, holder: TicketHolder): Promise<TicketRow[]> {
  const items = order.items ?? [];
  // The tickets about to be written must add up to what the order shows and
  // what the ledger is about to record.
  const totals = totalsOfLines(
    items.map((item) => ({
      quantity: item.quantity,
      unitPriceCents: item.unit_price_cents,
      unitDiscountCents: item.unit_discount_cents,
      unitFeeCents: item.unit_fee_cents,
      unitTaxCents: item.unit_tax_cents,
    })),
  );
  if (
    totals.totalCents !== order.total_cents ||
    totals.subtotalCents !== order.subtotal_cents ||
    totals.discountCents !== order.discount_cents ||
    totals.feesCents !== order.fees_cents ||
    totals.taxCents !== order.tax_cents
  ) {
    throw new Error('The ticket amounts of an order do not add up to its totals');
  }
  const ticketTypeIds: string[] = [];
  const codes: string[] = [];
  const prices: number[] = [];
  const discounts: number[] = [];
  const fees: number[] = [];
  const taxes: number[] = [];
  const seatIds: (string | null)[] = [];
  const seatLabels: (string | null)[] = [];
  // Read only for an order that has a line of seats.
  const seated = items.some((item) => item.seats && item.seats.length > 0);
  const seatsByType = seated ? await seatsOfOrder(tx, order.id) : null;
  let seatedTickets = 0;
  for (const item of items) {
    const seats = seatsByType?.get(item.ticket_type_id);
    if (seats && seats.length !== item.quantity) throw new Error('A line of seats does not have one seat per ticket');
    for (let unit = 0; unit < item.quantity; unit += 1) {
      ticketTypeIds.push(item.ticket_type_id);
      codes.push(newTicketCode());
      prices.push(item.unit_price_cents);
      discounts.push(item.unit_discount_cents);
      fees.push(item.unit_fee_cents);
      taxes.push(item.unit_tax_cents);
      const seat = seats?.[unit];
      seatIds.push(seat?.id ?? null);
      seatLabels.push(seat?.label ?? null);
      if (seat) seatedTickets += 1;
    }
  }
  if (codes.length === 0) return [];
  const rows = await tx.rows<TicketRow>(
    `INSERT INTO tickets (order_id, event_id, ticket_type_id, holder_email, holder_name, code,
                          price_cents, discount_cents, fee_cents, tax_cents, seat_id, seat)
     SELECT $1, $2, t.ticket_type_id, $3, $4, t.code, t.price_cents, t.discount_cents, t.fee_cents, t.tax_cents,
            t.seat_id, t.seat
       FROM unnest($5::uuid[], $6::text[], $7::int[], $8::int[], $9::int[], $10::int[], $11::uuid[], $12::text[])
            WITH ORDINALITY AS t (ticket_type_id, code, price_cents, discount_cents, fee_cents, tax_cents, seat_id, seat, n)
      ORDER BY t.n
     RETURNING *`,
    [
      order.id,
      order.event_id,
      holder.email,
      holder.name,
      ticketTypeIds,
      codes,
      prices,
      discounts,
      fees,
      taxes,
      seatIds,
      seatLabels,
    ],
  );
  if (seatsByType) await sellSeatsOfOrder(tx, order.id, seatedTickets);
  return rows.sort((a, b) => a.seq - b.seq);
}
