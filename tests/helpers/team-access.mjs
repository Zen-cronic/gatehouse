// Helpers for tests/team-access/: how teams change the event routes and the
// door routes (Addendum A). The fixture itself is in teams.mjs.
import assert from 'node:assert/strict';
import { api, brief } from './api.mjs';

// An id that has the right form but belongs to nothing.
export const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

export const orgEventsPath = (orgId) => `/api/orgs/${orgId}/events`;
export const orgEventPath = (orgId, eventId) => `${orgEventsPath(orgId)}/${eventId}`;

// Asserts a status. The message says only what brief(res) allows.
export function expectStatus(res, status, label = '') {
  assert.ok(res.status === status, `${label ? `${label}: ` : ''}expected status ${status}, got ${brief(res)}`);
}

// Asserts the status and the error code of a refusal.
export function expectCode(res, status, code, label = '') {
  const where = label ? `${label}: ` : '';
  const detail = brief(res);
  assert.ok(res.status === status, `${where}expected status ${status} ${code}, got ${detail}`);
  assert.ok(res.body && typeof res.body === 'object' && res.body.error, `${where}expected an error body, got ${detail}`);
  assert.ok(res.body.error.code === code, `${where}expected code ${code}, got ${detail}`);
  assert.ok(typeof res.body.error.message === 'string', `${where}expected an error message, got ${detail}`);
}

export const expectNotFound = (res, label) => expectCode(res, 404, 'not_found', label);
export const expectForbidden = (res, label) => expectCode(res, 403, 'forbidden', label);

export function eventDetail(token, orgId, eventId) {
  return api('GET', orgEventPath(orgId, eventId), { token });
}

export function patchEvent(token, orgId, eventId, body) {
  return api('PATCH', orgEventPath(orgId, eventId), { token, body });
}

// The event as the given member reads it. Throws when the read is refused.
export async function readEvent(token, orgId, eventId) {
  const res = await eventDetail(token, orgId, eventId);
  expectStatus(res, 200, 'reading the event');
  return res.body.event;
}

// Walks the org's event list to the end. Returns the ids in the order they
// came and the size of each page that held something.
export async function walkOrgEvents(token, orgId, limit) {
  const ids = [];
  const pageSizes = [];
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const params = new URLSearchParams();
    if (limit) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const query = params.toString();
    const res = await api('GET', query ? `${orgEventsPath(orgId)}?${query}` : orgEventsPath(orgId), { token });
    expectStatus(res, 200, 'listing the org events');
    assert.ok(Array.isArray(res.body.items), `items must be a list: ${brief(res)}`);
    if (res.body.items.length > 0) pageSizes.push(res.body.items.length);
    ids.push(...res.body.items.map((e) => e.id));
    cursor = res.body.next_cursor;
    if (cursor === null) return { ids, pageSizes };
    assert.ok(typeof cursor === 'string', `next_cursor must be a string or null: ${brief(res)}`);
  }
  throw new Error('the org event list never ended');
}

// The page sizes a list of `total` items has when walked with `limit`.
export function expectedPages(total, limit) {
  const sizes = [];
  for (let left = total; left > 0; left -= limit) sizes.push(Math.min(limit, left));
  return sizes;
}

// Compares two lists of ids without printing them.
export function sameIds(actual, expected, label) {
  assert.ok(
    actual.length === expected.length && actual.every((id, i) => id === expected[i]),
    `${label}: expected ${expected.length} ids in order, got ${actual.length}${actual.length === expected.length ? ' in another order or with other ids' : ''}`,
  );
}

// Names of the fixture events whose ids are in `ids`, for a readable failure.
export function namesOf(fixture, ids) {
  const byId = new Map(Object.values(fixture.events).map((e) => [e.event.id, e.key]));
  return ids.map((id) => byId.get(id) ?? 'unknown').join(', ') || 'none';
}
