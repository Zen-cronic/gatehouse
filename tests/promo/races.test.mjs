// Addendum B part 1: "max_redemptions must never be exceeded, and a user must
// never redeem a code twice, even when many orders with the same code arrive
// at once." Each race runs 10 rounds.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, mustPromo, order, patchPromo, pricedEvent, readPromo, together,
} from '../helpers/pricing.mjs';

const ROUNDS = 10;
let w;
let users;

before(async () => {
  w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 1000000, max_per_order: 10 }] });
  users = await together(30, () => registerUser());
});

const line = () => [{ ticket_type_id: w.types[0].id, quantity: 1 }];

function tally(results) {
  const out = {};
  for (const r of results) {
    const k = r.status === 201 ? '201' : `${r.status} ${r.body?.error?.code}`;
    out[k] = (out[k] || 0) + 1;
  }
  return JSON.stringify(out);
}

test('30 users, max_redemptions 5, all at once: exactly 5 orders, redemptions 5', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 5 });
    const results = await together(30, (i) => order(users[i].token, w.event.id, line(), { promo: p.code }));
    const ok = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status !== 201);
    assert.equal(ok.length, 5, `round ${round}: ${tally(results)}`);
    for (const r of refused) {
      assert.equal(r.status, 409, `round ${round}: ${brief(r)}`);
      assert.equal(r.body?.error?.code, 'promo_code_exhausted', `round ${round}: ${brief(r)}`);
    }
    for (const r of ok) assert.equal(r.body.order.discount_cents, 200, brief(r));
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 5, `round ${round}`);
  }
});

test('one user, 10 orders with the same code and different keys at once: exactly one', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w);
    const u = users[round];
    const results = await together(10, () => order(u.token, w.event.id, line(), { promo: p.code }));
    const ok = results.filter((r) => r.status === 201);
    assert.equal(ok.length, 1, `round ${round}: ${tally(results)}`);
    for (const r of results.filter((x) => x.status !== 201)) {
      assert.equal(r.status, 409, `round ${round}: ${brief(r)}`);
      assert.equal(r.body?.error?.code, 'promo_code_already_used', `round ${round}: ${brief(r)}`);
    }
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1, `round ${round}`);
  }
});

test('lowering max_redemptions while orders arrive never leaves redemptions above it', async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 30 });
    const caps = [12, 8, 5, 3];
    const [orders, patches] = await Promise.all([
      together(20, (i) => order(users[i].token, w.event.id, line(), { promo: p.code })),
      Promise.all(caps.map((cap) => patchPromo(w.owner.token, w, p.id, { max_redemptions: cap }))),
    ]);
    for (const r of patches) {
      assert.ok(
        r.status === 200 || (r.status === 409 && r.body?.error?.code === 'max_redemptions_below_used'),
        `round ${round} patch: ${brief(r)}`,
      );
    }
    for (const r of orders) {
      assert.ok(
        r.status === 201 || (r.status === 409 && r.body?.error?.code === 'promo_code_exhausted'),
        `round ${round} order: ${brief(r)}`,
      );
    }
    const after = await readPromo(w.owner.token, w, p.id);
    const ok = orders.filter((r) => r.status === 201).length;
    assert.equal(after.redemptions, ok, `round ${round}: every accepted order counts once`);
    assert.ok(after.max_redemptions === null || after.redemptions <= after.max_redemptions,
      `round ${round}: redemptions ${after.redemptions} above max ${after.max_redemptions}`);
    assert.ok(caps.includes(after.max_redemptions) || after.max_redemptions === 30, `round ${round}`);
  }
});
