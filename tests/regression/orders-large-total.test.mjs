// Regression: the largest order the limits allow (1,000 tickets at
// 100,000,000 cents each) is priced, paid and read back exactly. The total,
// 100,000,000,000 cents, is past the 32-bit range, so it must never be
// computed in a 32-bit column or pass through a fraction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, setupPublishedEvent, createOrder, payOrder } from '../helpers/fixtures.mjs';
import { api } from '../helpers/api.mjs';

const PRICE = 100_000_000;
const UNITS = 1_000;
const TOTAL = 100_000_000_000;

test('an order of 1,000 tickets at the highest price has an exact total and exact ticket prices', async () => {
  const w = await setupPublishedEvent({ quantity: UNITS, price_cents: PRICE, max_per_order: UNITS });
  const buyer = await registerUser();
  const created = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: UNITS }]);
  assert.equal(created.status, 201, `create: ${created.status}`);
  assert.equal(created.body.order.total_cents, TOTAL);
  assert.equal(created.body.order.items[0].unit_price_cents, PRICE);

  const paid = await payOrder(buyer.token, created.body.order.id);
  assert.equal(paid.status, 200, `pay: ${paid.status}`);
  assert.equal(paid.body.order.total_cents, TOTAL);
  assert.equal(paid.body.tickets.length, UNITS);
  let sum = 0;
  for (const t of paid.body.tickets) sum += t.price_cents;
  assert.equal(sum, TOTAL, 'the ticket prices add up to the order total');

  const read = await api('GET', `/api/orders/${created.body.order.id}`, { token: buyer.token });
  assert.equal(read.status, 200);
  assert.equal(read.body.order.total_cents, TOTAL);
  const list = await api('GET', `/api/orgs/${w.org.id}/orders`, { token: w.owner.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.items[0].total_cents, TOTAL);
});

test('two lines at the highest price and quantity add up exactly', async () => {
  const w = await setupPublishedEvent({ quantity: UNITS, price_cents: PRICE, max_per_order: UNITS });
  const second = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types`, {
    token: w.owner.token,
    body: { name: 'Patron circle', price_cents: PRICE, quantity: UNITS, max_per_order: UNITS },
  });
  assert.equal(second.status, 201, `ticket type: ${second.status}`);
  const buyer = await registerUser();
  const created = await createOrder(buyer.token, w.event.id, [
    { ticket_type_id: w.ticketType.id, quantity: UNITS },
    { ticket_type_id: second.body.ticket_type.id, quantity: UNITS },
  ]);
  assert.equal(created.status, 201, `create: ${created.status}`);
  assert.equal(created.body.order.total_cents, 2 * TOTAL);
});
