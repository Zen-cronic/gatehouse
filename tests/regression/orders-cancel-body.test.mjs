// Regression: cancelling an order takes no body. Malformed JSON, or a body
// with anything in it, is 400 `validation_error` and the order is untouched;
// no body or `{}` cancels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

test('a malformed or non-empty body does not cancel the order', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 1 }]);
  assert.equal(order.status, 201, brief(order));
  const path = `/api/orders/${order.body.order.id}/cancel`;
  for (const body of ['{', '{"reason":"changed my mind"}', '[]', '"cancel"', 'null']) {
    expectError(await api('POST', path, { token: buyer.token, body }), 400, 'validation_error');
  }
  const read = await api('GET', `/api/orders/${order.body.order.id}`, { token: buyer.token });
  assert.equal(read.body.order.status, 'pending');

  const cancelled = await api('POST', path, { token: buyer.token, body: '{}' });
  assert.equal(cancelled.status, 200, brief(cancelled));
  assert.equal(cancelled.body.order.status, 'cancelled');
});

test('no body at all cancels the order', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 1 }]);
  const cancelled = await api('POST', `/api/orders/${order.body.order.id}/cancel`, { token: buyer.token });
  assert.equal(cancelled.status, 200, brief(cancelled));
});
