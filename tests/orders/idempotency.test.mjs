// Idempotency-Key on order creation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { shop, addTicketType, postOrder, remainingOf } from '../helpers/orders.mjs';

const line = (tt, quantity) => ({ items: [{ ticket_type_id: tt.id, quantity }] });

async function myOrderCount(token) {
  const res = await api('GET', '/api/me/orders', { token });
  assert.equal(res.status, 200, res.text);
  return res.body.items.length;
}

test('a missing Idempotency-Key is 400 validation_error and creates nothing', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), null), 400, 'validation_error');
  assert.equal(await myOrderCount(w.buyer.token), 0);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), w.ticketType.quantity);
});

test('an empty Idempotency-Key is 400 validation_error', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), ''), 400, 'validation_error');
});

test('an Idempotency-Key of 256 characters is 400 validation_error', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), 'k'.repeat(256)), 400, 'validation_error');
});

test('an Idempotency-Key of 255 printable characters is accepted', async () => {
  const w = await shop();
  const res = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), 'K~!'.repeat(85));
  assert.equal(res.status, 201, res.text);
});

test('an Idempotency-Key with a non-ASCII character is 400 validation_error', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), `café-${uniq('k')}`), 400, 'validation_error');
});

test('the same key with the same body returns the original response and creates nothing new', async () => {
  const w = await shop({ quantity: 10 });
  const key = uniq('order');
  const first = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 2), key);
  assert.equal(first.status, 201, first.text);
  const second = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 2), key);
  assert.equal(second.status, 201, second.text);
  assert.equal(second.body.order.id, first.body.order.id);
  assert.equal(second.body.order.total_cents, first.body.order.total_cents);
  assert.equal(await myOrderCount(w.buyer.token), 1);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
});

test('a replay with lines reordered and split is the same body', async () => {
  const w = await shop({ quantity: 10 });
  const b = await addTicketType(w, { name: 'Mezzanine', quantity: 10 });
  const key = uniq('order');
  const first = await postOrder(w.buyer.token, w.event.id, { items: [
    { ticket_type_id: w.ticketType.id, quantity: 3 },
    { ticket_type_id: b.id, quantity: 1 },
  ] }, key);
  assert.equal(first.status, 201, first.text);
  const second = await postOrder(w.buyer.token, w.event.id, { items: [
    { ticket_type_id: b.id, quantity: 1 },
    { ticket_type_id: w.ticketType.id, quantity: 1 },
    { ticket_type_id: w.ticketType.id, quantity: 2 },
  ] }, key);
  assert.equal(second.status, 201, second.text);
  assert.equal(second.body.order.id, first.body.order.id);
  assert.equal(await myOrderCount(w.buyer.token), 1);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 7);
});

test('the same key with a different body is 409 idempotency_conflict', async () => {
  const w = await shop();
  const key = uniq('order');
  assert.equal((await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key)).status, 201);
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 2), key), 409, 'idempotency_conflict');
  assert.equal(await myOrderCount(w.buyer.token), 1);
});

test('D26: the same key on another event is 409 idempotency_conflict', async () => {
  const w = await shop();
  const other = await shop();
  const key = uniq('order');
  assert.equal((await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key)).status, 201);
  expectError(await postOrder(w.buyer.token, other.event.id, line(other.ticketType, 1), key), 409, 'idempotency_conflict');
});

test('a failed request does not use up its key', async () => {
  const w = await shop({ quantity: 10, max_per_order: 3 });
  const key = uniq('order');
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 4), key), 400, 'max_per_order_exceeded');
  const ok = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 2), key);
  assert.equal(ok.status, 201, ok.text);
});

test('a sold_out request does not use up its key: the same body succeeds once stock is back', async () => {
  const w = await shop({ quantity: 2 });
  const holder = await registerUser();
  const held = await postOrder(holder.token, w.event.id, line(w.ticketType, 2));
  assert.equal(held.status, 201, held.text);
  const key = uniq('order');
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key), 409, 'sold_out');
  const c = await api('POST', `/api/orders/${held.body.order.id}/cancel`, { token: holder.token });
  assert.equal(c.status, 200, c.text);
  const retry = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(retry.status, 201, retry.text);
});

test('two users may use the same key', async () => {
  const w = await shop({ quantity: 10 });
  const other = await registerUser();
  const key = uniq('shared');
  const a = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  const b = await postOrder(other.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(a.status, 201, a.text);
  assert.equal(b.status, 201, b.text);
  assert.notEqual(a.body.order.id, b.body.order.id);
  assert.equal(b.body.order.user_id, other.user.id);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
});

test('D25: a replay returns the original 201 even after the stock is gone', async () => {
  const w = await shop({ quantity: 1 });
  const key = uniq('order');
  const first = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(first.status, 201, first.text);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 0);
  const replay = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(replay.status, 201, replay.text);
  assert.equal(replay.body.order.id, first.body.order.id);
});

test('D26: a replay after payment returns the stored original response (pending, no tickets)', async () => {
  const w = await shop({ quantity: 5 });
  const key = uniq('order');
  const first = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(first.status, 201, first.text);
  const paid = await api('POST', `/api/orders/${first.body.order.id}/pay`, {
    token: w.buyer.token, body: { card_number: '4242424242424242' },
  });
  assert.equal(paid.status, 200, paid.text);
  const replay = await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1), key);
  assert.equal(replay.status, 201, replay.text);
  assert.deepEqual(replay.body, first.body);
  assert.equal(replay.body.order.status, 'pending');
  assert.deepEqual(replay.body.tickets, []);
  assert.equal(await myOrderCount(w.buyer.token), 1);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 4);
});
