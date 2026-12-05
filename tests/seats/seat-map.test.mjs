// Reserved seats: the public seat map, its access rules and pagination (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import {
  labels,
  draftEvent,
  createSeatedType,
  seatedEvent,
  seatMap,
  allSeats,
  SEAT_STATUSES,
} from '../helpers/seats.mjs';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

test('S-M1: anyone, with no token, reads the seat map of a published event', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const res = await seatMap(w.event.id, w.seated.id);
  assert.equal(res.status, 200, brief(res));
  assert.ok(Array.isArray(res.body?.items), brief(res));
  assert.ok('next_cursor' in res.body, brief(res));
  assert.equal(res.body.next_cursor, null, brief(res));
  for (const s of res.body.items) {
    assert.equal(typeof s.label, 'string', brief(res));
    assert.ok(SEAT_STATUSES.includes(s.status), `status ${s.status}: ${brief(res)}`);
  }
  const stranger = await registerUser();
  const signed = await seatMap(w.event.id, w.seated.id, '', stranger.token);
  assert.equal(signed.status, 200, brief(signed));
});

test('S-M2: seats come back in creation order with labels as created, all available at first', async () => {
  const created = ['C3', 'a1', 'BAL-2', 'A10', 'A2', 'b-1'];
  const w = await seatedEvent({ seats: created });
  const res = await seatMap(w.event.id, w.seated.id);
  assert.equal(res.status, 200, brief(res));
  assert.deepEqual(res.body.items.map((s) => s.label), created, brief(res));
  assert.ok(res.body.items.every((s) => s.status === 'available'), brief(res));
});

test('S-M3: default limit is 50, the cursor walks every seat once in creation order', async () => {
  const created = labels(120, 'R');
  const w = await seatedEvent({ seats: created });
  const first = await seatMap(w.event.id, w.seated.id);
  assert.equal(first.status, 200, brief(first));
  assert.equal(first.body.items.length, 50, brief(first));
  assert.equal(typeof first.body.next_cursor, 'string', brief(first));
  const walked = await allSeats(w.event.id, w.seated.id, 7);
  assert.deepEqual(walked.map((s) => s.label), created, 'every seat once, in creation order');
});

test('S-M4: a limit over 100 is treated as 100', async () => {
  const w = await seatedEvent({ seats: labels(130, 'R') });
  const res = await seatMap(w.event.id, w.seated.id, '?limit=500');
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.items.length, 100, brief(res));
  assert.equal(typeof res.body.next_cursor, 'string', brief(res));
});

for (const q of ['?limit=0', '?limit=-3', '?limit=abc', '?cursor=not-a-cursor']) {
  test(`S-M5: ${q} is 400 validation_error`, async () => {
    const w = await seatedEvent({ seats: labels(3) });
    expectError(await seatMap(w.event.id, w.seated.id, q), 400, 'validation_error');
  });
}

test('S-M6: D7: a cursor from another ticket type\'s seat map is 400', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const other = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(5, 'B'), { name: 'Balcony' });
  const page = await seatMap(w.event.id, other.id, '?limit=2');
  assert.equal(page.status, 200, brief(page));
  assert.equal(typeof page.body.next_cursor, 'string', brief(page));
  const res = await seatMap(w.event.id, w.seated.id, `?limit=2&cursor=${encodeURIComponent(page.body.next_cursor)}`);
  expectError(res, 400, 'validation_error');
});

test('S-M7: D7: a cursor from another list (the public event list) is 400', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const list = await api('GET', '/api/events?limit=1');
  assert.equal(list.status, 200, brief(list));
  if (!list.body.next_cursor) return;
  const res = await seatMap(w.event.id, w.seated.id, `?cursor=${encodeURIComponent(list.body.next_cursor)}`);
  expectError(res, 400, 'validation_error');
});

test('S-M8: a draft event\'s seat map is 404, also for its owner', async () => {
  const w = await draftEvent();
  const tt = await createSeatedType(w.owner.token, w.org.id, w.event.id, labels(3));
  expectError(await seatMap(w.event.id, tt.id), 404, 'not_found');
  expectError(await seatMap(w.event.id, tt.id, '', w.owner.token), 404, 'not_found');
});

test('S-M9: a cancelled event\'s seat map is 404', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const c = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  assert.equal(c.status, 200, brief(c));
  expectError(await seatMap(w.event.id, w.seated.id), 404, 'not_found');
});

test('S-M10: an unknown event or ticket type is 404', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  expectError(await seatMap(UNKNOWN_ID, w.seated.id), 404, 'not_found');
  expectError(await seatMap(w.event.id, UNKNOWN_ID), 404, 'not_found');
});

test('S-M11: a ticket type of another event is 404', async () => {
  const a = await seatedEvent({ seats: labels(3) });
  const b = await seatedEvent({ seats: labels(3) });
  expectError(await seatMap(a.event.id, b.seated.id), 404, 'not_found');
});

test('S-M12: ASSUMED: an unseated ticket type has no seats, so its map is 200 with an empty list', async () => {
  const w = await draftEvent();
  const plain = await createTicketType(w.owner.token, w.org.id, w.event.id, { name: 'General Admission', quantity: 5 });
  await publishEvent(w.owner.token, w.org.id, w.event.id);
  const res = await seatMap(w.event.id, plain.id);
  assert.equal(res.status, 200, brief(res));
  assert.deepEqual(res.body.items, [], brief(res));
  assert.equal(res.body.next_cursor, null, brief(res));
});
