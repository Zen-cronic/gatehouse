// Addendum B part 1: codes that don't work. The four invalid_promo_code
// cases share one message; exhausted and already used are 409s (B4 order).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, expectErr, isoIn, mustOrder, mustPromo, order, patchPromo, pricedEvent, promoCode, readPromo,
} from '../helpers/pricing.mjs';

async function world(quantity = 20) {
  return pricedEvent({ types: [{ price_cents: 2000, quantity }, { price_cents: 1000, quantity }] });
}

async function remaining(w, ttId) {
  const res = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(res.status, 200, brief(res));
  return res.body.ticket_types.find((t) => t.id === ttId).remaining;
}

describe('400 invalid_promo_code', () => {
  test('all four cases, with one message, and nothing held or counted', async () => {
    const w = await world();
    const v = await world();
    const [a, b] = w.types;
    const inactive = await mustPromo(w.owner.token, w, { active: false });
    const notYet = await mustPromo(w.owner.token, w, { starts_at: isoIn(86400) });
    const over = await mustPromo(w.owner.token, w, { starts_at: isoIn(-7200), ends_at: isoIn(-3600) });
    const onlyB = await mustPromo(w.owner.token, w, { ticket_type_ids: [b.id] });
    const elsewhere = await mustPromo(v.owner.token, v);
    const line = [{ ticket_type_id: a.id, quantity: 1 }];

    const cases = [
      ['unknown code', promoCode('NOPE')],
      ["another event's code", elsewhere.code],
      ['inactive', inactive.code],
      ['before starts_at', notYet.code],
      ['after ends_at', over.code],
      ['applies to no ticket type in the order', onlyB.code],
    ];
    const messages = new Set();
    for (const [label, code] of cases) {
      const res = await order(w.buyer.token, w.event.id, line, { promo: code });
      assert.equal(res.status, 400, `${label}: ${brief(res)}`);
      assert.equal(res.body?.error?.code, 'invalid_promo_code', `${label}: ${brief(res)}`);
      messages.add(res.body.error.message);
    }
    assert.equal(messages.size, 1, 'all four cases use the same message');
    assert.equal(await remaining(w, a.id), 20, 'nothing held');
    for (const p of [inactive, notYet, over, onlyB]) {
      assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 0, 'nothing counted');
    }
    assert.equal((await readPromo(v.owner.token, v, elsewhere.id)).redemptions, 0);
  });

  test('a code set inactive by PATCH stops working; set active again it works', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    assert.equal((await patchPromo(w.owner.token, w, p.id, { active: false })).status, 200);
    const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
    expectErr(await order(w.buyer.token, w.event.id, line, { promo: p.code }), 400, 'invalid_promo_code');
    assert.equal((await patchPromo(w.owner.token, w, p.id, { active: true })).status, 200);
    await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
  });

  test('a code whose ends_at is moved into the past stops working', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { starts_at: isoIn(-7200), ends_at: isoIn(86400) });
    assert.equal((await patchPromo(w.owner.token, w, p.id, { ends_at: isoIn(-60) })).status, 200);
    expectErr(await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code }), 400, 'invalid_promo_code');
  });

  test('B4: invalid_promo_code comes before sold_out', async () => {
    const w = await world(1);
    const other = await registerUser();
    await mustOrder(other.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }]);
    expectErr(await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: promoCode('GONE') }), 400, 'invalid_promo_code');
  });
});

describe('409 promo_code_exhausted', () => {
  test('a code at max_redemptions is refused for everyone else, and nothing is held', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 2 });
    const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
    for (let i = 0; i < 2; i++) await mustOrder((await registerUser()).token, w.event.id, line, { promo: p.code });
    expectErr(await order(w.buyer.token, w.event.id, line, { promo: p.code }), 409, 'promo_code_exhausted');
    assert.equal(await remaining(w, w.types[0].id), 18, 'only the two orders hold stock');
    assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 2);
    // The same user can still order without the code.
    await mustOrder(w.buyer.token, w.event.id, line);
  });

  test('B4: promo_code_exhausted comes before sold_out', async () => {
    const w = await world(1);
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    await mustOrder((await registerUser()).token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code });
    expectErr(await order(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code }), 409, 'promo_code_exhausted');
  });

  test('raising max_redemptions by PATCH lets the next order through', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
    await mustOrder((await registerUser()).token, w.event.id, line, { promo: p.code });
    expectErr(await order(w.buyer.token, w.event.id, line, { promo: p.code }), 409, 'promo_code_exhausted');
    assert.equal((await patchPromo(w.owner.token, w, p.id, { max_redemptions: 2 })).status, 200);
    await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
  });
});

describe('409 promo_code_already_used', () => {
  test('B4: a second order while the first is pending; already used comes before exhausted', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
    await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
    const res = await order(w.buyer.token, w.event.id, line, { promo: p.code.toLowerCase() });
    expectErr(res, 409, 'promo_code_already_used');
  });

  test('order sales_closed comes before already used (B4)', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w);
    const line = [{ ticket_type_id: w.types[0].id, quantity: 1 }];
    await mustOrder(w.buyer.token, w.event.id, line, { promo: p.code });
    const closed = await api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.types[0].id}`, {
      token: w.owner.token, body: { sales_end: isoIn(-60), sales_start: isoIn(-7200) },
    });
    assert.equal(closed.status, 200, brief(closed));
    expectErr(await order(w.buyer.token, w.event.id, line, { promo: p.code }), 409, 'sales_closed');
  });
});
