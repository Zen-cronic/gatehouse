// Regression: once an event is cancelled nothing more is sold for it, and a
// buyer who repeats an order request that succeeded before the cancellation
// still gets the original answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

// Compares two response texts without ever printing them: a response can
// hold ticket codes, so a failure reports lengths and a short hash only.
function sameText(actual, expected, what) {
  const mark = (text) => `${text.length} bytes, sha256 ${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
  assert.ok(actual === expected, `${what}: got ${mark(actual)}, expected ${mark(expected)}`);
}

async function cancelEvent(w) {
  const res = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  assert.equal(res.status, 200, brief(res));
}

test('a pending order cannot be paid after its event is cancelled', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 1 }]);
  assert.equal(order.status, 201, brief(order));
  await cancelEvent(w);
  expectError(await payOrder(buyer.token, order.body.order.id), 409, 'invalid_order_state');
  expectError(await payOrder(buyer.token, order.body.order.id, '4000000000000002'), 409, 'invalid_order_state');
  const read = await api('GET', `/api/orders/${order.body.order.id}`, { token: buyer.token });
  assert.equal(read.status, 200, brief(read));
  assert.notEqual(read.body.order.status, 'paid');
  assert.equal(read.body.tickets.length, 0);
});

test('the same request with the same key is replayed after the event is cancelled; anything new is 404', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const key = randomUUID();
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 2 }];
  const first = await createOrder(buyer.token, w.event.id, items, { key });
  assert.equal(first.status, 201, brief(first));
  await cancelEvent(w);

  const again = await createOrder(buyer.token, w.event.id, items, { key });
  assert.equal(again.status, 201, brief(again));
  sameText(again.text, first.text, 'the replay');

  expectError(await createOrder(buyer.token, w.event.id, items), 404, 'not_found');
  const other = await registerUser();
  expectError(await createOrder(other.token, w.event.id, items, { key }), 404, 'not_found');
  const changed = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  expectError(await createOrder(buyer.token, w.event.id, changed, { key }), 404, 'not_found');
});

test('a previous buyer who sends anything but the stored request to a cancelled event gets 404, never 400', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const first = await createOrder(buyer.token, w.event.id, items, { key: randomUUID() });
  assert.equal(first.status, 201, brief(first));
  await cancelEvent(w);

  const path = `/api/events/${w.event.id}/orders`;
  const withKey = { 'Idempotency-Key': randomUUID() };
  // No key at all, with a good and with a bad body.
  expectError(await api('POST', path, { token: buyer.token, body: { items } }), 404, 'not_found');
  expectError(await api('POST', path, { token: buyer.token, body: { items: [] } }), 404, 'not_found');
  // A new key with a body that would be a 400 on a published event.
  expectError(await api('POST', path, { token: buyer.token, headers: withKey, body: { items: [] } }), 404, 'not_found');
  expectError(await api('POST', path, { token: buyer.token, headers: withKey, body: '{' }), 404, 'not_found');
  expectError(await api('POST', path, { token: buyer.token, headers: withKey, body: { items, extra: 1 } }), 404, 'not_found');
});
