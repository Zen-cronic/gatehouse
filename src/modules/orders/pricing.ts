// The one place a price is computed. An order's total, the unit price kept
// on each order line and the price kept on each ticket all come from
// `priceOrder`, so they cannot disagree: the per-unit prices of an order
// always add up to its total, which is what the ledger relies on (a payment
// entry is the total, a refund is a sum of ticket prices).
//
// Money is integer cents. Every value is checked to be a safe integer, so a
// sum can never pass through a fraction or lose digits.

/** One line to price: how many units of a ticket type, at which unit price. */
export interface PricingLine {
  ticketTypeId: string;
  quantity: number;
  /**
   * The unit price in cents: the ticket type's current price when an order is
   * created, the price kept on the order line afterwards (D27).
   */
  unitPriceCents: number;
}

export interface PricedLine {
  ticketTypeId: string;
  quantity: number;
  /** What the order line stores as `unit_price_cents`. */
  unitPriceCents: number;
  /** One price per unit, in cents. A ticket takes its `price_cents` from here. */
  unitPricesCents: number[];
  lineTotalCents: number;
}

export interface PricedOrder {
  /** The lines in the order given. */
  lines: PricedLine[];
  /** The order total in cents: the sum of every unit price of every line. */
  totalCents: number;
}

function assertCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${what} is not a whole number of cents`);
}

/**
 * Prices an order. Takes the order lines (merged, one per ticket type) and
 * returns the unit prices and the total. Nothing else computes a price.
 */
export function priceOrder(lines: readonly PricingLine[]): PricedOrder {
  let totalCents = 0;
  const priced = lines.map((line): PricedLine => {
    assertCents(line.unitPriceCents, 'A unit price');
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new Error('A line quantity is not valid');
    const unitPricesCents = new Array<number>(line.quantity).fill(line.unitPriceCents);
    const lineTotalCents = line.unitPriceCents * line.quantity;
    assertCents(lineTotalCents, 'A line total');
    totalCents += lineTotalCents;
    assertCents(totalCents, 'An order total');
    return {
      ticketTypeId: line.ticketTypeId,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      unitPricesCents,
      lineTotalCents,
    };
  });
  return { lines: priced, totalCents };
}
