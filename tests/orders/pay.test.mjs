// Mock payments: the two cards, other values, paying twice, tickets issued.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import {
  shop, pendingOrder, pay, getOrder, cancelOrder, remainingOf, assertTicketShape,
  codeBits, UUID_RE, GOOD_CARD, DECLINED_CARD,
} from '../helpers/orders.mjs';

test('the success card returns 200 {order, tickets} with the order paid', async () => {
  const w = await shop({ price_cents: 2500 });
  const o = await pendingOrder(w, w.buyer, 2);
  const res = await pay(w.buyer.token, o.id, { card_number: GOOD_CARD });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.order.id, o.id);
  assert.equal(res.body.order.status, 'paid');
  assert.equal(res.body.order.total_cents, 5000);
  assert.equal(res.body.order.card_last4, '4242');
});

test('payment issues one valid ticket per unit, held by the buyer', async () => {
  const w = await shop();
  const o = await pendingOrder(w, w.buyer, 3);
  const res = await pay(w.buyer.token, o.id, { card_number: GOOD_CARD });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.tickets.length, 3);
  for (const t of res.body.tickets) {
    assertTicketShape(t);
    assert.equal(t.order_id, o.id);
    assert.equal(t.event_id, w.event.id);
    assert.equal(t.ticket_type_id, w.ticketType.id);
    assert.equal(t.status, 'valid');
    assert.equal(t.holder_email, w.buyer.email.toLowerCase());
    assert.equal(t.checked_in_at, null);
  }
});

test('D30: ticket codes are unique, not UUIDs, and carry at least 128 bits', async () => {
  const w = await shop();
  const o = await pendingOrder(w, w.buyer, 5);
  const res = await pay(w.buyer.token, o.id, { card_number: GOOD_CARD });
  assert.equal(res.status, 200, res.text);
  const codes = res.body.tickets.map((t) => t.code);
  assert.equal(new Set(codes).size, codes.length, 'codes are unique');
  for (const c of codes) {
    assert.equal(typeof c, 'string');
    assert.doesNotMatch(c, UUID_RE, 'a UUID is not enough');
    assert.ok(codeBits(c) >= 128, `code ${c.length} chars carries at least 128 bits`);
  }
});

test('the full card number is never returned, on pay or on read', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  const res = await pay(w.buyer.token, o.id, { card_number: GOOD_CARD });
  assert.equal(res.status, 200, res.text);
  assert.ok(!res.text.includes(GOOD_CARD), 'pay response has no full card number');
  const read = await getOrder(w.buyer.token, o.id);
  assert.ok(!read.text.includes(GOOD_CARD), 'order detail has no full card number');
  const list = await api('GET', '/api/me/orders', { token: w.buyer.token });
  assert.ok(!list.text.includes(GOOD_CARD), 'order list has no full card number');
});

test('the declined card is 402 payment_declined and the order stays pending', async () => {
  const w = await shop();
  const o = await pendingOrder(w, w.buyer, 2);
  expectError(await pay(w.buyer.token, o.id, { card_number: DECLINED_CARD }), 402, 'payment_declined');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.status, 200, read.text);
  assert.equal(read.body.order.status, 'pending');
  assert.deepEqual(read.body.tickets, []);
});

test('D28: a declined card leaves the hold unchanged, and a later good card pays', async () => {
  const w = await shop({ quantity: 10 });
  const o = await pendingOrder(w, w.buyer, 2);
  expectError(await pay(w.buyer.token, o.id, { card_number: DECLINED_CARD }), 402, 'payment_declined');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.expires_at, o.expires_at);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
  const ok = await pay(w.buyer.token, o.id, { card_number: GOOD_CARD });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.tickets.length, 2);
});

for (const [label, card] of [['a word', 'not-a-card'], ['a short string', '4242'], ['the success card with spaces', '4242 4242 4242 4242'], ['an empty string', '']]) {
  test(`${label} is 400 invalid_card`, async () => {
    const w = await shop();
    const o = await pendingOrder(w);
    expectError(await pay(w.buyer.token, o.id, { card_number: card }), 400, 'invalid_card');
    const read = await getOrder(w.buyer.token, o.id);
    assert.equal(read.body.order.status, 'pending');
  });
}

test('D28: a missing card_number is 400 validation_error', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  expectError(await pay(w.buyer.token, o.id, {}), 400, 'validation_error');
});

for (const [label, value] of [['a boolean', true], ['an object', { n: GOOD_CARD }], ['a list', [GOOD_CARD]], ['null', null]]) {
  test(`D28: card_number as ${label} is 400 validation_error`, async () => {
    const w = await shop();
    const o = await pendingOrder(w);
    expectError(await pay(w.buyer.token, o.id, { card_number: value }), 400, 'validation_error');
  });
}

test('D28: card_number as a JSON number is read as its digits', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  const res = await pay(w.buyer.token, o.id, { card_number: Number(GOOD_CARD) });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.order.status, 'paid');
});

test('paying twice is 409 invalid_order_state and issues no more tickets', async () => {
  const w = await shop();
  const o = await pendingOrder(w, w.buyer, 2);
  assert.equal((await pay(w.buyer.token, o.id, { card_number: GOOD_CARD })).status, 200);
  expectError(await pay(w.buyer.token, o.id, { card_number: GOOD_CARD }), 409, 'invalid_order_state');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.status, 'paid');
  assert.equal(read.body.tickets.length, 2);
});

test('paying a cancelled order is 409 invalid_order_state', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  assert.equal((await cancelOrder(w.buyer.token, o.id)).status, 200);
  expectError(await pay(w.buyer.token, o.id, { card_number: GOOD_CARD }), 409, 'invalid_order_state');
});

test('D1: an invalid card on a paid order is 400 invalid_card (400 before 409)', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  assert.equal((await pay(w.buyer.token, o.id, { card_number: GOOD_CARD })).status, 200);
  expectError(await pay(w.buyer.token, o.id, { card_number: '1111' }), 400, 'invalid_card');
});

test('D1: the declined card on a paid order is 409 invalid_order_state (402 only when all else passes)', async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  assert.equal((await pay(w.buyer.token, o.id, { card_number: GOOD_CARD })).status, 200);
  expectError(await pay(w.buyer.token, o.id, { card_number: DECLINED_CARD }), 409, 'invalid_order_state');
});

test('paying an unknown order is 404', async () => {
  const w = await shop();
  expectError(await pay(w.buyer.token, crypto.randomUUID(), { card_number: GOOD_CARD }), 404, 'not_found');
});
