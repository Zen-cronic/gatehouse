// What a void ticket is paid back (Addendum B, "Refunds"). Two rules, and
// this file is the only place they are written in code:
//
//   refund          the price paid and the tax; the fee is kept
//   event_cancelled everything paid: the price paid, the fee and the tax
//
// The price paid is the ticket's price minus its promo discount. The SQL
// that makes a ticket void computes the same amount from the same columns
// (`voidTickets`), and its result is checked against these sums.
//
// Money is integer cents. This file has no imports so that a test can load
// it directly.

/** Why tickets are paid back: a refund keeps the fees, an event cancellation returns them. */
export type RefundReason = 'refund' | 'event_cancelled';

/** The amounts a ticket has carried since its order was created. */
export interface TicketAmounts {
  price_cents: number;
  discount_cents: number;
  fee_cents: number;
  tax_cents: number;
}

export interface RefundAmounts {
  /** What is paid back: the sum of the tickets' `refunded_cents`. */
  amountCents: number;
  /** The part of `amountCents` that is fees. 0 for a refund. */
  feesCents: number;
  /** The part of `amountCents` that is tax. */
  taxCents: number;
}

function cents(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('An amount is not a whole number of cents');
  return value;
}

/** What one ticket is paid back: its `refunded_cents`. */
export function refundedForTicket(ticket: TicketAmounts, reason: RefundReason): number {
  const pricePaid = cents(cents(ticket.price_cents) - cents(ticket.discount_cents));
  const fee = reason === 'event_cancelled' ? cents(ticket.fee_cents) : 0;
  return cents(pricePaid + fee + cents(ticket.tax_cents));
}

/** The amount of a refund for these tickets, and how much of it is fees and tax. */
export function refundForTickets(tickets: readonly TicketAmounts[], reason: RefundReason): RefundAmounts {
  let amountCents = 0;
  let feesCents = 0;
  let taxCents = 0;
  for (const ticket of tickets) {
    amountCents = cents(amountCents + refundedForTicket(ticket, reason));
    if (reason === 'event_cancelled') feesCents = cents(feesCents + cents(ticket.fee_cents));
    taxCents = cents(taxCents + cents(ticket.tax_cents));
  }
  return { amountCents, feesCents, taxCents };
}
