// Addendum B part 1: how redemptions are counted and released, idempotency
// with a code, and waitlist promotions (which never use a code).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerUser } from '../helpers/fixtures.mjs';
import { eventually, joinWaitlist, ordersFor } from '../helpers/refunds.mjs';
import {
  assertOrderMoney, brief, cancelOrder, expectErr, getOrder, mustOrder, mustPay, mustPromo, order,
  pricedEvent, readPromo, refund,
} from '../helpers/pricing.mjs';

async function world(quantity = 30) {
  return pricedEvent({ types: [{ price_cents: 2000, quantity }] });
}
const line = (w, quantity = 1) => [{ ticket_type_id: w.types[0].id, quantity }];
const count = async (w, p) => (await readPromo(w.owner.token, w, p.id)).redemptions;

describe('counting', () => {
  test('one redemption per order from creation, whatever its size', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    await mustOrder(w.buyer.token, w.event.id, line(w, 5), { promo: p.code });
    assert.equal(await count(w, p), 1, 'counted while pending, once for five tickets');
    await mustOrder((await registerUser()).token, w.event.id, line(w, 2), { promo: p.code });
    assert.equal(await count(w, p), 2);
  });

  test('a paid order keeps blocking the same user', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const first = await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code });
    await mustPay(w.buyer.token, first.body.order.id);
    assert.equal(await count(w, p), 1, 'payment does not count again');
    expectErr(await order(w.buyer.token, w.event.id, line(w), { promo: p.code }), 409, 'promo_code_already_used');
  });

  test('cancelling a pending order releases the redemption: count down, code usable again', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const first = await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code });
    const c = await cancelOrder(w.buyer.token, first.body.order.id);
    assert.equal(c.status, 200, brief(c));
    assert.equal(await count(w, p), 0);
    const again = await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code });
    assert.equal(again.body.order.discount_cents, 200, brief(again));
    assert.equal(await count(w, p), 1);
  });

  test('a cancelled order frees an exhausted code for another user', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const first = await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code });
    const other = await registerUser();
    expectErr(await order(other.token, w.event.id, line(w), { promo: p.code }), 409, 'promo_code_exhausted');
    assert.equal((await cancelOrder(w.buyer.token, first.body.order.id)).status, 200);
    await mustOrder(other.token, w.event.id, line(w), { promo: p.code });
  });

  test('refunds never release a redemption', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const first = await mustOrder(w.buyer.token, w.event.id, line(w, 2), { promo: p.code });
    const paid = await mustPay(w.buyer.token, first.body.order.id);
    const r = await refund(w.owner.token, w.org.id, first.body.order.id, paid.body.tickets.map((t) => t.id));
    assert.equal(r.status, 201, brief(r));
    assert.equal(await count(w, p), 1, 'still counted');
    expectErr(await order(w.buyer.token, w.event.id, line(w), { promo: p.code }), 409, 'promo_code_already_used');
    expectErr(await order((await registerUser()).token, w.event.id, line(w), { promo: p.code }), 409, 'promo_code_exhausted');
  });

  test('a failed order (sold out) counts nothing and does not block the user', async () => {
    const w = await world(1);
    const p = await mustPromo(w.owner.token, w);
    expectErr(await order(w.buyer.token, w.event.id, line(w, 2), { promo: p.code }), 409, 'sold_out');
    assert.equal(await count(w, p), 0);
    await mustOrder(w.buyer.token, w.event.id, line(w, 1), { promo: p.code });
  });
});

describe('idempotency', () => {
  test('the same key and code replays the order without another redemption', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const key = `k-${randomUUID()}`;
    const first = await mustOrder(w.buyer.token, w.event.id, line(w, 2), { promo: p.code, key });
    const replay = await order(w.buyer.token, w.event.id, line(w, 2), { promo: p.code, key });
    assert.equal(replay.status, 201, brief(replay));
    assert.equal(replay.body.order.id, first.body.order.id, brief(replay));
    assert.equal(replay.body.order.discount_cents, first.body.order.discount_cents, brief(replay));
    assert.equal(await count(w, p), 1);
  });

  test('the same key with a different code is 409 idempotency_conflict', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const q = await mustPromo(w.owner.token, w);
    const key = `k-${randomUUID()}`;
    await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code, key });
    expectErr(await order(w.buyer.token, w.event.id, line(w), { promo: q.code, key }), 409, 'idempotency_conflict');
    assert.equal(await count(w, q), 0);
  });

  test('the same key with a code where there was none is 409 idempotency_conflict', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const key = `k-${randomUUID()}`;
    await mustOrder(w.buyer.token, w.event.id, line(w), { key });
    expectErr(await order(w.buyer.token, w.event.id, line(w), { promo: p.code, key }), 409, 'idempotency_conflict');
    assert.equal(await count(w, p), 0);
  });

  test('the same key without the code that was sent is 409 idempotency_conflict', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const key = `k-${randomUUID()}`;
    await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code, key });
    expectErr(await order(w.buyer.token, w.event.id, line(w), { key }), 409, 'idempotency_conflict');
  });

  test('a request refused for its code does not use up its key', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { active: false });
    const key = `k-${randomUUID()}`;
    expectErr(await order(w.buyer.token, w.event.id, line(w), { promo: p.code, key }), 400, 'invalid_promo_code');
    await mustOrder(w.buyer.token, w.event.id, line(w), { key });
  });
});

test('B3, B11: a waitlist promotion never uses a code', async () => {
  const w = await world(1);
  const p = await mustPromo(w.owner.token, w, { discount_type: 'percent', discount_value: 50 });
  const holder = await registerUser();
  const hold = await mustOrder(holder.token, w.event.id, line(w));
  const waiter = await registerUser();
  assert.equal((await joinWaitlist(waiter.token, w.event.id, w.types[0].id)).status, 201);
  assert.equal((await cancelOrder(holder.token, hold.body.order.id)).status, 200);
  const promoted = await eventually(async () => (await ordersFor(waiter.token, w.event.id, 'pending'))[0]);
  assert.ok(promoted, 'promoted');
  const read = await getOrder(waiter.token, promoted.id);
  assertOrderMoney(read, read.body.order, { subtotal: 2000, discount: 0, total: 2000 });
  assert.equal(await count(w, p), 0, 'no redemption');
  // The promoted user can still use the code on an order of their own later.
  assert.equal((await cancelOrder(waiter.token, promoted.id)).status, 200);
  await mustOrder(waiter.token, w.event.id, line(w), { promo: p.code });
});
