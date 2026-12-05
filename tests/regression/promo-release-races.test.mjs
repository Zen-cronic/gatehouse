// Addendum B part 1, races around releasing a redemption. "If the order
// expires or is cancelled before it is paid, the redemption is released" and
// "max_redemptions must never be exceeded, and a user must never redeem a
// code twice, even when many orders with the same code arrive at once."
// Each race runs 10 rounds.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, buy, cancelEvent, cancelOrder, getOrder, mustOrder, mustPromo, order, pay, pricedEvent, readPromo, together,
} from '../helpers/pricing.mjs';

const ROUNDS = 10;
let w;
let users;

before(async () => {
  w = await pricedEvent({
    types: [
      { price_cents: 2000, quantity: 1000000, max_per_order: 10 },
      { price_cents: 3500, quantity: 1000000, max_per_order: 10 },
    ],
  });
  users = await together(24, () => registerUser());
});

const line = (i = 0) => [{ ticket_type_id: w.types[i].id, quantity: 1 }];
const LIVE = new Set(['pending', 'paid']);

async function liveOrders(results, tokens) {
  let live = 0;
  for (const [i, r] of results.entries()) {
    if (r.status !== 201) continue;
    const read = await getOrder(tokens[i], r.body.order.id);
    assert.equal(read.status, 200, brief(read));
    if (LIVE.has(read.body.order.status)) live += 1;
  }
  return live;
}

test('cancels and new orders at the same moment: the count is the live orders, never above the maximum', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 4 });
    const holders = users.slice(0, 4);
    const others = users.slice(4, 16);
    const held = [];
    for (const u of holders) held.push(await mustOrder(u.token, w.event.id, line(), { promo: p.code }));
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 4, `round ${round}`);

    const [cancels, fresh] = await Promise.all([
      together(4, (i) => cancelOrder(holders[i].token, held[i].body.order.id)),
      together(12, (i) => order(others[i].token, w.event.id, line(i % 2), { promo: p.code })),
    ]);
    for (const r of cancels) assert.equal(r.status, 200, `round ${round}: ${brief(r)}`);
    for (const r of fresh) {
      assert.ok(
        r.status === 201 || (r.status === 409 && r.body?.error?.code === 'promo_code_exhausted'),
        `round ${round}: ${brief(r)}`,
      );
    }
    const accepted = fresh.filter((r) => r.status === 201).length;
    const after = await readPromo(w.owner.token, w, p.id);
    assert.equal(after.redemptions, accepted, `round ${round}: every cancelled order released, every new one counted`);
    assert.ok(after.redemptions <= 4, `round ${round}: redemptions ${after.redemptions} above the maximum`);

    // Every place freed by a cancel can be taken afterwards, and no more.
    const late = await together(8, (i) => order(users[16 + i].token, w.event.id, line(), { promo: p.code }));
    assert.equal(late.filter((r) => r.status === 201).length, 4 - accepted, `round ${round}: free places are usable`);
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 4, `round ${round}`);
  }
});

test('one user cancels and orders again at the same moment: never two live orders with the code', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w);
    const u = users[round];
    const first = await mustOrder(u.token, w.event.id, line(), { promo: p.code });
    const [cancel, ...again] = await Promise.all([
      cancelOrder(u.token, first.body.order.id),
      ...Array.from({ length: 6 }, () => order(u.token, w.event.id, line(1), { promo: p.code })),
    ]);
    assert.equal(cancel.status, 200, `round ${round}: ${brief(cancel)}`);
    for (const r of again) {
      assert.ok(
        r.status === 201 || (r.status === 409 && r.body?.error?.code === 'promo_code_already_used'),
        `round ${round}: ${brief(r)}`,
      );
    }
    const accepted = again.filter((r) => r.status === 201).length;
    assert.ok(accepted <= 1, `round ${round}: ${accepted} orders by one user with one code`);
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, accepted, `round ${round}`);
  }
});

test('paying and cancelling the same order at the same moment: released only when the cancel wins', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const u = users[round];
    const first = await mustOrder(u.token, w.event.id, line(), { promo: p.code });
    const id = first.body.order.id;
    const [paid, cancelled] = await Promise.all([pay(u.token, id), cancelOrder(u.token, id)]);
    assert.equal([paid.status, cancelled.status].filter((s) => s === 200).length, 1, `round ${round}: ${brief(paid)} ${brief(cancelled)}`);
    const live = await liveOrders([first], [u.token]);
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, live, `round ${round}`);
    const next = await order(users[23].token, w.event.id, line(), { promo: p.code });
    if (live === 1) {
      assert.equal(next.status, 409, `round ${round}: ${brief(next)}`);
      assert.equal(next.body?.error?.code, 'promo_code_exhausted', `round ${round}: ${brief(next)}`);
    } else {
      assert.equal(next.status, 201, `round ${round}: ${brief(next)}`);
      assert.equal((await cancelOrder(users[23].token, next.body.order.id)).status, 200);
    }
  }
});

test('two codes on two ticket types, orders and cancels crossing: every request gets a normal answer', async () => {
  const a = await mustPromo(w.owner.token, w);
  const b = await mustPromo(w.owner.token, w);
  for (let round = 0; round < ROUNDS; round++) {
    const made = await together(16, (i) =>
      order(users[i].token, w.event.id, [...line(i % 2), ...(i % 4 === 0 ? line(1 - (i % 2)) : [])], { promo: i % 3 === 0 ? a.code : b.code }),
    );
    for (const r of made) assert.equal(r.status, 201, `round ${round}: ${brief(r)}`);
    const undone = await together(16, (i) => cancelOrder(users[i].token, made[i].body.order.id));
    for (const r of undone) assert.equal(r.status, 200, `round ${round}: ${brief(r)}`);
    assert.equal((await readPromo(w.owner.token, w, a.id)).redemptions, 0, `round ${round}`);
    assert.equal((await readPromo(w.owner.token, w, b.id)).redemptions, 0, `round ${round}`);
  }
});

test('an event cancellation releases the redemptions of pending orders and keeps those of paid orders', async () => {
  const v = await pricedEvent({ types: [{ price_cents: 2000, quantity: 50 }] });
  const p = await mustPromo(v.owner.token, v);
  const one = [{ ticket_type_id: v.types[0].id, quantity: 1 }];
  const pending = await mustOrder(users[0].token, v.event.id, one, { promo: p.code });
  await buy(users[1].token, v.event.id, one, { promo: p.code });
  assert.equal((await readPromo(v.owner.token, v, p.id)).redemptions, 2);
  const cancelled = await cancelEvent(v.owner.token, v.org.id, v.event.id);
  assert.equal(cancelled.status, 200, brief(cancelled));
  const read = await getOrder(users[0].token, pending.body.order.id);
  assert.equal(read.body.order.status, 'cancelled', brief(read));
  assert.equal((await readPromo(v.owner.token, v, p.id)).redemptions, 1, 'the paid order was refunded, which releases nothing');
});
