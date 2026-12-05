// Helpers for the refund, ledger, waitlist and event-cancel tests.
// Built only on the shared contract in tests/helpers/api.mjs and fixtures.mjs.
import assert from 'node:assert/strict';
import { api, uniq } from './api.mjs';
import {
  registerUser,
  createOrg,
  addMember,
  setupPublishedEvent,
  createOrder,
  buyTickets,
} from './fixtures.mjs';

export const GOOD_CARD = '4242424242424242';

// Refunds

// Sends a refund. A fresh Idempotency-Key is sent unless `key` is given;
// `key: null` sends no key at all.
export function refund(token, orgId, orderId, ticketIds, { key, body } = {}) {
  const headers = {};
  if (key !== null) headers['Idempotency-Key'] = key ?? `refund-${uniq('k')}`;
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token,
    headers,
    body: body ?? { ticket_ids: ticketIds },
  });
}

export function getOrder(token, orderId) {
  return api('GET', `/api/orders/${orderId}`, { token });
}

export function checkIn(token, orgId, eventId, code) {
  return api('POST', `/api/orgs/${orgId}/events/${eventId}/check-in`, { token, body: { code } });
}

export function cancelEvent(token, orgId, eventId) {
  return api('POST', `/api/orgs/${orgId}/events/${eventId}/cancel`, { token });
}

export function patchTicketType(token, orgId, eventId, ttId, body) {
  return api('PATCH', `/api/orgs/${orgId}/events/${eventId}/ticket-types/${ttId}`, { token, body });
}

// Remaining stock of a ticket type, read through the org's event detail.
export async function remaining(token, orgId, eventId, ttId) {
  const res = await api('GET', `/api/orgs/${orgId}/events/${eventId}`, { token });
  assert.equal(res.status, 200, `event detail: ${res.text}`);
  const tt = res.body.ticket_types.find((t) => t.id === ttId);
  assert.ok(tt, 'ticket type is listed on its event');
  return tt.remaining;
}

// Ledger

export function getLedger(token, orgId, query = '') {
  return api('GET', `/api/orgs/${orgId}/ledger${query ? `?${query}` : ''}`, { token });
}

// Walks every page and returns { items, summary }.
export async function ledgerAll(token, orgId) {
  const items = [];
  let cursor = null;
  let summary = null;
  for (let page = 0; page < 200; page++) {
    const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await getLedger(token, orgId, q);
    assert.equal(res.status, 200, `ledger: ${res.text}`);
    items.push(...res.body.items);
    summary = res.body.summary;
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  return { items, summary };
}

export function sum(values) {
  return values.reduce((a, b) => a + b, 0);
}

// Waitlist

const wlPath = (eventId, ttId) => `/api/events/${eventId}/ticket-types/${ttId}/waitlist`;

export function joinWaitlist(token, eventId, ttId) {
  return api('POST', wlPath(eventId, ttId), { token });
}

export function leaveWaitlist(token, eventId, ttId) {
  return api('DELETE', wlPath(eventId, ttId), { token });
}

export function waitlistMe(token, eventId, ttId) {
  return api('GET', `${wlPath(eventId, ttId)}/me`, { token });
}

// All orders of the caller, every page.
export async function myOrders(token) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', `/api/me/orders?${q}`, { token });
    assert.equal(res.status, 200, `me/orders: ${res.text}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  return items;
}

// Polls until `fn` returns a truthy value or `ms` pass. Used where the spec
// says something happens "automatically" without saying it is synchronous.
export async function eventually(fn, ms = 3000, step = 100) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, step));
  }
  return fn();
}

// Orders of `token` for this event in the given status.
export async function ordersFor(token, eventId, status) {
  const items = await myOrders(token);
  return items.filter((o) => o.event_id === eventId && (!status || o.status === status));
}

// Scenarios

// A published event with one ticket type and an attendee who has paid for
// `quantity` tickets. Returns the setup plus { buyer, order, tickets }.
export async function paidOrderSetup({ quantity = 3, stock = 10, price_cents = 2500 } = {}) {
  const setup = await setupPublishedEvent({ quantity: stock, price_cents });
  const buyer = await registerUser();
  const { order, tickets } = await buyTickets(buyer.token, setup.event.id, setup.ticketType.id, quantity);
  assert.equal(tickets.length, quantity, 'paid order issues one ticket per unit');
  return { ...setup, buyer, order, tickets };
}

// A published event whose only ticket type is sold out because a holder has
// a pending order for all of it. Returns the setup plus { holder, holdOrder }.
export async function soldOutSetup({ quantity = 1, price_cents = 2500 } = {}) {
  const setup = await setupPublishedEvent({ quantity, price_cents });
  const holder = await registerUser();
  const res = await createOrder(holder.token, setup.event.id, [
    { ticket_type_id: setup.ticketType.id, quantity },
  ]);
  assert.equal(res.status, 201, `holding order: ${res.text}`);
  return { ...setup, holder, holdOrder: res.body.order };
}

// A staff member and an outsider (a user who is no member), plus the owner of
// a second org, for permission tests.
export async function cast(ownerToken, orgId) {
  const staff = await registerUser();
  const added = await addMember(ownerToken, orgId, staff.email, 'staff');
  assert.equal(added.status, 201, `add staff: ${added.text}`);
  const outsider = await registerUser();
  const otherOwner = await registerUser();
  const otherOrg = await createOrg(otherOwner.token);
  return { staff, outsider, otherOwner, otherOrg };
}

// Ledger summary check that holds before and after Addendum B: the three
// base keys must match exactly; `fees_cents` and `tax_cents` may be absent,
// and when present are integers equal to the expected value (0 if the test
// gives none). Any other key fails.
const SUMMARY_BASE = ['gross_cents', 'refunded_cents', 'net_cents'];
const SUMMARY_OPTIONAL = ['fees_cents', 'tax_cents'];
export function assertSummary(actual, expected, message = 'ledger summary') {
  assert.ok(actual && typeof actual === 'object', `${message}: summary is an object`);
  for (const k of Object.keys(actual)) {
    assert.ok(SUMMARY_BASE.includes(k) || SUMMARY_OPTIONAL.includes(k), `${message}: unexpected key ${k}`);
  }
  for (const k of SUMMARY_BASE) assert.equal(actual[k], expected[k], `${message}: ${k}`);
  for (const k of SUMMARY_OPTIONAL) {
    if (!(k in actual)) continue;
    assert.ok(Number.isInteger(actual[k]), `${message}: ${k} is an integer`);
    assert.equal(actual[k], expected[k] ?? 0, `${message}: ${k}`);
  }
}
