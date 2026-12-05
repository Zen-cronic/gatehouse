// Helpers for the events, ticket types, time zones and public routes tests.
import assert from 'node:assert/strict';
import { api, uniq } from './api.mjs';
import { registerUser, createOrg, addMember, localTime } from './fixtures.mjs';

export const EVENT_KEYS = [
  'id', 'org_id', 'title', 'description', 'timezone', 'starts_at_local', 'ends_at_local',
  'starts_at', 'ends_at', 'status', 'cover_url', 'created_at',
];

export const TICKET_TYPE_KEYS = [
  'id', 'event_id', 'name', 'price_cents', 'quantity', 'max_per_order',
  'sales_start', 'sales_end', 'remaining', 'created_at',
];

// D3: UTC, whole seconds, no milliseconds.
export const UTC_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const eventsPath = (orgId) => `/api/orgs/${orgId}/events`;
export const eventPath = (orgId, eventId) => `/api/orgs/${orgId}/events/${eventId}`;
export const ticketTypesPath = (orgId, eventId) => `${eventPath(orgId, eventId)}/ticket-types`;
export const ticketTypePath = (orgId, eventId, ttId) => `${ticketTypesPath(orgId, eventId)}/${ttId}`;

// An id that has the right form but belongs to nothing.
export const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

export function assertEventShape(event) {
  assert.equal(typeof event, 'object');
  for (const key of EVENT_KEYS) assert.ok(key in event, `event is missing ${key}`);
  assert.equal(typeof event.id, 'string');
  assert.match(event.starts_at, UTC_SECONDS);
  assert.match(event.ends_at, UTC_SECONDS);
  assert.match(event.created_at, UTC_SECONDS);
  assert.ok(['draft', 'published', 'cancelled'].includes(event.status), `status ${event.status}`);
}

export function assertTicketTypeShape(tt) {
  assert.equal(typeof tt, 'object');
  for (const key of TICKET_TYPE_KEYS) assert.ok(key in tt, `ticket type is missing ${key}`);
  assert.equal(typeof tt.id, 'string');
  assert.ok(Number.isInteger(tt.price_cents));
  assert.ok(Number.isInteger(tt.quantity));
  assert.ok(Number.isInteger(tt.max_per_order));
  assert.ok(Number.isInteger(tt.remaining));
  assert.match(tt.created_at, UTC_SECONDS);
}

// A complete, valid body for POST /api/orgs/{orgId}/events.
export function eventBody(overrides = {}) {
  return {
    title: `Lantern Walk ${uniq('ev')}`,
    description: 'An evening walk along the ravine with paper lanterns.',
    timezone: 'America/Toronto',
    starts_at_local: localTime(30, 18),
    ends_at_local: localTime(30, 21),
    ...overrides,
  };
}

// A complete, valid body for POST .../ticket-types.
export function ticketTypeBody(overrides = {}) {
  return { name: 'General admission', price_cents: 2500, quantity: 10, ...overrides };
}

// One org with an owner and a staff member, a user with no membership,
// and the owner of a second, unrelated org.
export async function setupTeam() {
  const [owner, staff, outsider, rival] = await Promise.all([
    registerUser({ name: 'Marguerite Okafor' }),
    registerUser({ name: 'Tobias Lindqvist' }),
    registerUser({ name: 'Priya Venkataraman' }),
    registerUser({ name: 'Callum Beaudry' }),
  ]);
  const [org, rivalOrg] = await Promise.all([
    createOrg(owner.token, { name: 'Harbourfront Jazz Collective' }),
    createOrg(rival.token, { name: 'Junction Night Market Society' }),
  ]);
  const added = await addMember(owner.token, org.id, staff.email, 'staff');
  assert.equal(added.status, 201, 'adding the staff member');
  return { owner, staff, outsider, rival, org, rivalOrg };
}

export function cancelEvent(token, orgId, eventId) {
  return api('POST', `${eventPath(orgId, eventId)}/cancel`, { token });
}

// GET the member view of an event: { event, ticket_types }.
export async function getEvent(token, orgId, eventId) {
  const res = await api('GET', eventPath(orgId, eventId), { token });
  assert.equal(res.status, 200, 'member read of the event');
  return res.body;
}

// Walks a paginated list to the end and returns every item.
export async function listAll(path, { token, limit } = {}) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 500; page += 1) {
    const params = new URLSearchParams();
    if (limit) params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);
    const query = params.toString();
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', query ? `${path}${sep}${query}` : path, { token });
    assert.equal(res.status, 200, `listing ${path}`);
    assert.ok(Array.isArray(res.body.items), 'items is an array');
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (cursor === null) return items;
    assert.equal(typeof cursor, 'string');
  }
  assert.fail(`listing ${path} did not end`);
}

// A real 1x1 PNG, for routes that take an image.
export function pngBlob() {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  return new Blob([Buffer.from(base64, 'base64')], { type: 'image/png' });
}
