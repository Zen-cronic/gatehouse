// Addendum B part 1: listing and editing promo codes; there is no delete.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, expectErr, isoIn, mustOrder, mustPromo, patchPromo, pricedEvent, promoPath, promosPath, readPromo,
} from '../helpers/pricing.mjs';

async function world() {
  return pricedEvent({ types: [{ price_cents: 2000, quantity: 50 }] });
}

describe('list', () => {
  test('paginated, oldest first, only this event', async () => {
    const w = await world();
    const v = await pricedEvent();
    const made = [];
    for (let i = 0; i < 3; i++) made.push(await mustPromo(w.owner.token, w));
    await mustPromo(v.owner.token, v);

    const first = await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=2`, { token: w.owner.token });
    assert.equal(first.status, 200, brief(first));
    assert.deepEqual(Object.keys(first.body).sort(), ['items', 'next_cursor'], brief(first));
    assert.equal(first.body.items.length, 2, brief(first));
    assert.equal(typeof first.body.next_cursor, 'string', brief(first));

    const cursor = encodeURIComponent(first.body.next_cursor);
    const second = await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=2&cursor=${cursor}`, { token: w.owner.token });
    assert.equal(second.status, 200, brief(second));
    assert.equal(second.body.next_cursor, null, brief(second));
    const ids = [...first.body.items, ...second.body.items].map((p) => p.id);
    assert.deepEqual(ids, made.map((p) => p.id), 'creation order, nothing from another event');
    for (const p of [...first.body.items, ...second.body.items]) {
      for (const k of ['id', 'code', 'discount_type', 'discount_value', 'max_redemptions', 'active', 'redemptions', 'created_at']) {
        assert.ok(k in p, `list item has ${k}`);
      }
    }
  });

  test('an event with no codes lists nothing', async () => {
    const w = await world();
    const res = await api('GET', promosPath(w.org.id, w.event.id), { token: w.owner.token });
    assert.equal(res.status, 200, brief(res));
    assert.deepEqual(res.body, { items: [], next_cursor: null });
  });

  test('limit 0 and a made-up cursor are 400', async () => {
    const w = await world();
    expectErr(await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=0`, { token: w.owner.token }), 400, 'validation_error');
    expectErr(await api('GET', `${promosPath(w.org.id, w.event.id)}?cursor=not-a-cursor`, { token: w.owner.token }), 400, 'validation_error');
  });
});

describe('PATCH', () => {
  test('changes max_redemptions, ends_at and active, and nothing else', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { discount_type: 'amount', discount_value: 300, max_redemptions: 3 });
    const endsAt = isoIn(7 * 86400);
    const res = await patchPromo(w.owner.token, w, p.id, { max_redemptions: 10, ends_at: endsAt, active: false });
    assert.equal(res.status, 200, brief(res));
    const q = res.body.promo_code;
    assert.equal(q.id, p.id);
    assert.equal(q.max_redemptions, 10);
    assert.equal(q.ends_at, endsAt);
    assert.equal(q.active, false);
    assert.equal(q.code, p.code);
    assert.equal(q.discount_type, 'amount');
    assert.equal(q.discount_value, 300);
    assert.equal(q.created_at, p.created_at);
    assert.equal((await readPromo(w.owner.token, w, p.id)).active, false, 'the list shows the change');
  });

  test('each field alone; max_redemptions null makes it unlimited; active back to true', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 3, active: false });
    const a = await patchPromo(w.owner.token, w, p.id, { active: true });
    assert.equal(a.status, 200, brief(a));
    assert.equal(a.body.promo_code.active, true);
    assert.equal(a.body.promo_code.max_redemptions, 3, 'unsent field kept');
    const m = await patchPromo(w.owner.token, w, p.id, { max_redemptions: null });
    assert.equal(m.status, 200, brief(m));
    assert.equal(m.body.promo_code.max_redemptions, null);
  });

  for (const [label, body] of [
    ['code', { code: 'NEWCODE1' }],
    ['discount_type', { discount_type: 'amount' }],
    ['discount_value', { discount_value: 50 }],
    ['ticket_type_ids', { ticket_type_ids: [] }],
    ['starts_at', { starts_at: '2027-01-01T00:00:00Z' }],
    ['redemptions', { redemptions: 0 }],
    ['an allowed field with a forbidden one', { active: false, code: 'NEWCODE2' }],
  ]) {
    test(`400 when the body has ${label}, and nothing changes`, async () => {
      const w = await world();
      const p = await mustPromo(w.owner.token, w);
      expectErr(await patchPromo(w.owner.token, w, p.id, body), 400, 'validation_error');
      const after = await readPromo(w.owner.token, w, p.id);
      assert.deepEqual(after, p, 'unchanged');
    });
  }

  for (const [label, body] of [
    ['max_redemptions 0', { max_redemptions: 0 }],
    ['max_redemptions a string', { max_redemptions: '4' }],
    ['active a number', { active: 1 }],
    ['ends_at not a timestamp', { ends_at: 'soon' }],
  ]) {
    test(`400 for ${label}`, async () => {
      const w = await world();
      const p = await mustPromo(w.owner.token, w);
      expectErr(await patchPromo(w.owner.token, w, p.id, body), 400, 'validation_error');
    });
  }

  test('D22: ends_at before the stored starts_at is 400', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { starts_at: isoIn(7200), ends_at: isoIn(86400) });
    expectErr(await patchPromo(w.owner.token, w, p.id, { ends_at: isoIn(3600) }), 400, 'validation_error');
  });

  test('lowering max_redemptions below the current redemptions is 409 max_redemptions_below_used', async () => {
    const w = await world();
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 5 });
    for (let i = 0; i < 2; i++) {
      const u = await registerUser();
      await mustOrder(u.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code });
    }
    expectErr(await patchPromo(w.owner.token, w, p.id, { max_redemptions: 1 }), 409, 'max_redemptions_below_used');
    assert.equal((await readPromo(w.owner.token, w, p.id)).max_redemptions, 5, 'unchanged after the 409');
    const eq = await patchPromo(w.owner.token, w, p.id, { max_redemptions: 2 });
    assert.equal(eq.status, 200, `equal to the count is allowed, ${brief(eq)}`);
    assert.equal(eq.body.promo_code.redemptions, 2);
  });

  test('an unknown promo id, or a code of another event, is 404', async () => {
    const w = await world();
    const v = await world();
    const other = await mustPromo(v.owner.token, v);
    expectErr(await patchPromo(w.owner.token, w, '00000000-0000-4000-8000-000000000000', { active: false }), 404, 'not_found');
    expectErr(await patchPromo(w.owner.token, w, other.id, { active: false }), 404, 'not_found');
  });
});

test('promo codes cannot be deleted: DELETE is 404 and the code stays', async () => {
  const w = await world();
  const p = await mustPromo(w.owner.token, w);
  expectErr(await api('DELETE', promoPath(w.org.id, w.event.id, p.id), { token: w.owner.token }), 404, 'not_found');
  assert.equal((await readPromo(w.owner.token, w, p.id)).id, p.id);
});
