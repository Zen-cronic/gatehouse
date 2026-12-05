import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAttempt,
  countTickets,
  available,
  availablePrices,
  expired,
  saveDraft,
  readDraft,
  clearDraft,
} from '../public/booking.js';
const now = Date.parse('2026-12-05T18:00:00Z');
const open = { id: 'paid', remaining: 10, max_per_order: 4, price_cents: 1800 };
const event = {
  starts_at: '2026-12-11T22:00:00Z',
  types: [{ ...open, id: 'free', remaining: 0, price_cents: 0 }, open],
};
test('only prices for selectable ticket types are advertised', () => {
  assert.deepEqual(availablePrices(event, now), [1800]);
  assert.deepEqual(availablePrices(event, Date.parse(event.starts_at)), []);
});
test('starting, closing and expiry use current time', () => {
  assert.equal(available({ ...open, sales_end: new Date(now).toISOString() }, event, now), 0);
  assert.equal(
    available({ ...open, sales_start: new Date(now + 1000).toISOString() }, event, now),
    0,
  );
  assert.equal(available(open, event, now), 4);
  assert.equal(expired({ status: 'pending', expires_at: new Date(now).toISOString() }, now), true);
});
test('only positive numeric quantities pass, and known fields pass downstream', () => {
  assert.throws(() => normalizeAttempt(null));
  assert.throws(() =>
    normalizeAttempt({ key: 'a', items: [{ ticket_type_id: 'paid', quantity: 1.5 }] }),
  );
  assert.deepEqual(
    normalizeAttempt({
      key: 'a',
      items: [{ ticket_type_id: 'paid', quantity: 2, notes: 'Friday' }],
    }),
    { key: 'a', items: [{ ticket_type_id: 'paid', quantity: 2 }] },
  );
  assert.throws(() => countTickets([{ quantity: '2' }]));
  assert.equal(countTickets([{ quantity: 1 }, { quantity: 2 }]), 3);
});
test('uncertain creation reuses the exact attempt across page lifetimes', () => {
  const entries = new Map(),
    storage = {
      getItem: (k) => entries.get(k),
      setItem: (k, v) => entries.set(k, v),
      removeItem: (k) => entries.delete(k),
    };
  const attempt = {
    guest: 'test-guest',
    key: 'weekend-choice',
    items: [{ ticket_type_id: 'paid', quantity: 2 }],
  };
  saveDraft(storage, 'event', attempt);
  assert.deepEqual(readDraft(storage, 'event'), attempt);
  clearDraft(storage, 'event');
  assert.equal(readDraft(storage, 'event'), null);
});
