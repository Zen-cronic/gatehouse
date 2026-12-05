// Shared fixtures that build users, orgs, events and orders through the API.
// The contract is in HARNESS.md. Fixtures that create things throw when the
// API does not answer with success, so a failure points at the setup step.
import { randomBytes, randomUUID } from 'node:crypto';
import { api, uniq } from './api.mjs';

const FIRST = ['Amara', 'Tobias', 'Priya', 'Mateo', 'Ingrid', 'Kwame', 'Sofia', 'Rahim', 'Elena', 'Dmitri', 'Leila', 'Owen'];
const LAST = ['Okafor', 'Lindqvist', 'Raman', 'Castellano', 'Halvorsen', 'Mensah', 'Duarte', 'Haddad', 'Novak', 'Petrov', 'Farouk', 'Brennan'];

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function fail(step, res) {
  throw new Error(`${step} failed: ${res.status} ${res.text ? res.text.slice(0, 300) : ''}`);
}

export async function registerUser(overrides = {}) {
  const email = overrides.email ?? `${uniq('guest')}@example.org`;
  const password = overrides.password ?? `pw-${randomBytes(9).toString('hex')}`;
  const name = overrides.name ?? `${pick(FIRST)} ${pick(LAST)}`;
  const res = await api('POST', '/api/auth/register', { body: { email, password, name } });
  if (res.status !== 201) fail('registerUser', res);
  return { user: res.body.user, token: res.body.token, email, password, name };
}

export async function createOrg(token, overrides = {}) {
  const body = { name: 'Harbourline Concerts', slug: uniq('org'), ...overrides };
  const res = await api('POST', '/api/orgs', { token, body });
  if (res.status !== 201) fail('createOrg', res);
  return res.body.org;
}

export async function addMember(ownerToken, orgId, email, role) {
  return api('POST', `/api/orgs/${orgId}/members`, { token: ownerToken, body: { email, role } });
}

// Wall-clock string YYYY-MM-DDTHH:mm, `daysFromNow` days from today's date.
export function localTime(daysFromNow, hour = 10) {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

export async function createEvent(token, orgId, overrides = {}) {
  const body = {
    title: 'Riverside Jazz Evening',
    description: 'An evening of live jazz by the water.',
    timezone: 'America/Toronto',
    starts_at_local: localTime(30, 19),
    ends_at_local: localTime(30, 21),
    ...overrides,
  };
  const res = await api('POST', `/api/orgs/${orgId}/events`, { token, body });
  if (res.status !== 201) fail('createEvent', res);
  return res.body.event;
}

export async function createTicketType(token, orgId, eventId, overrides = {}) {
  const body = { name: 'General Admission', price_cents: 2500, quantity: 10, ...overrides };
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body });
  if (res.status !== 201) fail('createTicketType', res);
  return res.body.ticket_type;
}

export async function publishEvent(token, orgId, eventId) {
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/publish`, { token });
  if (res.status !== 200) fail('publishEvent', res);
  return res.body.event;
}

export async function setupPublishedEvent({ quantity, price_cents, max_per_order } = {}) {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  const tt = {};
  if (quantity !== undefined) tt.quantity = quantity;
  if (price_cents !== undefined) tt.price_cents = price_cents;
  if (max_per_order !== undefined) tt.max_per_order = max_per_order;
  const ticketType = await createTicketType(owner.token, org.id, event.id, tt);
  const published = await publishEvent(owner.token, org.id, event.id);
  return { owner, org, event: published, ticketType };
}

export async function createOrder(token, eventId, items, { key } = {}) {
  return api('POST', `/api/events/${eventId}/orders`, {
    token,
    body: { items },
    headers: { 'Idempotency-Key': key ?? randomUUID() },
  });
}

export async function payOrder(token, orderId, card = '4242424242424242') {
  return api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: card } });
}

export async function buyTickets(token, eventId, ticketTypeId, quantity = 1) {
  const created = await createOrder(token, eventId, [{ ticket_type_id: ticketTypeId, quantity }]);
  if (created.status !== 201) fail('buyTickets (create order)', created);
  if (created.body.order.status === 'paid') {
    return { order: created.body.order, tickets: created.body.tickets };
  }
  const paid = await payOrder(token, created.body.order.id);
  if (paid.status !== 200) fail('buyTickets (pay)', paid);
  return { order: paid.body.order, tickets: paid.body.tickets };
}
