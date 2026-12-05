// Refunds and the waitlist: a unit freed by refunding a free ticket goes to
// the first person waiting as a `paid` order with its ticket (D24, D34).
// A free order is created `paid`, so it cannot be cancelled to free its unit;
// a refund is the way a free unit comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, buyTickets, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { refund, getOrder, joinWaitlist, waitlistMe, remaining, ordersFor, eventually, ledgerAll, assertSummary } from '../helpers/refunds.mjs';

test('a refunded free ticket promotes the first in line to a paid order with one ticket', async () => {
  const s = await setupPublishedEvent({ quantity: 1, price_cents: 0 });
  const guest = await registerUser();
  const free = await buyTickets(guest.token, s.event.id, s.ticketType.id, 1);
  assert.equal(free.order.status, 'paid', 'a free order is created paid');

  const first = await registerUser();
  const second = await registerUser();
  assert.deepEqual((await joinWaitlist(first.token, s.event.id, s.ticketType.id)).body, { position: 1 });
  assert.deepEqual((await joinWaitlist(second.token, s.event.id, s.ticketType.id)).body, { position: 2 });

  const res = await refund(s.owner.token, s.org.id, free.order.id, [free.tickets[0].id]);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.amount_cents, 0);
  assert.equal(res.body.order.status, 'refunded');

  const promoted = await eventually(async () => (await ordersFor(first.token, s.event.id, 'paid'))[0]);
  assert.ok(promoted, 'the first in line has a paid order');
  assert.equal(promoted.total_cents, 0);
  assert.equal(promoted.expires_at, null, 'D24: a free order holds nothing');
  assert.deepEqual(promoted.items, [{ ticket_type_id: s.ticketType.id, quantity: 1, unit_price_cents: 0 }]);
  const full = await getOrder(first.token, promoted.id);
  assert.equal(full.body.tickets.length, 1);
  assert.equal(full.body.tickets[0].status, 'valid');

  assert.equal((await waitlistMe(first.token, s.event.id, s.ticketType.id)).status, 404, 'promoted people leave the list');
  assert.deepEqual((await waitlistMe(second.token, s.event.id, s.ticketType.id)).body, { position: 1 });
  assert.equal((await ordersFor(second.token, s.event.id)).length, 0, 'one unit promotes one person');
  assert.equal(await remaining(s.owner.token, s.org.id, s.event.id, s.ticketType.id), 0);

  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'payment').length, 0, 'free orders write no payment entry');
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});
