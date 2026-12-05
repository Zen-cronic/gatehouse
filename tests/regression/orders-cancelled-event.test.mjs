// Regression: once an event is cancelled nothing more is sold for it, and a
// buyer who repeats an order request that succeeded before the cancellation
// still gets the original answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, expectError } from '../helpers/api.mjs';

async function cancelEvent(w) {
  const res = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  assert.equal(res.status, 200, res.text);
}

test('a pending order cannot be paid after its event is cancelled', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 1 }]);
  assert.equal(order.status, 201, order.text);
  await cancelEvent(w);
  expectError(await payOrder(buyer.token, order.body.order.id), 409, 'invalid_order_state');
  expectError(await payOrder(buyer.token, order.body.order.id, '4000000000000002'), 409, 'invalid_order_state');
  const read = await api('GET', `/api/orders/${order.body.order.id}`, { token: buyer.token });
  assert.equal(read.status, 200, read.text);
  assert.notEqual(read.body.order.status, 'paid');
  assert.equal(read.body.tickets.length, 0);
});

test('the same request with the same key is replayed after the event is cancelled; anything new is 404', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const key = randomUUID();
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 2 }];
  const first = await createOrder(buyer.token, w.event.id, items, { key });
  assert.equal(first.status, 201, first.text);
  await cancelEvent(w);

  const again = await createOrder(buyer.token, w.event.id, items, { key });
  assert.equal(again.status, 201, again.text);
  assert.deepEqual(again.body, first.body);

  expectError(await createOrder(buyer.token, w.event.id, items), 404, 'not_found');
  const other = await registerUser();
  expectError(await createOrder(other.token, w.event.id, items, { key }), 404, 'not_found');
  const changed = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  expectError(await createOrder(buyer.token, w.event.id, changed, { key }), 404, 'not_found');
});
