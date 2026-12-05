// Upper bounds on the numbers a client can set. They are far above any real
// ticket, and they are what keeps every sum of money inside the range a
// JavaScript number holds exactly (see src/db/int8.ts). The database has
// the same bounds as CHECK constraints on ticket_types and events.
//
// The worst case with fees and tax (Addendum B): one ticket costs at most
// price + fee + tax = 100,000,000 + 100,000,000 + 25% of both = 250,000,000
// cents, the tax step works with (price + fee) x 2,500 + 5,000, about 5e11,
// and one order holds at most 10,000 tickets (MAX_TICKETS_PER_ORDER), so an
// order total is at most 2.5e12 cents. A number is exact up to about 9e15.
//
// Validation uses these, for example
//   price_cents: v.int({ min: 0, max: MAX_PRICE_CENTS })

/** The highest price of one ticket, in cents: one million dollars. */
export const MAX_PRICE_CENTS = 100_000_000;

/** The highest service fee on one ticket, in cents: the same bound as the price (Addendum B). */
export const MAX_FEE_CENTS = 100_000_000;

/** The highest tax rate of an event, in basis points: 25% (Addendum B). */
export const MAX_TAX_RATE_BPS = 2_500;

/** The most tickets one ticket type can have. */
export const MAX_TICKET_QUANTITY = 1_000_000;

/** The highest `max_per_order` of a ticket type. */
export const MAX_PER_ORDER = 1_000;
