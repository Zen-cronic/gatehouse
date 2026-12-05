// Helpers for the ticket transfer tests (Addendum B, part 4). Built on the
// shared helpers only. No failure message here prints a response body or a
// ticket code: codes are compared with sameCode and differentCode.
import assert from 'node:assert/strict';
import { api, brief, uniq } from './api.mjs';
import { addMember, buyTickets, registerUser, setupPublishedEvent } from './fixtures.mjs';

export { brief };

export const ticketPath = (ticketId) => `/api/tickets/${ticketId}`;
export const transferPath = (ticketId) => `${ticketPath(ticketId)}/transfer`;

export const getTicket = (token, ticketId) => api('GET', ticketPath(ticketId), { token });

// Sends a transfer with any body. `body: undefined` sends no body at all.
export const postTransfer = (token, ticketId, body) => api('POST', transferPath(ticketId), { token, body });

export const transfer = (token, ticketId, toEmail) => postTransfer(token, ticketId, { to_email: toEmail });

// An address nobody has registered.
export const freshEmail = (prefix = 'friend') => `${uniq(prefix)}@example.org`;

// The ticket shape of DECISIONS.md plus the count Addendum B adds.
export const TICKET_KEYS = [
  'id', 'order_id', 'event_id', 'ticket_type_id', 'holder_email', 'holder_name',
  'code', 'status', 'price_cents', 'checked_in_at', 'created_at', 'transfer_count',
];

// What a transfer must leave as it was: the id, the order, the ticket type and
// every amount (each key that ends in _cents, whatever the pricing part adds).
export function fixedPart(ticket) {
  const out = {};
  for (const k of ['id', 'order_id', 'event_id', 'ticket_type_id', 'status', 'checked_in_at', 'created_at']) out[k] = ticket[k];
  for (const k of Object.keys(ticket).filter((key) => key.endsWith('_cents')).sort()) out[k] = ticket[k];
  return out;
}

export const hasCode = (ticket) => typeof ticket?.code === 'string' && ticket.code.length > 0;

// Code checks that never print a code.
export function sameCode(a, b, label = 'the two codes are the same') {
  assert.ok(typeof a === 'string' && a.length > 0 && a === b, label);
}

export function differentCode(a, b, label = 'the two codes differ') {
  assert.ok(typeof a === 'string' && typeof b === 'string' && a.length > 0 && b.length > 0 && a !== b, label);
}

// True when the response text holds this code anywhere.
export const leaks = (res, code) => typeof code === 'string' && code.length > 0 && String(res.text ?? '').includes(code);

// A published event with an owner, a staff member, a stranger and a buyer who
// has paid for `tickets` tickets and holds them all.
export async function transferWorld({ tickets = 1, quantity = 20, price_cents = 2500 } = {}) {
  const ctx = await setupPublishedEvent({ quantity, price_cents });
  const [staff, buyer, stranger] = await Promise.all([
    registerUser({ name: 'Ottoline Brandvold' }),
    registerUser({ name: 'Casimir Adeyemi' }),
    registerUser({ name: 'Philippa Nwosu' }),
  ]);
  const added = await addMember(ctx.owner.token, ctx.org.id, staff.email, 'staff');
  assert.ok(added.status === 201, `adding staff failed: ${brief(added)}`);
  const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, tickets);
  assert.ok(bought.tickets.length === tickets, 'the paid order issued one ticket per unit');
  return { ...ctx, staff, buyer, stranger, order: bought.order, tickets: bought.tickets };
}

// Transfers and asserts 200. Returns the ticket of the answer.
export async function mustTransfer(token, ticketId, toEmail) {
  const res = await transfer(token, ticketId, toEmail);
  assert.ok(res.status === 200, `transfer: ${brief(res)}`);
  assert.ok(res.body?.ticket && typeof res.body.ticket === 'object', `transfer answers {ticket}: ${brief(res)}`);
  return res.body.ticket;
}

// Registers a new person and passes the ticket on to them. Returns the person.
export async function passOn(fromToken, ticketId, overrides = {}) {
  const person = await registerUser(overrides);
  await mustTransfer(fromToken, ticketId, person.email);
  return person;
}

// The ticket as its holder reads it, asserting 200.
export async function readTicket(token, ticketId) {
  const res = await getTicket(token, ticketId);
  assert.ok(res.status === 200, `ticket read: ${brief(res)}`);
  assert.ok(res.body?.ticket && typeof res.body.ticket === 'object', `ticket read answers {ticket}: ${brief(res)}`);
  return res.body.ticket;
}

// Every item of a list route of the caller, following the cursor.
export async function walk(token, path) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    assert.ok(res.status === 200, `list: ${brief(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return items;
  }
  throw new Error(`the list ${path} never ended`);
}

export const myTickets = (token) => walk(token, '/api/me/tickets');

export const attendees = (token, orgId, eventId, query = '') =>
  walk(token, `/api/orgs/${orgId}/events/${eventId}/attendees${query}`);

// The ticket as the org sees it in the attendee list (with its current code).
export async function attendeeOf(token, orgId, eventId, ticketId) {
  const found = (await attendees(token, orgId, eventId)).find((t) => t.id === ticketId);
  assert.ok(found, 'the ticket is in the attendee list');
  return found;
}

export const checkIn = (token, orgId, eventId, code) =>
  api('POST', `/api/orgs/${orgId}/events/${eventId}/check-in`, { token, body: { code } });

export function refund(token, orgId, orderId, ticketIds) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token,
    body: { ticket_ids: ticketIds },
    headers: { 'Idempotency-Key': `refund-${uniq('k')}` },
  });
}

// Asserts a refusal and that its body is the standard error and nothing else.
export function refused(res, status, code) {
  const detail = brief(res);
  assert.ok(res.status === status, `expected status ${status}, got ${detail}`);
  assert.ok(res.body?.error?.code === code, `expected code ${code}, got ${detail}`);
  assert.ok(typeof res.body.error.message === 'string', `expected an error message, got ${detail}`);
  assert.ok(!('ticket' in res.body), `a refusal carries no ticket: ${detail}`);
}
