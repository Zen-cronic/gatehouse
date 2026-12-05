// Regression: on a route that takes no body, a JSON `null` body counts as
// empty and passes, like nothing, whitespace and `{}` (V15, changed
// 2026-12-05: a client helper that always sends JSON.stringify(body) sends
// `null` when there is no body). Any other value is still 400
// `validation_error` and changes nothing, and `null` on a route that takes a
// JSON body is still 400 (D6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createEvent, createOrder, createOrg, createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';

const REFUSED = ['[]', '"x"', '0', 'true', '{"a":1}', '{', '"null"', '[null]'];
const line = (ticketType) => [{ ticket_type_id: ticketType.id, quantity: 1 }];

async function setup() {
  const owner = await registerUser({ name: 'Marguerite Halloran' });
  const org = await createOrg(owner.token, { name: 'Tidewater Glassworks Society' });
  const draft = async () => {
    const event = await createEvent(owner.token, org.id, { title: 'Kiln Opening Night' });
    const ticketType = await createTicketType(owner.token, org.id, event.id);
    return { event, ticketType };
  };
  const path = (eventId, action) => `/api/orgs/${org.id}/events/${eventId}/${action}`;
  const eventStatus = async (eventId) =>
    (await api('GET', `/api/orgs/${org.id}/events/${eventId}`, { token: owner.token })).body.event.status;
  return { owner, org, draft, path, eventStatus };
}

async function pendingOrder(w) {
  const { event, ticketType } = await w.draft();
  await publishEvent(w.owner.token, w.org.id, event.id);
  const buyer = await registerUser({ name: 'Cornelius Abara' });
  const placeOrder = async () => {
    const order = await createOrder(buyer.token, event.id, line(ticketType));
    assert.equal(order.status, 201, brief(order));
    return order.body.order;
  };
  const orderStatus = async (orderId) =>
    (await api('GET', `/api/orders/${orderId}`, { token: buyer.token })).body.order.status;
  return { buyer, placeOrder, orderStatus };
}

test('a null body publishes an event', async () => {
  const w = await setup();
  const { event } = await w.draft();
  const res = await api('POST', w.path(event.id, 'publish'), { token: w.owner.token, body: 'null' });
  assert.equal(res.status, 200, brief(res));
  assert.equal(await w.eventStatus(event.id), 'published');
});

test('a null body cancels an event', async () => {
  const w = await setup();
  const { event } = await w.draft();
  const res = await api('POST', w.path(event.id, 'cancel'), { token: w.owner.token, body: 'null' });
  assert.equal(res.status, 200, brief(res));
  assert.equal(await w.eventStatus(event.id), 'cancelled');
});

test('a null body cancels an order, also with JSON whitespace around it or a byte-order mark in front', async () => {
  const { buyer, placeOrder, orderStatus } = await pendingOrder(await setup());
  for (const body of ['null', ' \t\r\nnull\n ', '﻿null']) {
    const order = await placeOrder();
    const res = await api('POST', `/api/orders/${order.id}/cancel`, { token: buyer.token, body });
    assert.equal(res.status, 200, `${JSON.stringify(body)}: ${brief(res)}`);
    assert.equal(await orderStatus(order.id), 'cancelled');
  }
});

test('any other value is still 400 on publish and on event cancel, and the event stays a draft', async () => {
  const w = await setup();
  const { event } = await w.draft();
  for (const action of ['publish', 'cancel']) {
    for (const body of REFUSED) {
      expectError(await api('POST', w.path(event.id, action), { token: w.owner.token, body }), 400, 'validation_error');
    }
  }
  assert.equal(await w.eventStatus(event.id), 'draft');
});

test('any other value is still 400 on order cancel, and the order stays pending', async () => {
  const { buyer, placeOrder, orderStatus } = await pendingOrder(await setup());
  const order = await placeOrder();
  for (const body of REFUSED) {
    expectError(await api('POST', `/api/orders/${order.id}/cancel`, { token: buyer.token, body }), 400, 'validation_error');
  }
  assert.equal(await orderStatus(order.id), 'pending');
});

test('null on a route that takes a JSON body is still 400', async () => {
  const w = await setup();
  expectError(await api('POST', '/api/orgs', { token: w.owner.token, body: 'null' }), 400, 'validation_error');
  const { event } = await w.draft();
  const edit = await api('PATCH', `/api/orgs/${w.org.id}/events/${event.id}`, { token: w.owner.token, body: 'null' });
  expectError(edit, 400, 'validation_error');
  const { buyer, placeOrder, orderStatus } = await pendingOrder(w);
  const order = await placeOrder();
  expectError(await api('POST', `/api/orders/${order.id}/pay`, { token: buyer.token, body: 'null' }), 400, 'validation_error');
  assert.equal(await orderStatus(order.id), 'pending');
});
