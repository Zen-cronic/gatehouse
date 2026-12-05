// Addendum B part 1: an expired order releases its redemption. These wait for
// real time, so they run only when ORDER_HOLD_SECONDS is between 1 and 5 here
// and in the stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { registerUser } from '../helpers/fixtures.mjs';
import { brief, expectErr, getOrder, mustOrder, mustPromo, order, pricedEvent, readPromo } from '../helpers/pricing.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

async function untilExpired(o) {
  const wait = Date.parse(o.expires_at) - Date.now() + 1100;
  if (wait > 0) await sleep(wait);
}

async function pollCount(w, p, want, ms = 5000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = (await readPromo(w.owner.token, w, p.id)).redemptions;
    if (last === want) return last;
    await sleep(200);
  }
  return last;
}

test('an expired order releases its redemption: the count goes down', { skip }, async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }] });
  const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
  const first = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code });
  assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1);
  await untilExpired(first.body.order);
  assert.equal(await pollCount(w, p, 0), 0, 'count back to 0 after expiry');
  const read = await getOrder(w.buyer.token, first.body.order.id);
  assert.equal(read.body.order.status, 'expired', brief(read));
});

test('the same user can use the code again once their order has expired', { skip }, async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }] });
  const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
  const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
  const first = await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
  await untilExpired(first.body.order);
  const again = await order(w.buyer.token, w.event.id, line, { promo: p.code });
  assert.equal(again.status, 201, brief(again));
  assert.equal(again.body.order.discount_cents, 200, brief(again));
  assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1);
});

test('an exhausted code frees up for another user once the order holding it expires', { skip }, async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }] });
  const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
  const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
  const first = await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
  const other = await registerUser();
  expectErr(await order(other.token, w.event.id, line, { promo: p.code }), 409, 'promo_code_exhausted');
  await untilExpired(first.body.order);
  const res = await order(other.token, w.event.id, line, { promo: p.code });
  assert.equal(res.status, 201, brief(res));
});
