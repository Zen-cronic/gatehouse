// Regression: ledger entries are listed in the order they were written, and
// their created_at never goes backwards down the list, also when payments
// and refunds on different ticket types finish in another order than they
// started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, buyTickets, createTicketType, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { refund, ledgerAll } from '../helpers/refunds.mjs';

test('created_at never decreases along the ledger after a burst of payments and refunds', async () => {
  const s = await setupPublishedEvent({ quantity: 40, price_cents: 1100, max_per_order: 4 });
  const balcony = await createTicketType(s.owner.token, s.org.id, s.event.id, { name: 'Balcony', price_cents: 2300, quantity: 40 });
  const buyers = await Promise.all(Array.from({ length: 10 }, () => registerUser()));
  for (let wave = 0; wave < 3; wave++) {
    const bought = await Promise.all(
      buyers.map((b, i) => buyTickets(b.token, s.event.id, i % 2 ? balcony.id : s.ticketType.id, 1)),
    );
    await Promise.all(
      bought.filter((_, i) => i % 3 === 0).map((o) => refund(s.owner.token, s.org.id, o.order.id, [o.tickets[0].id])),
    );
  }
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'payment').length, 30);
  assert.equal(items.filter((e) => e.type === 'refund').length, 12);
  for (let i = 1; i < items.length; i++) {
    assert.ok(
      items[i - 1].created_at <= items[i].created_at,
      `entry ${i} (${items[i].created_at}) is older than the one before it (${items[i - 1].created_at})`,
    );
  }
  const paidAt = new Map(items.filter((e) => e.type === 'payment').map((e) => [e.order_id, e.created_at]));
  for (const e of items.filter((x) => x.type === 'refund')) {
    assert.ok(paidAt.get(e.order_id) <= e.created_at, 'a refund is never dated before its payment');
  }
});
