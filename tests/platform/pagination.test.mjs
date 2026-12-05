// Pagination (D7, D8) on GET /api/orgs and GET /api/orgs/{orgId}/members.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { assertList, listAll, inBatches } from '../identity/_shared.mjs';

// One user who belongs to 101 orgs, created one after another so the order is known.
let heavy;
let heavyOrgIds;

before(async () => {
  heavy = await registerUser();
  heavyOrgIds = [];
  for (let i = 0; i < 101; i += 1) {
    const org = await createOrg(heavy.token, { name: `Northgate Arena ${i}`, slug: uniq(`ng${i}`) });
    heavyOrgIds.push(org.id);
  }
});

test('pagination: the default limit is 50', async () => {
  const res = await api('GET', '/api/orgs', { token: heavy.token });
  assert.equal(res.status, 200);
  assertList(res.body);
  assert.equal(res.body.items.length, 50);
  assert.equal(typeof res.body.next_cursor, 'string');
});

test('D8: a limit over 100 is treated as 100', async () => {
  const res = await api('GET', '/api/orgs?limit=1000', { token: heavy.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 100);
  assert.equal(typeof res.body.next_cursor, 'string');
});

test('pagination: limit=100 returns 100 and the next page has the last one', async () => {
  const first = await api('GET', '/api/orgs?limit=100', { token: heavy.token });
  assert.equal(first.status, 200);
  assert.equal(first.body.items.length, 100);
  const second = await api('GET', `/api/orgs?limit=100&cursor=${encodeURIComponent(first.body.next_cursor)}`, { token: heavy.token });
  assert.equal(second.status, 200);
  assert.equal(second.body.items.length, 1);
  assert.equal(second.body.next_cursor, null);
});

test('D7: items come back oldest first across pages, with no repeats', async () => {
  const items = await listAll('/api/orgs', heavy.token, 7);
  assert.deepEqual(items.map((o) => o.id), heavyOrgIds);
});

test('pagination: next_cursor is null on the last page', async () => {
  const u = await registerUser();
  await createOrg(u.token);
  await createOrg(u.token);
  const res = await api('GET', '/api/orgs?limit=2', { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 2);
  // A full last page may or may not carry a cursor; the page after it must end the list.
  if (res.body.next_cursor !== null) {
    const next = await api('GET', `/api/orgs?limit=2&cursor=${encodeURIComponent(res.body.next_cursor)}`, { token: u.token });
    assert.equal(next.status, 200);
    assert.deepEqual(next.body.items, []);
    assert.equal(next.body.next_cursor, null);
  }
  const short = await api('GET', '/api/orgs?limit=5', { token: u.token });
  assert.equal(short.body.items.length, 2);
  assert.equal(short.body.next_cursor, null);
});

test('pagination: an empty list is {items: [], next_cursor: null}', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/orgs', { token: u.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { items: [], next_cursor: null });
});

test('D8: limit=1 returns one item', async () => {
  const res = await api('GET', '/api/orgs?limit=1', { token: heavy.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].id, heavyOrgIds[0]);
});

test('D8: limit=0 returns 400 validation_error', async () => {
  expectError(await api('GET', '/api/orgs?limit=0', { token: heavy.token }), 400, 'validation_error');
});

test('D8: a negative limit returns 400 validation_error', async () => {
  expectError(await api('GET', '/api/orgs?limit=-5', { token: heavy.token }), 400, 'validation_error');
});

test('D8: a decimal limit returns 400 validation_error', async () => {
  expectError(await api('GET', '/api/orgs?limit=2.5', { token: heavy.token }), 400, 'validation_error');
});

test('D8: a non-numeric limit returns 400 validation_error', async () => {
  for (const value of ['abc', '', '10abc', 'NaN']) {
    const res = await api('GET', `/api/orgs?limit=${value}`, { token: heavy.token });
    expectError(res, 400, 'validation_error');
  }
});

test('D7: a cursor the server did not issue returns 400 validation_error', async () => {
  for (const value of ['not-a-cursor', 'eyJpZCI6MX0', '0', 'a'.repeat(300)]) {
    const res = await api('GET', `/api/orgs?cursor=${encodeURIComponent(value)}`, { token: heavy.token });
    expectError(res, 400, 'validation_error');
  }
});

test('D7: an issued cursor with one character changed returns 400 validation_error', async () => {
  const res = await api('GET', '/api/orgs?limit=2', { token: heavy.token });
  const cursor = res.body.next_cursor;
  const mid = Math.floor(cursor.length / 2);
  const swapped = cursor[mid] === '0' ? 'z' : '0';
  const tampered = cursor.slice(0, mid) + swapped + cursor.slice(mid + 1);
  const bad = await api('GET', `/api/orgs?cursor=${encodeURIComponent(tampered)}`, { token: heavy.token });
  expectError(bad, 400, 'validation_error');
});

test('D7: a cursor from the org list used on a member list returns 400 validation_error', async () => {
  const res = await api('GET', '/api/orgs?limit=1', { token: heavy.token });
  const cursor = res.body.next_cursor;
  const bad = await api('GET', `/api/orgs/${heavyOrgIds[0]}/members?cursor=${encodeURIComponent(cursor)}`, { token: heavy.token });
  expectError(bad, 400, 'validation_error');
});

test('D7: a cursor from a member list used on the org list returns 400 validation_error', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const others = await inBatches(3, 3, () => registerUser());
  for (const o of others) assert.equal((await addMember(owner.token, org.id, o.email, 'staff')).status, 201);
  const res = await api('GET', `/api/orgs/${org.id}/members?limit=1`, { token: owner.token });
  assert.equal(res.status, 200);
  const bad = await api('GET', `/api/orgs?cursor=${encodeURIComponent(res.body.next_cursor)}`, { token: owner.token });
  expectError(bad, 400, 'validation_error');
});

test('pagination: the member list pages oldest first and ends with null', async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const added = [];
  for (let i = 0; i < 4; i += 1) {
    const u = await registerUser();
    assert.equal((await addMember(owner.token, org.id, u.email, i % 2 ? 'owner' : 'staff')).status, 201);
    added.push(u.user.id);
  }
  const items = await listAll(`/api/orgs/${org.id}/members`, owner.token, 2);
  assert.deepEqual(items.map((m) => m.user.id), [owner.user.id, ...added]);
  const res = await api('GET', `/api/orgs/${org.id}/members?limit=1000`, { token: owner.token });
  assert.equal(res.body.items.length, 5);
  assert.equal(res.body.next_cursor, null);
});

test('D8: limit=0 on the member list returns 400 validation_error', async () => {
  const res = await api('GET', `/api/orgs/${heavyOrgIds[0]}/members?limit=0`, { token: heavy.token });
  expectError(res, 400, 'validation_error');
});

test('D1: a bad limit without a token returns 401 first', async () => {
  expectError(await api('GET', '/api/orgs?limit=0'), 401, 'unauthenticated');
});

test('D1: a bad cursor on another org\'s member list returns 404 first', async () => {
  const outsider = await registerUser();
  const res = await api('GET', `/api/orgs/${heavyOrgIds[0]}/members?cursor=forged&limit=0`, { token: outsider.token });
  expectError(res, 404, 'not_found');
});
