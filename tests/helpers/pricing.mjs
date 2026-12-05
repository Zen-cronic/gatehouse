// Helpers for the fees, tax and promo code tests (Addendum B, parts 1 and 2).
// Built on the shared helpers; every world is new, so files run in parallel.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, brief, uniq } from './api.mjs';
import { addMember, createEvent, createOrg, createTicketType, publishEvent, registerUser } from './fixtures.mjs';

export { brief };

export const GOOD_CARD = '4242424242424242';

// B2: tax per ticket, rounded to the nearest cent with halves up.
export function taxOf(pricePaid, fee, bps) {
  return Math.floor(((pricePaid + fee) * bps + 5000) / 10000);
}

export const eventPath = (orgId, eventId) => `/api/orgs/${orgId}/events/${eventId}`;
export const ticketTypePath = (orgId, eventId, ttId) => `${eventPath(orgId, eventId)}/ticket-types/${ttId}`;
export const promosPath = (orgId, eventId) => `${eventPath(orgId, eventId)}/promo-codes`;
export const promoPath = (orgId, eventId, promoId) => `${promosPath(orgId, eventId)}/${promoId}`;

// A published event with the given tax rate and ticket types. `types` is a
// list of ticket type overrides (name, price_cents, fee_cents, quantity, ...).
// Returns { owner, org, event, types, buyer }.
export async function pricedEvent({ tax_rate_bps, types = [{}], publish = true } = {}) {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const overrides = tax_rate_bps === undefined ? {} : { tax_rate_bps };
  let event = await createEvent(owner.token, org.id, overrides);
  const made = [];
  for (const [i, t] of types.entries()) {
    made.push(await createTicketType(owner.token, org.id, event.id, { name: `Tier ${i + 1}`, ...t }));
  }
  if (publish) event = await publishEvent(owner.token, org.id, event.id);
  const buyer = await registerUser();
  return { owner, org, event, types: made, buyer };
}

// Sends an order. `promo` undefined leaves `promo_code` out of the body.
export function order(token, eventId, items, { promo, key } = {}) {
  const body = { items };
  if (promo !== undefined) body.promo_code = promo;
  return api('POST', `/api/events/${eventId}/orders`, {
    token,
    body,
    headers: { 'Idempotency-Key': key ?? `k-${randomUUID()}` },
  });
}

// Creates an order and asserts 201.
export async function mustOrder(token, eventId, items, opts) {
  const res = await order(token, eventId, items, opts);
  assert.equal(res.status, 201, `create order: ${brief(res)}`);
  return res;
}

export function pay(token, orderId) {
  return api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: GOOD_CARD } });
}

export async function mustPay(token, orderId) {
  const res = await pay(token, orderId);
  assert.equal(res.status, 200, `pay: ${brief(res)}`);
  return res;
}

export const cancelOrder = (token, orderId) => api('POST', `/api/orders/${orderId}/cancel`, { token });
export const getOrder = (token, orderId) => api('GET', `/api/orders/${orderId}`, { token });

// Creates and pays (when not already paid). Returns { order, tickets }.
export async function buy(token, eventId, items, opts) {
  const created = await mustOrder(token, eventId, items, opts);
  if (created.body.order.status === 'paid') return created.body;
  return (await mustPay(token, created.body.order.id)).body;
}

const MONEY = ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents'];

// Asserts the five order amounts. `want` is { subtotal, discount, fees, tax, total }.
export function assertOrderMoney(res, order, want) {
  const got = Object.fromEntries(MONEY.map((k) => [k, order?.[k]]));
  const exp = {
    subtotal_cents: want.subtotal,
    discount_cents: want.discount ?? 0,
    fees_cents: want.fees ?? 0,
    tax_cents: want.tax ?? 0,
    total_cents: want.total,
  };
  assert.deepEqual(got, exp, `order amounts, ${brief(res)}`);
  assert.equal(exp.total_cents, exp.subtotal_cents - exp.discount_cents + exp.fees_cents + exp.tax_cents, 'test table adds up');
}

// Asserts each ticket's three amounts, by ticket type. `want` maps a ticket
// type id to { price, fee, tax }.
export function assertTicketMoney(res, tickets, want) {
  assert.ok(Array.isArray(tickets), `tickets is a list, ${brief(res)}`);
  for (const t of tickets) {
    const w = want[t.ticket_type_id];
    assert.ok(w, `ticket of an expected ticket type, ${brief(res)}`);
    assert.deepEqual(
      { price_paid_cents: t.price_paid_cents, fee_cents: t.fee_cents, tax_cents: t.tax_cents },
      { price_paid_cents: w.price, fee_cents: w.fee, tax_cents: w.tax },
      `ticket amounts, ${brief(res)}`,
    );
  }
}

export function patchTicketType(token, w, ttId, body) {
  return api('PATCH', ticketTypePath(w.org.id, w.event.id, ttId), { token, body });
}

export function patchEvent(token, w, body) {
  return api('PATCH', eventPath(w.org.id, w.event.id), { token, body });
}

// Ledger: every page; returns { items, summary }.
export async function ledger(token, orgId) {
  const items = [];
  let cursor = null;
  let summary = null;
  for (let page = 0; page < 100; page++) {
    const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', `/api/orgs/${orgId}/ledger?${q}`, { token });
    assert.equal(res.status, 200, `ledger: ${brief(res)}`);
    items.push(...res.body.items);
    summary = res.body.summary;
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  return { items, summary };
}

export function refund(token, orgId, orderId, ticketIds) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token,
    headers: { 'Idempotency-Key': `refund-${uniq('k')}` },
    body: { ticket_ids: ticketIds },
  });
}

export const cancelEvent = (token, orgId, eventId) => api('POST', `${eventPath(orgId, eventId)}/cancel`, { token });

// Promo codes

// A valid code string: 4 to 32 letters, digits and hyphens, unique per run.
export function promoCode(prefix = 'SAVE') {
  return `${prefix}-${uniq('p').replace(/^p-/, '')}`.slice(0, 32).toUpperCase();
}

export function createPromo(token, w, body) {
  return api('POST', promosPath(w.org.id, w.event.id), { token, body });
}

// Creates a promo code and asserts 201. Defaults: 10 percent, a fresh code.
export async function mustPromo(token, w, overrides = {}) {
  const body = { code: promoCode(), discount_type: 'percent', discount_value: 10, ...overrides };
  const res = await createPromo(token, w, body);
  assert.equal(res.status, 201, `create promo code: ${brief(res)}`);
  return res.body.promo_code;
}

export function patchPromo(token, w, promoId, body) {
  return api('PATCH', promoPath(w.org.id, w.event.id, promoId), { token, body });
}

// Reads one promo code through the list (there is no single-read route).
export async function readPromo(token, w, promoId) {
  let cursor = null;
  for (let page = 0; page < 100; page++) {
    const q = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', `${promosPath(w.org.id, w.event.id)}?${q}`, { token });
    assert.equal(res.status, 200, `list promo codes: ${brief(res)}`);
    const hit = res.body.items.find((p) => p.id === promoId);
    if (hit) return hit;
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  assert.fail('promo code is in its event list');
}

export async function redemptionsOf(token, w, promoId) {
  return (await readPromo(token, w, promoId)).redemptions;
}

// A staff member of the org.
export async function staffOf(w) {
  const u = await registerUser();
  const res = await addMember(w.owner.token, w.org.id, u.email, 'staff');
  assert.equal(res.status, 201, `add staff: ${brief(res)}`);
  return u;
}

// Asserts status and error code with brief(res) in the message.
export function expectErr(res, status, code) {
  assert.equal(res.status, status, `expected ${status} ${code}, got ${brief(res)}`);
  assert.equal(res.body?.error?.code, code, `expected ${code}, got ${brief(res)}`);
  assert.equal(typeof res.body.error.message, 'string', `error has a message, ${brief(res)}`);
}

// Starts every call at once and waits for all.
export function together(n, fn) {
  return Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
}

// ISO timestamp `seconds` from now, in whole seconds.
export function isoIn(seconds) {
  return new Date(Math.floor(Date.now() / 1000) * 1000 + seconds * 1000).toISOString().replace('.000Z', 'Z');
}
