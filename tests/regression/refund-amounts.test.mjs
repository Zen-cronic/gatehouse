// Unit tests for what a void ticket is paid back (Addendum B, "Refunds"):
// a refund returns the price paid and the tax and keeps the fee; an event
// cancellation returns the fee too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refundedForTicket, refundForTickets } from '../../src/modules/refunds/amounts.ts';

const ticket = (price_cents, discount_cents, fee_cents, tax_cents) => ({ price_cents, discount_cents, fee_cents, tax_cents });

test('refund amounts: a refund returns price paid + tax and keeps the fee', () => {
  assert.equal(refundedForTicket(ticket(2500, 0, 250, 358), 'refund'), 2858);
  assert.equal(refundedForTicket(ticket(2500, 500, 250, 293), 'refund'), 2293);
});

test('refund amounts: an event cancellation returns price paid + fee + tax', () => {
  assert.equal(refundedForTicket(ticket(2500, 0, 250, 358), 'event_cancelled'), 3108);
  assert.equal(refundedForTicket(ticket(2500, 500, 250, 293), 'event_cancelled'), 2543);
});

test('refund amounts B9: a ticket that cost nothing is paid back 0', () => {
  assert.equal(refundedForTicket(ticket(0, 0, 0, 0), 'refund'), 0);
  assert.equal(refundedForTicket(ticket(0, 0, 0, 0), 'event_cancelled'), 0);
  // Fully discounted, with a fee: the refund keeps the fee and returns only the tax on it.
  assert.equal(refundedForTicket(ticket(1000, 1000, 200, 26), 'refund'), 26);
  assert.equal(refundedForTicket(ticket(1000, 1000, 200, 26), 'event_cancelled'), 226);
});

test('refund amounts: a refund is the sum over its tickets, with its fee and tax parts', () => {
  const tickets = [ticket(2500, 0, 250, 358), ticket(2500, 500, 250, 293), ticket(0, 0, 100, 13)];
  assert.deepEqual(refundForTickets(tickets, 'refund'), { amountCents: 2858 + 2293 + 13, feesCents: 0, taxCents: 664 });
  assert.deepEqual(refundForTickets(tickets, 'event_cancelled'), {
    amountCents: 3108 + 2543 + 113,
    feesCents: 600,
    taxCents: 664,
  });
  assert.deepEqual(refundForTickets([], 'refund'), { amountCents: 0, feesCents: 0, taxCents: 0 });
});

test('refund amounts: an amount that is not whole, non-negative cents is refused', () => {
  assert.throws(() => refundedForTicket(ticket(100, 101, 0, 0), 'refund'));
  assert.throws(() => refundedForTicket(ticket(100.5, 0, 0, 0), 'refund'));
  assert.throws(() => refundedForTicket(ticket(100, 0, -1, 0), 'event_cancelled'));
  assert.throws(() => refundedForTicket(ticket(100, 0, 0, -1), 'refund'));
});
