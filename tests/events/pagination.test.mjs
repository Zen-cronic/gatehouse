// Pagination on the lists in this area: the org's event list and the public
// event list (D7, D8).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, createEvent, createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import { eventsPath, listAll } from '../helpers/events.mjs';

const TOTAL = 101;
const PUBLISHED = 5;

let owner;
let org;
let other;
let otherOrg;
// Ids in creation order.
let ids;
let publishedIds;

before(async () => {
  [owner, other] = await Promise.all([
    registerUser({ name: 'Florentina Okonkwo' }),
    registerUser({ name: 'Bartholomew Sandhu' }),
  ]);
  [org, otherOrg] = await Promise.all([
    createOrg(owner.token, { name: 'Hundred Nights Repertory' }),
    createOrg(other.token, { name: 'Three Nights Repertory' }),
  ]);
  ids = [];
  // One at a time, so that the creation order is known.
  for (let n = 1; n <= TOTAL; n += 1) {
    const event = await createEvent(owner.token, org.id, { title: `Repertory Night ${n}` });
    ids.push(event.id);
  }
  publishedIds = ids.slice(0, PUBLISHED);
  for (const id of publishedIds) {
    await createTicketType(owner.token, org.id, id);
    await publishEvent(owner.token, org.id, id);
  }
  // A second org with its own published events, for cursors used on the wrong list.
  for (let n = 1; n <= 3; n += 1) {
    const event = await createEvent(other.token, otherOrg.id, { title: `Short Run Night ${n}` });
    await createTicketType(other.token, otherOrg.id, event.id);
    await publishEvent(other.token, otherOrg.id, event.id);
  }
});

const orgList = (query = '') => api('GET', `${eventsPath(org.id)}${query}`, { token: owner.token });
const publicList = (query = '') => api('GET', `/api/events?org=${org.slug}${query}`);

test('the default limit is 50, oldest first, with a cursor for the rest', async () => {
  const res = await orgList();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((e) => e.id), ids.slice(0, 50));
  assert.equal(typeof res.body.next_cursor, 'string');
});

test('limit=100 returns 100 items', async () => {
  const res = await orgList('?limit=100');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((e) => e.id), ids.slice(0, 100));
  assert.equal(typeof res.body.next_cursor, 'string');
});

for (const limit of [101, 1000, 1000000]) {
  test(`a limit of ${limit} is treated as 100`, async () => {
    const res = await orgList(`?limit=${limit}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 100);
    assert.equal(typeof res.body.next_cursor, 'string');
  });
}

test('limit=1 returns the oldest event and a cursor', async () => {
  const res = await orgList('?limit=1');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((e) => e.id), [ids[0]]);
  assert.equal(typeof res.body.next_cursor, 'string');
});

test('following next_cursor walks every event once, in creation order', async () => {
  const pages = [];
  let cursor = null;
  do {
    const res = await orgList(`?limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(res.status, 200);
    pages.push(res.body.items.map((e) => e.id));
    cursor = res.body.next_cursor;
  } while (cursor !== null && pages.length < 10);
  assert.deepEqual(pages.map((p) => p.length).filter((n) => n > 0), [40, 40, 21]);
  assert.deepEqual(pages.flat(), ids);
});

test('the page after the first 100 holds the last event and ends the list', async () => {
  const head = await orgList('?limit=100');
  const tail = await orgList(`?limit=100&cursor=${encodeURIComponent(head.body.next_cursor)}`);
  assert.equal(tail.status, 200);
  assert.deepEqual(tail.body.items.map((e) => e.id), [ids[100]]);
  assert.equal(tail.body.next_cursor, null);
});

test('the public list pages the same way', async () => {
  const one = await publicList('&limit=2');
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.items.map((e) => e.id), publishedIds.slice(0, 2));
  assert.equal(typeof one.body.next_cursor, 'string');
  const two = await publicList(`&limit=2&cursor=${encodeURIComponent(one.body.next_cursor)}`);
  assert.equal(two.status, 200);
  assert.deepEqual(two.body.items.map((e) => e.id), publishedIds.slice(2, 4));
  const all = await listAll(`/api/events?org=${org.slug}`, { limit: 2 });
  assert.deepEqual(all.map((e) => e.id), publishedIds);
});

test('the unfiltered public list never returns more than 100 events', async () => {
  const res = await api('GET', '/api/events?limit=500');
  assert.equal(res.status, 200);
  assert.ok(res.body.items.length <= 100);
});

const badLimits = [
  ['0', 'limit=0'],
  ['-1', 'limit=-1'],
  ['D8: a decimal', 'limit=1.5'],
  ['D8: a word', 'limit=ten'],
  ['D8: digits followed by letters', 'limit=10abc'],
];

for (const [label, query] of badLimits) {
  test(`a limit of ${label} returns 400 validation_error on the org list`, async () => {
    expectError(await orgList(`?${query}`), 400, 'validation_error');
  });
  test(`a limit of ${label} returns 400 validation_error on the public list`, async () => {
    expectError(await publicList(`&${query}`), 400, 'validation_error');
    expectError(await api('GET', `/api/events?${query}`), 400, 'validation_error');
  });
}

test('a cursor the server did not issue returns 400 validation_error', async () => {
  expectError(await orgList('?cursor=not-a-cursor'), 400, 'validation_error');
  expectError(await publicList('&cursor=not-a-cursor'), 400, 'validation_error');
  expectError(await orgList(`?cursor=${ids[3]}`), 400, 'validation_error');
  expectError(await orgList('?cursor=eyJpZCI6MX0'), 400, 'validation_error');
});

test('D7: a cursor that was changed after it was issued returns 400 validation_error', async () => {
  const res = await orgList('?limit=3');
  const cursor = res.body.next_cursor;
  // Change one character in the middle, where every character carries data.
  const mid = Math.floor(cursor.length / 2);
  const swap = cursor[mid] === 'A' ? 'B' : 'A';
  const changed = cursor.slice(0, mid) + swap + cursor.slice(mid + 1);
  expectError(await orgList(`?cursor=${encodeURIComponent(changed)}`), 400, 'validation_error');
});

test('D7: a cursor from the public list is refused by the org list, and the other way round', async () => {
  const pub = await publicList('&limit=2');
  const mine = await orgList('?limit=2');
  expectError(await orgList(`?cursor=${encodeURIComponent(pub.body.next_cursor)}`), 400, 'validation_error');
  expectError(await publicList(`&cursor=${encodeURIComponent(mine.body.next_cursor)}`), 400, 'validation_error');
});

test('D7: a cursor from one org\'s event list is refused by another org\'s event list', async () => {
  const mine = await orgList('?limit=2');
  expectError(
    await api('GET', `${eventsPath(otherOrg.id)}?cursor=${encodeURIComponent(mine.body.next_cursor)}`, { token: other.token }),
    400, 'validation_error',
  );
  const theirs = await api('GET', `${eventsPath(otherOrg.id)}?limit=1`, { token: other.token });
  assert.equal(theirs.status, 200);
  expectError(await orgList(`?cursor=${encodeURIComponent(theirs.body.next_cursor)}`), 400, 'validation_error');
});

test('D7: a public-list cursor is refused with a different ?org= filter, or with none', async () => {
  const filtered = await publicList('&limit=2');
  const cursor = encodeURIComponent(filtered.body.next_cursor);
  expectError(await api('GET', `/api/events?org=${otherOrg.slug}&cursor=${cursor}`), 400, 'validation_error');
  expectError(await api('GET', `/api/events?cursor=${cursor}`), 400, 'validation_error');
});

test('D7: a cursor from the unfiltered public list is refused once a ?org= filter is added', async () => {
  const open = await api('GET', '/api/events?limit=1');
  assert.equal(open.status, 200);
  assert.equal(typeof open.body.next_cursor, 'string');
  expectError(
    await publicList(`&cursor=${encodeURIComponent(open.body.next_cursor)}`),
    400, 'validation_error',
  );
});

test('D7: a cursor can be used with a different limit', async () => {
  const head = await orgList('?limit=3');
  const cursor = encodeURIComponent(head.body.next_cursor);
  const wider = await orgList(`?limit=5&cursor=${cursor}`);
  assert.equal(wider.status, 200);
  assert.deepEqual(wider.body.items.map((e) => e.id), ids.slice(3, 8));
  const byDefault = await orgList(`?cursor=${cursor}`);
  assert.equal(byDefault.status, 200);
  assert.deepEqual(byDefault.body.items.map((e) => e.id), ids.slice(3, 53));
  const pub = await publicList('&limit=1');
  const pubWider = await publicList(`&limit=3&cursor=${encodeURIComponent(pub.body.next_cursor)}`);
  assert.equal(pubWider.status, 200);
  assert.deepEqual(pubWider.body.items.map((e) => e.id), publishedIds.slice(1, 4));
});

test('D1: a bad limit from a user who is not a member is a 404, not a 400', async () => {
  expectError(await api('GET', `${eventsPath(org.id)}?limit=0`, { token: other.token }), 404, 'not_found');
  expectError(await api('GET', `${eventsPath(org.id)}?limit=0`), 401, 'unauthenticated');
});
