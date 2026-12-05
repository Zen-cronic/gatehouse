// The one place a price is computed (Addendum B, B1 and B2). What a ticket
// costs is fixed when its order is created: `priceOrder` works it out once,
// the order's lines store it per unit, and the tickets copy it from the lines
// when they are issued. The order's five totals are the sums of those same
// per-ticket amounts (`totalsOfLines`), so an order, its lines, its tickets
// and its ledger entry cannot disagree.
//
// Every ticket of one line costs the same: the price, the fee and the
// discount are per ticket type, and the tax is worked out per ticket from
// those. So a line keeps one amount of each kind, per unit.
//
// Money is integer cents. Nothing here uses a fraction: a percentage and the
// tax are integer divisions, and every value is checked to be a safe integer.
// This file has no imports so that a test can load it directly.

/** One line to price: how many units of a ticket type, at its current price and fee. */
export interface PricingLine {
  ticketTypeId: string;
  quantity: number;
  /** The ticket type's `price_cents` when the order is created. */
  unitPriceCents: number;
  /** The ticket type's `fee_cents` when the order is created. */
  unitFeeCents: number;
}

/** How a promo code lowers a ticket's price. Fees are never discounted. */
export interface DiscountRule {
  /** `percent`: `floor(price × value / 100)` off each ticket. `amount`: `min(value, price)` off each ticket. */
  type: 'percent' | 'amount';
  /** 1 to 100 for `percent`; cents, at least 1, for `amount`. */
  value: number;
  /** The ticket types the rule discounts. Null, left out or empty: every ticket type. */
  ticketTypeIds?: readonly string[] | null;
}

/** What one unit (one ticket) of a line costs. This is what an order line stores. */
export interface UnitAmounts {
  /** The ticket type's price, before any discount. */
  unitPriceCents: number;
  /** The promo discount on one ticket: 0 to `unitPriceCents`. */
  unitDiscountCents: number;
  /** The service fee on one ticket. */
  unitFeeCents: number;
  /** The tax on one ticket. */
  unitTaxCents: number;
}

export interface PricedLine extends UnitAmounts {
  ticketTypeId: string;
  quantity: number;
  /** A ticket's `price_paid_cents`: `unitPriceCents - unitDiscountCents`. */
  unitPricePaidCents: number;
  /** True when the discount rule covers this line's ticket type, even if it takes off nothing (a price of 0). */
  discountEligible: boolean;
}

/** The five amounts an order shows. Each is a sum over the order's tickets. */
export interface OrderTotals {
  /** Ticket prices before the discount. */
  subtotalCents: number;
  discountCents: number;
  feesCents: number;
  taxCents: number;
  /** `subtotalCents - discountCents + feesCents + taxCents`. */
  totalCents: number;
}

export interface PricedOrder extends OrderTotals {
  /** The lines in the order given. */
  lines: PricedLine[];
  /** True when a discount rule was given and covers at least one line. False means the code does not apply to this order. */
  discountApplied: boolean;
}

/** The highest tax rate, in basis points (25%): the same bound as MAX_TAX_RATE_BPS in src/shared/limits.ts. */
const HIGHEST_TAX_RATE_BPS = 2_500;

function assertCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${what} is not a whole number of cents`);
}

/**
 * The tax on one ticket (B2): `(pricePaid + fee) × rate / 10,000`, rounded
 * to the nearest cent with halves rounded up, in integer arithmetic.
 */
export function taxForTicket(pricePaidCents: number, feeCents: number, taxRateBps: number): number {
  assertCents(pricePaidCents, 'A price paid');
  assertCents(feeCents, 'A fee');
  if (!Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > HIGHEST_TAX_RATE_BPS) {
    throw new Error('A tax rate is not valid');
  }
  const scaled = (pricePaidCents + feeCents) * taxRateBps + 5_000;
  assertCents(scaled, 'A taxed amount');
  return Math.floor(scaled / 10_000);
}

/** The discount on one ticket of the given price. Never more than the price. */
export function discountForTicket(priceCents: number, rule: DiscountRule): number {
  assertCents(priceCents, 'A unit price');
  if (!Number.isSafeInteger(rule.value) || rule.value < 1) throw new Error('A discount value is not valid');
  if (rule.type === 'percent') {
    if (rule.value > 100) throw new Error('A percent discount is above 100');
    const scaled = priceCents * rule.value;
    assertCents(scaled, 'A discounted amount');
    return Math.floor(scaled / 100);
  }
  if (rule.type === 'amount') return Math.min(rule.value, priceCents);
  throw new Error('A discount type is not valid');
}

function ruleCovers(rule: DiscountRule, ticketTypeId: string): boolean {
  const ids = rule.ticketTypeIds;
  if (ids === null || ids === undefined || ids.length === 0) return true;
  return ids.includes(ticketTypeId);
}

/**
 * Adds up stored per-unit amounts into the order's five totals. Used by
 * `priceOrder`, and again wherever the lines of an existing order are read,
 * so the totals always come from the same sum.
 */
export function totalsOfLines(lines: readonly (UnitAmounts & { quantity: number })[]): OrderTotals {
  let subtotalCents = 0;
  let discountCents = 0;
  let feesCents = 0;
  let taxCents = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new Error('A line quantity is not valid');
    assertCents(line.unitPriceCents, 'A unit price');
    assertCents(line.unitDiscountCents, 'A unit discount');
    assertCents(line.unitFeeCents, 'A unit fee');
    assertCents(line.unitTaxCents, 'A unit tax');
    if (line.unitDiscountCents > line.unitPriceCents) throw new Error('A discount is above the price');
    subtotalCents += line.unitPriceCents * line.quantity;
    discountCents += line.unitDiscountCents * line.quantity;
    feesCents += line.unitFeeCents * line.quantity;
    taxCents += line.unitTaxCents * line.quantity;
    assertCents(subtotalCents, 'An order subtotal');
    assertCents(discountCents, 'An order discount');
    assertCents(feesCents, 'An order fee total');
    assertCents(taxCents, 'An order tax total');
  }
  const totalCents = subtotalCents - discountCents + feesCents + taxCents;
  assertCents(totalCents, 'An order total');
  return { subtotalCents, discountCents, feesCents, taxCents, totalCents };
}

/**
 * Prices an order: the lines (merged, one per ticket type), the event's tax
 * rate in basis points, and an optional discount rule from a promo code.
 * Returns what one ticket of each line costs and the order's five totals.
 * Nothing else computes a price.
 */
export function priceOrder(
  lines: readonly PricingLine[],
  taxRateBps: number,
  discount?: DiscountRule | null,
): PricedOrder {
  let discountApplied = false;
  const priced = lines.map((line): PricedLine => {
    assertCents(line.unitPriceCents, 'A unit price');
    assertCents(line.unitFeeCents, 'A unit fee');
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new Error('A line quantity is not valid');
    const rule = discount !== null && discount !== undefined && ruleCovers(discount, line.ticketTypeId) ? discount : null;
    const unitDiscountCents = rule ? discountForTicket(line.unitPriceCents, rule) : 0;
    if (rule) discountApplied = true;
    const unitPricePaidCents = line.unitPriceCents - unitDiscountCents;
    return {
      ticketTypeId: line.ticketTypeId,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      unitDiscountCents,
      unitPricePaidCents,
      unitFeeCents: line.unitFeeCents,
      unitTaxCents: taxForTicket(unitPricePaidCents, line.unitFeeCents, taxRateBps),
      discountEligible: rule !== null,
    };
  });
  return { lines: priced, ...totalsOfLines(priced), discountApplied };
}
