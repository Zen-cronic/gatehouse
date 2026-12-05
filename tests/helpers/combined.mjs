// Helpers for the combined journeys in tests/combined/. Each journey crosses
// feature boundaries (base spec, Addendum A, Addendum B) and is written from
// SPEC.md and DECISIONS.md only. Failure messages use brief() so no token,
// code or secret is printed.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief, uniq } from './api.mjs';
import { exportCsv, fileForm } from './door.mjs';

export { api, brief, uniq, sleep, exportCsv };

export const GOOD_CARD = '4242424242424242';
export const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const FIRST = ['Marguerite', 'Desmond', 'Yasmin', 'Callum', 'Ottilie', 'Benedikt', 'Nadia', 'Rafferty', 'Imogen', 'Teodor', 'Suvi', 'Anselm'];
const LAST = ['Achterberg', 'Lindgren', 'Okonkwo', 'Fairweather', 'Morcambe', 'Szabo', 'Quintero', 'Abernethy', 'Valdivia', 'Thorne', 'Kowalczyk', 'Ashdown'];
const pick = (l) => l[Math.floor(Math.random() * l.length)];

// A fresh address under the reserved example.test domain.
export const email = (prefix = 'guest') => `${uniq(prefix)}@example.test`;

// Addendum B 2, "rounded to the nearest cent, with halves rounded up" (B2).
export function taxOf(pricePaid, fee, bps) {
  return Math.floor(((pricePaid + fee) * bps + 5000) / 10000);
}

export function expectErr(res, status, code, label = '') {
  const where = label ? `${label}: ` : '';
  assert.equal(res.status, status, `${where}expected ${status} ${code}, got ${brief(res)}`);
  assert.equal(res.body?.error?.code, code, `${where}expected code ${code}, got ${brief(res)}`);
}

export function expectOk(res, status, label = '') {
  assert.equal(res.status, status, `${label ? `${label}: ` : ''}expected ${status}, got ${brief(res)}`);
  return res.body;
}

// A registered user with a plain made-up name and an example.test address.
export async function person(prefix = 'guest') {
  const body = { email: email(prefix), password: `pw-${randomUUID()}`, name: `${pick(FIRST)} ${pick(LAST)}` };
  const res = await api('POST', '/api/auth/register', { body });
  expectOk(res, 201, 'register');
  return { user: res.body.user, token: res.body.token, email: body.email, name: body.name };
}

export async function people(n, prefix = 'guest') {
  const out = [];
  for (let i = 0; i < n; i += 10) out.push(...(await Promise.all(Array.from({ length: Math.min(10, n - i) }, () => person(prefix)))));
  return out;
}

export function localTime(daysFromNow, hour = 19) {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

export const evPath = (orgId, eventId) => `/api/orgs/${orgId}/events/${eventId}`;

export async function newOrg(owner, name = 'Larkspur Hall Presents') {
  const res = await api('POST', '/api/orgs', { token: owner.token, body: { name, slug: uniq('org') } });
  return expectOk(res, 201, 'create org').org;
}

export async function addStaff(owner, orgId, who, role = 'staff') {
  expectOk(await api('POST', `/api/orgs/${orgId}/members`, { token: owner.token, body: { email: who.email, role } }), 201, 'add member');
}

// An event with ticket types. `types` items are ticket type bodies; defaults:
// price 2500, quantity 10. Returns { event, tt: [...] } and publishes unless told not to.
export async function newEvent(token, orgId, { tax_rate_bps, team_id, types = [{}], publish = true, title = 'Lakeshore Folk Night' } = {}) {
  const body = { title, description: 'Songs by the harbour.', timezone: 'America/Toronto', starts_at_local: localTime(30, 19), ends_at_local: localTime(30, 22) };
  if (tax_rate_bps !== undefined) body.tax_rate_bps = tax_rate_bps;
  if (team_id !== undefined) body.team_id = team_id;
  const ev = expectOk(await api('POST', `/api/orgs/${orgId}/events`, { token, body }), 201, 'create event').event;
  const tt = [];
  for (const t of types) {
    const b = { name: 'General Admission', price_cents: 2500, ...t };
    if (b.seats === undefined && b.quantity === undefined) b.quantity = 10;
    tt.push(expectOk(await api('POST', `${evPath(orgId, ev.id)}/ticket-types`, { token, body: b }), 201, `create ticket type ${b.name}`).ticket_type);
  }
  let event = ev;
  if (publish) event = expectOk(await api('POST', `${evPath(orgId, ev.id)}/publish`, { token }), 200, 'publish').event;
  return { event, tt };
}

export function order(token, eventId, items, { promo, key } = {}) {
  const body = { items };
  if (promo !== undefined) body.promo_code = promo;
  return api('POST', `/api/events/${eventId}/orders`, { token, body, headers: { 'Idempotency-Key': key ?? randomUUID() } });
}

export const pay = (token, orderId, card = GOOD_CARD) => api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: card } });
export const cancelOrder = (token, orderId) => api('POST', `/api/orders/${orderId}/cancel`, { token });
export const getOrder = (token, orderId) => api('GET', `/api/orders/${orderId}`, { token });

// Orders and pays; returns { order, tickets } from the pay answer (or the create answer for a free order).
export async function buy(token, eventId, items, opts) {
  const made = expectOk(await order(token, eventId, items, opts), 201, 'create order');
  if (made.order.status === 'paid') return made;
  return expectOk(await pay(token, made.order.id), 200, 'pay');
}

export function refund(token, orgId, orderId, ticketIds, { key } = {}) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token, body: { ticket_ids: ticketIds }, headers: { 'Idempotency-Key': key ?? randomUUID() },
  });
}

export const cancelEvent = (token, orgId, eventId) => api('POST', `${evPath(orgId, eventId)}/cancel`, { token });
export const checkIn = (token, orgId, eventId, code) => api('POST', `${evPath(orgId, eventId)}/check-in`, { token, body: { code } });
export const transfer = (token, ticketId, toEmail) => api('POST', `/api/tickets/${ticketId}/transfer`, { token, body: { to_email: toEmail } });
export const getTicket = (token, ticketId) => api('GET', `/api/tickets/${ticketId}`, { token });
export const promosPath = (orgId, eventId) => `${evPath(orgId, eventId)}/promo-codes`;
export const createPromo = (token, orgId, eventId, body) => api('POST', promosPath(orgId, eventId), { token, body });
export const patchPromo = (token, orgId, eventId, id, body) => api('PATCH', `${promosPath(orgId, eventId)}/${id}`, { token, body });
export const seatMapPath = (eventId, ttId) => `/api/events/${eventId}/ticket-types/${ttId}/seats`;
export const joinWaitlist = (token, eventId, ttId) => api('POST', `/api/events/${eventId}/ticket-types/${ttId}/waitlist`, { token });
export const waitlistMe = (token, eventId, ttId) => api('GET', `/api/events/${eventId}/ticket-types/${ttId}/waitlist/me`, { token });
export const importCsv = (token, orgId, eventId, text) => api('POST', `${evPath(orgId, eventId)}/attendees/import`, { token, form: fileForm(text) });

export async function mustPromo(token, orgId, eventId, body) {
  return expectOk(await createPromo(token, orgId, eventId, body), 201, 'create promo').promo_code;
}

// Every item of a paginated list, following next_cursor.
export async function walk(token, path) {
  const items = [];
  let cursor = null;
  for (let i = 0; i < 200; i += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    expectOk(res, 200, `list ${path}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return { items, last: res.body };
  }
  throw new Error(`the list ${path} never ended`);
}

// The whole ledger and the summary (taken from the first page).
export async function ledger(token, orgId) {
  const first = await api('GET', `/api/orgs/${orgId}/ledger?limit=100`, { token });
  expectOk(first, 200, 'ledger');
  const { items } = await walk(token, `/api/orgs/${orgId}/ledger`);
  return { items, summary: first.body.summary };
}

// The ledger rules: entries sum to the summary, and net = gross - refunded.
export function assertBalanced({ items, summary }, label = 'ledger') {
  const gross = items.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
  const refunded = items.filter((e) => e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
  assert.equal(summary.gross_cents, gross, `${label}: gross_cents is the sum of payment entries`);
  assert.equal(summary.refunded_cents, refunded, `${label}: refunded_cents is the sum of refund entries`);
  assert.equal(summary.net_cents, gross - refunded, `${label}: net_cents = gross - refunded`);
}

// Polls fn until it returns a truthy value, up to ms.
export async function eventually(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

// Runs n calls at once and returns their answers in order.
export const together = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

export const countStatus = (list) => list.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});

// Seats are on main only when a seated ticket type can be created and its seat map answers.
// Returns null when they are, or the reason to skip.
export async function seatsMissing() {
  const owner = await person('probe');
  const org = await newOrg(owner, 'Probe Seating Co');
  const ev = expectOk(await api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: { title: 'Probe', timezone: 'America/Toronto', starts_at_local: localTime(30), ends_at_local: localTime(30, 21) },
  }), 201, 'probe event').event;
  const tt = await api('POST', `${evPath(org.id, ev.id)}/ticket-types`, { token: owner.token, body: { name: 'Probe', price_cents: 100, seats: ['P1'] } });
  if (tt.status !== 201) return `reserved seats are not on this build: creating a seated ticket type answered ${tt.status}`;
  await api('POST', `${evPath(org.id, ev.id)}/publish`, { token: owner.token });
  const map = await api('GET', seatMapPath(ev.id, tt.body.ticket_type.id));
  if (map.status === 404) return 'reserved seats are not on this build: the seat map route answered 404';
  return null;
}

// Expiry journeys run only against a stack started with a short hold (HARNESS.md).
const HOLD = Number(process.env.ORDER_HOLD_SECONDS || 0);
export const expiryGate = HOLD >= 1 && HOLD <= 5 ? false : 'ORDER_HOLD_SECONDS is not between 1 and 5';
export const HOLD_SECONDS = HOLD;

// Addendum A: one org with a team tree, for journeys 3 and 8.
//   Toronto (root) > Music, Toronto > Sports
//   lead: lead of Music; member: member of Music; sibLead: lead of Sports;
//   sibMember: member of Sports; noTeam: staff in no team.
// Two published events with a fee and tax: music (team Music) and sports (team Sports).
export async function teamWorld({ bps = 1300, price = 3000, fee = 200 } = {}) {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Maplewood Arts Council');
  const team = async (name, parent) => expectOk(await api('POST', `/api/orgs/${org.id}/teams`, {
    token: owner.token, body: parent ? { name, parent_team_id: parent } : { name },
  }), 201, `create team ${name}`).team;
  const toronto = await team('Toronto');
  const music = await team('Music', toronto.id);
  const sports = await team('Sports', toronto.id);
  const roles = { lead: [music, 'lead'], member: [music, 'member'], sibLead: [sports, 'lead'], sibMember: [sports, 'member'], noTeam: null };
  const u = { owner };
  for (const [key, spec] of Object.entries(roles)) {
    u[key] = await person(key.toLowerCase());
    await addStaff(owner, org.id, u[key]);
    if (spec) {
      expectOk(await api('POST', `/api/orgs/${org.id}/teams/${spec[0].id}/members`, {
        token: owner.token, body: { user_id: u[key].user.id, role: spec[1] },
      }), 201, `add ${key} to ${spec[0].name}`);
    }
  }
  const types = [{ name: 'Main Room', price_cents: price, fee_cents: fee, quantity: 50, max_per_order: 10 }];
  const m = await newEvent(owner.token, org.id, { tax_rate_bps: bps, team_id: music.id, types, title: 'Music Hall Night' });
  const s = await newEvent(owner.token, org.id, { tax_rate_bps: bps, team_id: sports.id, types, title: 'Sports Gala' });
  return {
    owner, org, u, teams: { toronto, music, sports },
    music: { event: m.event, tt: m.tt[0] }, sports: { event: s.event, tt: s.tt[0] },
    each: price + fee + taxOf(price, fee, bps), price, fee, tax: taxOf(price, fee, bps),
  };
}
