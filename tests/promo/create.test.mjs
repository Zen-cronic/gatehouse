// Addendum B part 1: creating a promo code, every field rule.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  brief, createPromo, expectErr, isoIn, mustPromo, pricedEvent, promoCode,
} from '../helpers/pricing.mjs';

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const base = (overrides = {}) => ({ code: promoCode(), discount_type: 'percent', discount_value: 10, ...overrides });

async function world() {
  return pricedEvent({ types: [{ price_cents: 2000 }, { price_cents: 1000 }] });
}

describe('a valid code', () => {
  test('201 {promo_code} with every field, defaults and a redemption count of 0', async () => {
    const w = await world();
    const code = promoCode('SPRING');
    const res = await createPromo(w.owner.token, w, { code, discount_type: 'amount', discount_value: 500 });
    assert.equal(res.status, 201, brief(res));
    const p = res.body.promo_code;
    assert.equal(typeof p.id, 'string', brief(res));
    assert.equal(p.code, code);
    assert.equal(p.discount_type, 'amount');
    assert.equal(p.discount_value, 500);
    assert.equal(p.max_redemptions, null, 'null means unlimited');
    assert.equal(p.active, true, 'active defaults to true');
    assert.equal(p.redemptions, 0);
    assert.match(p.created_at, TS);
  });

  test('B10: the code is returned in upper case', async () => {
    const w = await world();
    const lower = promoCode('early').toLowerCase();
    const p = await mustPromo(w.owner.token, w, { code: lower });
    assert.equal(p.code, lower.toUpperCase());
  });

  test('every optional field is stored and returned', async () => {
    const w = await world();
    const startsAt = isoIn(-3600);
    const endsAt = isoIn(86400);
    const p = await mustPromo(w.owner.token, w, {
      max_redemptions: 7, ticket_type_ids: [w.types[1].id], starts_at: startsAt, ends_at: endsAt, active: false,
    });
    assert.equal(p.max_redemptions, 7);
    assert.deepEqual(p.ticket_type_ids, [w.types[1].id]);
    assert.equal(p.starts_at, startsAt);
    assert.equal(p.ends_at, endsAt);
    assert.equal(p.active, false);
  });

  for (const [label, code] of [['4 characters', 'AB-1'], ['32 characters', 'A'.repeat(31) + '9'], ['digits only', '20262026']]) {
    test(`accepts a code of ${label}`, async () => {
      const w = await world();
      const res = await createPromo(w.owner.token, w, base({ code }));
      assert.equal(res.status, 201, brief(res));
    });
  }

  for (const [type, value] of [['percent', 1], ['percent', 100], ['amount', 1], ['amount', 100000000]]) {
    test(`accepts ${type} ${value}`, async () => {
      const w = await world();
      const res = await createPromo(w.owner.token, w, base({ discount_type: type, discount_value: value }));
      assert.equal(res.status, 201, brief(res));
      assert.equal(res.body.promo_code.discount_value, value, brief(res));
    });
  }

  test('an empty ticket_type_ids is accepted', async () => {
    const w = await world();
    const res = await createPromo(w.owner.token, w, base({ ticket_type_ids: [] }));
    assert.equal(res.status, 201, brief(res));
  });
});

describe('uniqueness', () => {
  test('the same code in another case on the same event is 409 promo_code_taken', async () => {
    const w = await world();
    const code = promoCode('VIP');
    await mustPromo(w.owner.token, w, { code });
    expectErr(await createPromo(w.owner.token, w, base({ code: code.toLowerCase() })), 409, 'promo_code_taken');
    expectErr(await createPromo(w.owner.token, w, base({ code })), 409, 'promo_code_taken');
  });

  test('the same code is allowed on another event', async () => {
    const w = await world();
    const v = await world();
    const code = promoCode('TWIN');
    await mustPromo(w.owner.token, w, { code });
    const res = await createPromo(v.owner.token, v, base({ code }));
    assert.equal(res.status, 201, brief(res));
  });
});

describe('400 validation_error', () => {
  const CASES = [
    ['code missing', { code: undefined }],
    ['code of 3 characters', { code: 'AB1' }],
    ['code of 33 characters', { code: 'A'.repeat(33) }],
    ['code with an underscore', { code: 'SUMMER_25' }],
    ['code with a space inside', { code: 'SUMMER 25' }],
    ['B10: code with surrounding spaces', { code: ' SUMMER25 ' }],
    ['code with a dot', { code: 'SUMMER.25' }],
    ['code that is a number', { code: 12345678 }],
    ['code empty', { code: '' }],
    ['discount_type missing', { discount_type: undefined }],
    ['discount_type unknown', { discount_type: 'fixed' }],
    ['discount_type in upper case', { discount_type: 'PERCENT' }],
    ['discount_value missing', { discount_value: undefined }],
    ['percent 0', { discount_type: 'percent', discount_value: 0 }],
    ['percent 101', { discount_type: 'percent', discount_value: 101 }],
    ['amount 0', { discount_type: 'amount', discount_value: 0 }],
    ['amount -5', { discount_type: 'amount', discount_value: -5 }],
    ['discount_value a decimal', { discount_value: 12.5 }],
    ['discount_value a string', { discount_value: '10' }],
    ['max_redemptions 0', { max_redemptions: 0 }],
    ['max_redemptions -1', { max_redemptions: -1 }],
    ['max_redemptions a decimal', { max_redemptions: 1.5 }],
    ['max_redemptions a string', { max_redemptions: '5' }],
    ['ticket_type_ids not a list', { ticket_type_ids: 'all' }],
    ['ticket_type_ids with a number', { ticket_type_ids: [42] }],
    ['starts_at not a timestamp', { starts_at: 'tomorrow' }],
    ['ends_at not a timestamp', { ends_at: '2027-13-45T00:00:00Z' }],
    ['active a string', { active: 'yes' }],
    ['D2: an unknown field', { redemptions: 3 }],
  ];
  for (const [label, overrides] of CASES) {
    test(label, async () => {
      const w = await world();
      const body = base(overrides);
      for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
      expectErr(await createPromo(w.owner.token, w, body), 400, 'validation_error');
    });
  }

  test("another event's ticket type in ticket_type_ids", async () => {
    const w = await world();
    const v = await world();
    expectErr(await createPromo(w.owner.token, w, base({ ticket_type_ids: [w.types[0].id, v.types[0].id] })), 400, 'validation_error');
  });

  test('ends_at equal to starts_at', async () => {
    const w = await world();
    const t = isoIn(3600);
    expectErr(await createPromo(w.owner.token, w, base({ starts_at: t, ends_at: t })), 400, 'validation_error');
  });

  test('ends_at before starts_at', async () => {
    const w = await world();
    expectErr(await createPromo(w.owner.token, w, base({ starts_at: isoIn(7200), ends_at: isoIn(3600) })), 400, 'validation_error');
  });

  test('a rejected code is not created: the same code then succeeds', async () => {
    const w = await world();
    const code = promoCode('RETRY');
    expectErr(await createPromo(w.owner.token, w, base({ code, discount_value: 0 })), 400, 'validation_error');
    const res = await createPromo(w.owner.token, w, base({ code }));
    assert.equal(res.status, 201, brief(res));
  });
});
