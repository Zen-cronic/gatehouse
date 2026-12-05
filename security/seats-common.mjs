// Shared setup and PASS/FAIL reporting for the reserved-seat security scripts
// (security/seats-*.mjs). Black-box: talks to BASE_URL only.
//
// Node 24, no dependencies.

import { randomUUID } from 'node:crypto';

process.env.BASE_URL = process.env.BASE_URL || 'http://localhost:8191';

const { api } = await import('../tests/helpers/api.mjs');
const fx = await import('../tests/helpers/fixtures.mjs');
export { api, fx, randomUUID };

let passed = 0;
let failed = 0;
const notes = [];

// What a FAIL line may show: method, path, status, and the error code of an
// error body. Never the body itself: a failed privacy check is exactly the
// case where it holds a ticket code, a token or an email (changed after the
// review of the seats landing, which showed a code surviving the old output).
export function show(res) {
  if (!res) return 'no response';
  // Only a code that looks like one of the API's own error codes is printed:
  // whatever else stands in that field could be the very thing that leaked.
  const code = res.body?.error?.code;
  const known = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code);
  return `${res.method} ${res.path} -> ${res.status}${known ? ` ${code}` : code === undefined ? '' : ' (an error code of an unknown form)'}`;
}

export function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : `\n     ${detail}`}`);
  return ok;
}

export function note(text) {
  notes.push(text);
  console.log(`NOTE ${text}`);
}

export function summary(label) {
  console.log(`\n${label}: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

// The spec's error shape: {"error": {"code", "message"}}.
export function errorShape(res) {
  return !!(res.body && res.body.error && typeof res.body.error.code === 'string' && typeof res.body.error.message === 'string');
}

export const LABEL_RULE = /^[A-Za-z0-9-]{1,10}$/;

export const ttPath = (org, ev) => `/api/orgs/${org.id}/events/${ev.id}/ticket-types`;
export const seatsPath = (evId, ttId, q = '') => `/api/events/${evId}/ticket-types/${ttId}/seats${q}`;

export async function seatTT(token, org, ev, seats, extra = {}) {
  return api('POST', ttPath(org, ev), { token, body: { name: 'Stalls', price_cents: 1500, seats, ...extra } });
}

// An owner, an org, an event (draft unless publish is true) and one seated type.
export async function seatedEvent(seats = ['A1', 'A2', 'A3', 'A4', 'A5'], { publish = true, extra = {}, owner, org } = {}) {
  owner = owner || (await fx.registerUser());
  org = org || (await fx.createOrg(owner.token, { name: 'Lakeshore Stage Company' }));
  const ev = await fx.createEvent(owner.token, org.id);
  const res = await seatTT(owner.token, org, ev, seats, extra);
  if (res.status !== 201) throw new Error(`seated ticket type setup failed: ${show(res)}`);
  if (publish) await fx.publishEvent(owner.token, org.id, ev.id);
  return { owner, org, ev, tt: res.body.ticket_type };
}

// Every seat of a ticket type, following cursors.
export async function seatMap(evId, ttId, token) {
  const items = [];
  let cursor = null;
  for (let i = 0; i < 200; i += 1) {
    const q = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', seatsPath(evId, ttId, q), { token });
    if (res.status !== 200) return { res, items: null };
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) break;
  }
  return { items };
}

export const mapString = (items) => (items || []).map((s) => `${s.label}:${s.status}`).join(',');

export function order(token, evId, items, key = randomUUID(), extraBody = {}) {
  return api('POST', `/api/events/${evId}/orders`, { token, body: { items, ...extraBody }, headers: { 'Idempotency-Key': key } });
}
