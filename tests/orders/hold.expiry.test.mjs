// Holds that lapse. These wait for real time, so they run only when
// ORDER_HOLD_SECONDS is between 1 and 5 here and in the stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { shop, pendingOrder, pay, cancelOrder, getOrder, postOrder, remainingOf, GOOD_CARD, DECLINED_CARD } from '../helpers/orders.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

// Waits until just past the order's expires_at.
async function untilExpired(order) {
  const wait = Date.parse(order.expires_at) - Date.now() + 1100;
  if (wait > 0) await sleep(wait);
}

async function pollStatus(token, orderId, want, ms = 5000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await getOrder(token, orderId);
    if (last.body?.order?.status === want) return last;
    await sleep(200);
  }
  return last;
}

test('D29: paying after expires_at is 409 invalid_order_state', { skip }, async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  await untilExpired(o);
  expectError(await pay(w.buyer.token, o.id, { card_number: GOOD_CARD }), 409, 'invalid_order_state');
});

test('D29: the declined card after expires_at is also 409 invalid_order_state', { skip }, async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  await untilExpired(o);
  expectError(await pay(w.buyer.token, o.id, { card_number: DECLINED_CARD }), 409, 'invalid_order_state');
});

test('D29: cancelling after expires_at is 409 invalid_order_state', { skip }, async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  await untilExpired(o);
  expectError(await cancelOrder(w.buyer.token, o.id), 409, 'invalid_order_state');
});

test('an unpaid order past expires_at becomes expired', { skip }, async () => {
  const w = await shop();
  const o = await pendingOrder(w);
  await untilExpired(o);
  const read = await pollStatus(w.buyer.token, o.id, 'expired');
  assert.equal(read.body.order.status, 'expired');
  assert.deepEqual(read.body.tickets, []);
});

test('D29: remaining recovers as soon as the hold lapses', { skip }, async () => {
  const w = await shop({ quantity: 5 });
  const o = await pendingOrder(w, w.buyer, 3);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 2);
  await untilExpired(o);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 5);
});

test('D29: expired stock can be ordered by someone else at once', { skip }, async () => {
  const w = await shop({ quantity: 1 });
  const o = await pendingOrder(w);
  const late = await registerUser();
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] };
  expectError(await postOrder(late.token, w.event.id, body), 409, 'sold_out');
  await untilExpired(o);
  const res = await postOrder(late.token, w.event.id, body);
  assert.equal(res.status, 201, res.text);
});

test('a paid order does not expire and keeps its stock', { skip }, async () => {
  const w = await shop({ quantity: 5 });
  const o = await pendingOrder(w, w.buyer, 2);
  assert.equal((await pay(w.buyer.token, o.id, { card_number: GOOD_CARD })).status, 200);
  await untilExpired(o);
  await sleep(1000);
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.status, 'paid');
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 3);
});

test('D29: pay and cancel within 100 ms after expires_at are both 409, with no payment and stock back', { skip }, async () => {
  const w = await shop({ quantity: 5 });
  const a = await pendingOrder(w, w.buyer, 1);
  const b = await pendingOrder(w, w.buyer, 2);
  const deadline = Math.max(Date.parse(a.expires_at), Date.parse(b.expires_at));
  const wait = deadline - Date.now() + 20;
  if (wait > 0) await sleep(wait);
  const sentAt = Date.now();
  const [p, c] = await Promise.all([
    pay(w.buyer.token, a.id, { card_number: GOOD_CARD }),
    cancelOrder(w.buyer.token, b.id),
  ]);
  assert.ok(sentAt - deadline < 100, `requests sent ${sentAt - deadline} ms after expires_at`);
  expectError(p, 409, 'invalid_order_state');
  expectError(c, 409, 'invalid_order_state');
  const ledger = await api('GET', `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token });
  assert.equal(ledger.status, 200, ledger.text);
  assert.equal(ledger.body.items.filter((e) => e.type === 'payment').length, 0, 'no payment entry');
  assert.equal(ledger.body.summary.gross_cents, 0);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 5);
});
