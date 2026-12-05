// Helpers for the order, payment and cancel tests. Built on the shared
// helpers in api.mjs and fixtures.mjs; only what those do not offer is here.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api } from './api.mjs';
import { registerUser, addMember, createTicketType, setupPublishedEvent } from './fixtures.mjs';

// The two mock cards the spec names.
export const GOOD_CARD = '4242424242424242';
export const DECLINED_CARD = '4000000000000002';

export const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const randomId = () => randomUUID();

export const ordersPath = (eventId) => `/api/events/${eventId}/orders`;

// Sends an order request with full control of the key header.
// key === null sends no Idempotency-Key header at all.
export function postOrder(token, eventId, body, key = `k-${randomUUID()}`) {
  const headers = key === null ? {} : { 'Idempotency-Key': key };
  return api('POST', ordersPath(eventId), { token, body, headers });
}

export const pay = (token, orderId, body) => api('POST', `/api/orders/${orderId}/pay`, { token, body });
export const cancelOrder = (token, orderId) => api('POST', `/api/orders/${orderId}/cancel`, { token });
export const getOrder = (token, orderId) => api('GET', `/api/orders/${orderId}`, { token });

// The public detail route reports `remaining` for each ticket type.
export async function remainingOf(eventId, ticketTypeId) {
  const res = await api('GET', `/api/events/${eventId}`);
  assert.equal(res.status, 200, `public event detail: ${res.text}`);
  const tt = res.body.ticket_types.find((t) => t.id === ticketTypeId);
  assert.ok(tt, 'ticket type is listed on the public event');
  return tt.remaining;
}

// A published event with one ticket type, plus a fresh buyer who is not a member.
export async function shop(opts = {}) {
  const world = await setupPublishedEvent(opts);
  const buyer = await registerUser();
  return { ...world, buyer };
}

// A second ticket type on an event that is already set up.
export function addTicketType(world, overrides = {}) {
  return createTicketType(world.owner.token, world.org.id, world.event.id, overrides);
}

// A registered user added to the org with the given role.
export async function memberOf(world, role) {
  const u = await registerUser();
  const res = await addMember(world.owner.token, world.org.id, u.email, role);
  assert.equal(res.status, 201, `add ${role}: ${res.text}`);
  return u;
}

// Every role the tenancy tests need around one published event.
export async function cast(opts = {}) {
  const world = await shop(opts);
  const staff = await memberOf(world, 'staff');
  const stranger = await registerUser();
  const other = await setupPublishedEvent();
  return { ...world, staff, stranger, otherOwner: other.owner, otherWorld: other };
}

// A pending order for `quantity` of the world's ticket type, made by `who`.
export async function pendingOrder(world, who = world.buyer, quantity = 1) {
  const res = await postOrder(who.token, world.event.id, {
    items: [{ ticket_type_id: world.ticketType.id, quantity }],
  });
  assert.equal(res.status, 201, `create order: ${res.text}`);
  return res.body.order;
}

export async function paidOrder(world, who = world.buyer, quantity = 1) {
  const order = await pendingOrder(world, who, quantity);
  const res = await pay(who.token, order.id, { card_number: GOOD_CARD });
  assert.equal(res.status, 200, `pay order: ${res.text}`);
  return res.body;
}

export function assertOrderShape(order) {
  for (const k of ['id', 'user_id', 'event_id', 'status', 'items', 'total_cents', 'expires_at', 'card_last4', 'created_at']) {
    assert.ok(k in order, `order has ${k}`);
  }
  assert.match(order.created_at, TS_RE);
  assert.ok(Array.isArray(order.items));
  for (const it of order.items) {
    for (const k of ['ticket_type_id', 'quantity', 'unit_price_cents']) assert.ok(k in it, `order item has ${k}`);
  }
}

export function assertTicketShape(ticket) {
  for (const k of ['id', 'order_id', 'event_id', 'ticket_type_id', 'holder_email', 'holder_name', 'code', 'status', 'price_cents', 'checked_in_at', 'created_at']) {
    assert.ok(k in ticket, `ticket has ${k}`);
  }
}

// Bits of randomness a code can carry at most, measured from its alphabet.
// A code that is only hex digits gets 4 bits a character, base32 gets 5,
// anything else is counted as base64 (6 bits).
export function codeBits(code) {
  const s = String(code).replace(/[-_.:]/g, '');
  if (/^[0-9a-f]+$/i.test(s)) return s.length * 4;
  if (/^[A-Z2-7]+$/.test(s) || /^[a-z2-7]+$/.test(s)) return s.length * 5;
  return String(code).replace(/=+$/, '').length * 6;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Starts every request at once and waits for all of them.
export async function together(n, fn) {
  return Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
}

export function countBy(list, key) {
  const out = {};
  for (const x of list) out[key(x)] = (out[key(x)] || 0) + 1;
  return out;
}
