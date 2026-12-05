// Regression: a promo code window whose two ends fall in the same second is
// compared by the times as sent (D3, PR22), like a sales window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPromo, expectErr, mustPromo, patchPromo, pricedEvent, promoCode } from '../helpers/pricing.mjs';

const base = (overrides) => ({ code: promoCode(), discount_type: 'percent', discount_value: 10, ...overrides });

test('PR22: an end later in the same second than the start is a valid window, shown in whole seconds', async () => {
  const w = await pricedEvent();
  const p = await mustPromo(w.owner.token, w, { starts_at: '2030-01-01T12:00:00.100Z', ends_at: '2030-01-01T12:00:00.900Z' });
  assert.equal(p.starts_at, '2030-01-01T12:00:00Z');
  assert.equal(p.ends_at, '2030-01-01T12:00:00Z');
});

test('PR22: an end earlier in the same second, or equal to the millisecond, is 400 on create and on edit', async () => {
  const w = await pricedEvent();
  expectErr(
    await createPromo(w.owner.token, w, base({ starts_at: '2030-01-01T12:00:00.900Z', ends_at: '2030-01-01T12:00:00.100Z' })),
    400, 'validation_error',
  );
  expectErr(
    await createPromo(w.owner.token, w, base({ starts_at: '2030-01-01T12:00:00.500Z', ends_at: '2030-01-01T12:00:00.500Z' })),
    400, 'validation_error',
  );
  const p = await mustPromo(w.owner.token, w, { starts_at: '2030-01-01T12:00:00.500Z' });
  expectErr(await patchPromo(w.owner.token, w, p.id, { ends_at: '2030-01-01T12:00:00.400Z' }), 400, 'validation_error');
  const ok = await patchPromo(w.owner.token, w, p.id, { ends_at: '2030-01-01T12:00:00.600Z' });
  assert.equal(ok.status, 200);
});
