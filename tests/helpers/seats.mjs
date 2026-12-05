// Helpers for the reserved-seat tests (Addendum B, part 3). Built on the
// shared helpers in api.mjs and fixtures.mjs; only what those do not offer is here.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, brief } from './api.mjs';
import { registerUser, createOrg, createEvent, createTicketType, publishEvent, payOrder } from './fixtures.mjs';

export const GOOD_CARD = '4242424242424242';
export const SEAT_STATUSES = ['available', 'held', 'sold'];

export const ttCreatePath = (orgId, eventId) => `/api/orgs/${orgId}/events/${eventId}/ticket-types`;
export const ttPatchPath = (orgId, eventId, ttId) => `${ttCreatePath(orgId, eventId)}/${ttId}`;
export const seatMapPath = (eventId, ttId) => `/api/events/${eventId}/ticket-types/${ttId}/seats`;

// Labels prefix1 .. prefixN, for example A1 .. A5.
export function labels(n, prefix = 'A') {
  return Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
}

// POST a ticket type with any body (no defaults added), for validation tests.
export function postTicketType(token, orgId, eventId, body) {
  return api('POST', ttCreatePath(orgId, eventId), { token, body });
}

export function patchTicketType(token, orgId, eventId, ttId, body) {
  return api('PATCH', ttPatchPath(orgId, eventId, ttId), { token, body });
}

// A seated ticket type. Throws with the response's brief when creation fails.
export async function createSeatedType(token, orgId, eventId, seats, overrides = {}) {
  const res = await postTicketType(token, orgId, eventId, { name: 'Orchestra', price_cents: 3000, seats, ...overrides });
  assert.equal(res.status, 201, `create seated ticket type: ${brief(res)}`);
  return res.body.ticket_type;
}

// An owner, an org and a draft event, with no ticket types yet.
export async function draftEvent() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  return { owner, org, event };
}

// A published event whose first ticket type is seated with `seats`.
// `unseated` adds a plain ticket type too, returned as `general`.
export async function seatedEvent({ seats = labels(5), price_cents = 3000, max_per_order, unseated = false } = {}) {
  const base = await draftEvent();
  const extra = { price_cents };
  if (max_per_order !== undefined) extra.max_per_order = max_per_order;
  const seated = await createSeatedType(base.owner.token, base.org.id, base.event.id, seats, extra);
  let general = null;
  if (unseated) {
    general = await createTicketType(base.owner.token, base.org.id, base.event.id, { name: 'General Admission', price_cents: 1000, quantity: 10 });
  }
  const event = await publishEvent(base.owner.token, base.org.id, base.event.id);
  return { ...base, event, seated, general };
}

// One seated line, sent as an order with a fresh key unless `key` is given.
export function orderSeats(token, eventId, ttId, seats, { key, extraLines = [] } = {}) {
  return api('POST', `/api/events/${eventId}/orders`, {
    token,
    body: { items: [{ ticket_type_id: ttId, seats }, ...extraLines] },
    headers: { 'Idempotency-Key': key ?? randomUUID() },
  });
}

// Any order body, with a fresh key unless `key` is given.
export function postOrder(token, eventId, body, { key } = {}) {
  return api('POST', `/api/events/${eventId}/orders`, { token, body, headers: { 'Idempotency-Key': key ?? randomUUID() } });
}

// Holds the seats in a pending order and returns the order.
export async function holdSeats(token, eventId, ttId, seats) {
  const res = await orderSeats(token, eventId, ttId, seats);
  assert.equal(res.status, 201, `hold seats: ${brief(res)}`);
  return res.body.order;
}

// Holds and pays for the seats; returns { order, tickets }.
export async function buySeats(token, eventId, ttId, seats) {
  const order = await holdSeats(token, eventId, ttId, seats);
  if (order.status === 'paid') {
    const got = await api('GET', `/api/orders/${order.id}`, { token });
    return got.body;
  }
  const paid = await payOrder(token, order.id, GOOD_CARD);
  assert.equal(paid.status, 200, `pay for seats: ${brief(paid)}`);
  return paid.body;
}

export function seatMap(eventId, ttId, query = '', token) {
  return api('GET', `${seatMapPath(eventId, ttId)}${query}`, { token });
}

// Every seat of the map, following the cursor.
export async function allSeats(eventId, ttId, limit = 100) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const q = `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await seatMap(eventId, ttId, q);
    assert.equal(res.status, 200, `seat map: ${brief(res)}`);
    assert.ok(Array.isArray(res.body?.items), `seat map items: ${brief(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (cursor === null) return items;
    assert.equal(typeof cursor, 'string', `next_cursor: ${brief(res)}`);
  }
  throw new Error('the seat map never ended');
}

// { label: status } for every seat.
export async function seatStatus(eventId, ttId) {
  return Object.fromEntries((await allSeats(eventId, ttId)).map((s) => [s.label, s.status]));
}

// The member view of one ticket type (works for any event status).
export async function memberTicketType(token, orgId, eventId, ttId) {
  const res = await api('GET', `/api/orgs/${orgId}/events/${eventId}`, { token });
  assert.equal(res.status, 200, `member event detail: ${brief(res)}`);
  const tt = res.body.ticket_types.find((t) => t.id === ttId);
  assert.ok(tt, `ticket type listed: ${brief(res)}`);
  return tt;
}

// Registers n users, a few at a time.
export async function registerMany(n, batch = 20) {
  const out = [];
  while (out.length < n) {
    const size = Math.min(batch, n - out.length);
    out.push(...(await Promise.all(Array.from({ length: size }, () => registerUser()))));
  }
  return out;
}

// Polls `fn` until it returns something truthy or `ms` passes.
export async function eventually(fn, ms = 3000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return fn();
}

// The caller's orders for one event, optionally of one status.
export async function myOrdersFor(token, eventId, status) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const q = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', `/api/me/orders${q}`, { token });
    assert.equal(res.status, 200, `my orders: ${brief(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  return items.filter((o) => o.event_id === eventId && (!status || o.status === status));
}
