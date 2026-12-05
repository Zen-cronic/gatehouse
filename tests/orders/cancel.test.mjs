// Cancelling an order by its buyer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { shop, pendingOrder, paidOrder, cancelOrder, getOrder, postOrder, remainingOf } from '../helpers/orders.mjs';

test('the buyer cancels a pending order: 200 {order} with status cancelled', async () => {
  const w = await shop();
  const o = await pendingOrder(w, w.buyer, 2);
  const res = await cancelOrder(w.buyer.token, o.id);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.order.id, o.id);
  assert.equal(res.body.order.status, 'cancelled');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.status, 'cancelled');
});

test('cancelling a pending order releases its stock at once', async () => {
  const w = await shop({ quantity: 10 });
  const o = await pendingOrder(w, w.buyer, 4);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 6);
  assert.equal((await cancelOrder(w.buyer.token, o.id)).status, 200);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 10);
});

test('released stock can be bought by someone else', async () => {
  const w = await shop({ quantity: 1 });
  const o = await pendingOrder(w);
  const late = await registerUser();
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] };
  expectError(await postOrder(late.token, w.event.id, body), 409, 'sold_out');
  assert.equal((await cancelOrder(w.buyer.token, o.id)).status, 200);
  assert.equal((await postOrder(late.token, w.event.id, body)).status, 201);
});

test('cancelling a paid order is 409 invalid_order_state and keeps it paid', async () => {
  const w = await shop({ quantity: 10 });
  const { order } = await paidOrder(w, w.buyer, 2);
  expectError(await cancelOrder(w.buyer.token, order.id), 409, 'invalid_order_state');
  const read = await getOrder(w.buyer.token, order.id);
  assert.equal(read.body.order.status, 'paid');
  assert.equal(read.body.tickets.length, 2);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
});

test('cancelling twice is 409 invalid_order_state', async () => {
  const w = await shop({ quantity: 10 });
  const o = await pendingOrder(w, w.buyer, 2);
  assert.equal((await cancelOrder(w.buyer.token, o.id)).status, 200);
  expectError(await cancelOrder(w.buyer.token, o.id), 409, 'invalid_order_state');
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 10, 'stock is released only once');
});

test('cancelling a free order (created paid) is 409 invalid_order_state', async () => {
  const w = await shop({ price_cents: 0 });
  const res = await postOrder(w.buyer.token, w.event.id, { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] });
  assert.equal(res.status, 201, res.text);
  expectError(await cancelOrder(w.buyer.token, res.body.order.id), 409, 'invalid_order_state');
});

test('cancelling an unknown order is 404', async () => {
  const w = await shop();
  expectError(await cancelOrder(w.buyer.token, crypto.randomUUID()), 404, 'not_found');
});
