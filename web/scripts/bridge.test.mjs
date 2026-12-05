import test from 'node:test';
import assert from 'node:assert/strict';
import { createBooking, guestTag } from '../bridge.mjs';
const token = 'guest-one';
const wanted = {
  guest: guestTag(token),
  key: 'seat-choice',
  items: [{ ticket_type_id: 'regular', quantity: 2 }],
};
const order = {
  id: 'first-order',
  event_id: 'first-event',
  status: 'pending',
  total_cents: 3600,
  expires_at: '2030-12-10T20:00:00Z',
  items: wanted.items,
};
test('input rejection happens before upstream, and accepted but unreadable output is uncertain', async () => {
  let writes = 0;
  const seen = [];
  const records = new Map();
  const fake = async (path, options) => {
    writes++;
    seen.push(options);
    if (!records.has(options.key)) records.set(options.key, order);
    return {
      order: writes === 1 ? { ...order, items: [{ quantity: '2' }] } : records.get(options.key),
    };
  };
  for (const invalid of [
    null,
    { ...wanted, items: [{ ticket_type_id: 'regular', quantity: 1.5 }] },
  ]) {
    await assert.rejects(
      createBooking('first-event', token, invalid, fake),
      (e) => e.status === 400,
    );
  }
  assert.equal(writes, 0);
  await assert.rejects(createBooking('first-event', token, wanted, fake), (e) => e.status === 502);
  assert.equal((await createBooking('first-event', token, wanted, fake)).id, 'first-order');
  assert.equal(records.size, 1);
  assert.deepEqual(seen[0], seen[1]);
});
test('a replacement guest cannot submit a previous guest’s draft', async () => {
  let called = false;
  await assert.rejects(
    createBooking('first-event', 'guest-two', wanted, () => {
      called = true;
    }),
    (e) => e.code === 'session_changed',
  );
  assert.equal(called, false);
});
