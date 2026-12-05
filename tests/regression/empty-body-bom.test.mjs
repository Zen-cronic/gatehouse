// Regression: on a route that takes no body, a body that is only a
// byte-order mark is not empty. It is 400 `validation_error`, with or
// without whitespace after it, and the order is untouched. Nothing, JSON
// whitespace and `{}` still pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

const MARK = '﻿';

test('a body that is only a byte-order mark does not pass as empty', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const line = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const order = await createOrder(buyer.token, w.event.id, line);
  assert.equal(order.status, 201, brief(order));
  const path = `/api/orders/${order.body.order.id}/cancel`;
  for (const body of [MARK, `${MARK} \n`, `${MARK}${MARK}`, ` ${MARK}`]) {
    expectError(await api('POST', path, { token: buyer.token, body }), 400, 'validation_error');
  }
  const read = await api('GET', `/api/orders/${order.body.order.id}`, { token: buyer.token });
  assert.equal(read.body.order.status, 'pending');

  const cancelled = await api('POST', path, { token: buyer.token, body: ' \t\r\n' });
  assert.equal(cancelled.status, 200, brief(cancelled));
  assert.equal(cancelled.body.order.status, 'cancelled');
});

test('nothing and {} still cancel', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const buyer = await registerUser();
  const line = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  for (const body of [undefined, '{}']) {
    const order = await createOrder(buyer.token, w.event.id, line);
    assert.equal(order.status, 201, brief(order));
    const cancelled = await api('POST', `/api/orders/${order.body.order.id}/cancel`, { token: buyer.token, body });
    assert.equal(cancelled.status, 200, brief(cancelled));
  }
});
