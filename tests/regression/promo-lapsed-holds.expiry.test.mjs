// Addendum B part 1 with D29: a pending order past its hold is expired for
// every request from that moment, so its redemption no longer counts and no
// longer blocks its user, whether or not the sweeper has reached it. Orders
// with the code arrive at the moment the holds lapse. Needs a stack started
// with ORDER_HOLD_SECONDS between 1 and 5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, getOrder, mustOrder, mustPromo, order, pricedEvent, readPromo, together,
} from '../helpers/pricing.mjs';

const hold = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(hold >= 1 && hold <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROUNDS = 5;

async function world() {
  return pricedEvent({
    types: [
      { price_cents: 2000, quantity: 1000000, max_per_order: 10 },
      { price_cents: 3500, quantity: 1000000, max_per_order: 10 },
    ],
  });
}

const line = (w, i = 0) => [{ ticket_type_id: w.types[i].id, quantity: 1 }];

/** Waits until just before the latest hold of these orders ends. */
async function untilLapsing(orders, early = 150) {
  const end = Math.max(...orders.map((r) => Date.parse(r.body.order.expires_at)));
  const wait = end - Date.now() - early;
  if (wait > 0) await sleep(wait);
  return end;
}

test('orders arriving while the holds lapse: never above the maximum, and the places come back', { skip }, async () => {
  const w = await world();
  const users = await together(30, () => registerUser());
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 3 });
    // The holders order the other ticket type, so releasing their lapsed
    // orders needs a ticket type the new orders did not name.
    const held = await together(3, (i) => mustOrder(users[i].token, w.event.id, line(w, 1), { promo: p.code }));
    const end = await untilLapsing(held);

    // Three waves across the moment of expiry.
    const waves = [];
    for (let wave = 0; wave < 3; wave++) {
      waves.push(together(6, (i) => order(users[3 + wave * 6 + i].token, w.event.id, line(w, 0), { promo: p.code })));
      await sleep(150);
    }
    const results = (await Promise.all(waves)).flat();
    for (const r of results) {
      assert.ok(
        r.status === 201 || (r.status === 409 && r.body?.error?.code === 'promo_code_exhausted'),
        `round ${round}: ${brief(r)}`,
      );
    }
    const accepted = results.filter((r) => r.status === 201);
    assert.ok(accepted.length <= 3, `round ${round}: ${accepted.length} orders accepted on a code with 3 places`);
    for (const r of accepted) {
      assert.ok(Date.parse(r.body.order.created_at) >= end - 1000, `round ${round}: accepted before a place was free`);
    }
    const after = await readPromo(w.owner.token, w, p.id);
    assert.ok(after.redemptions <= 3, `round ${round}: redemptions ${after.redemptions}`);

    // After the expiry every place is usable again.
    await sleep(Math.max(0, end + 1100 - Date.now()));
    const late = await together(6, (i) => order(users[21 + i].token, w.event.id, line(w, 0), { promo: p.code }));
    const total = accepted.length + late.filter((r) => r.status === 201).length;
    assert.equal(total, 3, `round ${round}: all 3 places were taken again, no more`);
    for (const r of held) {
      const read = await getOrder(users[held.indexOf(r)].token, r.body.order.id);
      assert.equal(read.body.order.status, 'expired', `round ${round}: ${brief(read)}`);
    }
  }
});

test('a user whose order has just lapsed can use the code again at once, exactly once', { skip }, async () => {
  const w = await world();
  for (let round = 0; round < ROUNDS; round++) {
    // A new code each round: the order left pending by the round before used another code.
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const first = await mustOrder(w.buyer.token, w.event.id, line(w, 1), { promo: p.code });
    const end = Date.parse(first.body.order.expires_at);
    await sleep(Math.max(0, end + 20 - Date.now()));
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 0, `round ${round}: a lapsed order is not counted`);
    const again = await together(5, () => order(w.buyer.token, w.event.id, line(w, 0), { promo: p.code }));
    for (const r of again) {
      assert.ok(
        r.status === 201 || (r.status === 409 && r.body?.error?.code === 'promo_code_already_used'),
        `round ${round}: ${brief(r)}`,
      );
    }
    assert.equal(again.filter((r) => r.status === 201).length, 1, `round ${round}`);
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1, `round ${round}`);
  }
});
