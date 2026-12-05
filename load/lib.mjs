// Shared helpers for the load seed and the correctness scenarios (C1 to C13).
// Node 24, global fetch, no dependencies. Every scenario talks to the API over
// HTTP only and reads the end state back through the API.

import { randomBytes, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';

export const BASE_URL = (process.env.BASE_URL || 'http://localhost:8186').replace(/\/$/, '');
export const COMPOSE_PROJECT = process.env.COMPOSE_PROJECT || 'gatehouse-probe';
export const ROUNDS = Number(process.env.ROUNDS || 10);

// Requests

const timings = [];

export async function api(method, path, { token, body, headers = {}, form, timeoutMs = 30000 } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const started = performance.now();
  const startedAt = Date.now();
  let res;
  try {
    res = await fetch(BASE_URL + path, { method, headers: h, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const ms = performance.now() - started;
    return { status: 0, body: null, text: String(err?.cause?.code || err?.name || err), ms, method, path, startedAt, endedAt: Date.now() };
  }
  const text = await res.text();
  const ms = performance.now() - started;
  timings.push(ms);
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, text, ms, headers: res.headers, method, path, startedAt, endedAt: Date.now() };
}

export function code(res) {
  return res?.body?.error?.code;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]);
}

export function latencySummary() {
  return { requests: timings.length, p50: percentile(timings, 50), p95: percentile(timings, 95), p99: percentile(timings, 99) };
}

/** Counts responses by "status code" or "status code/error code". */
export function tally(responses) {
  const out = {};
  for (const r of responses) {
    const k = r.status === 0 ? `no_response(${r.text})` : code(r) ? `${r.status} ${code(r)}` : `${r.status}`;
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/** A short request/response line for a reproduction. */
export function show(res, reqBody) {
  const b = reqBody === undefined ? '' : ` ${JSON.stringify(reqBody)}`;
  return `${res.method} ${res.path}${b} -> ${res.status} ${(res.text || '').slice(0, 300)}`;
}

export function uniq(prefix = 'x') {
  return `${prefix}-${randomBytes(5).toString('hex')}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Route detection: with no token, a built route answers 401 (auth comes
// first, D1); an unbuilt one answers 404 not_found.

export async function routeExists(method, path) {
  const res = await api(method, path, { body: method === 'GET' ? undefined : {} });
  return !(res.status === 404 && code(res) === 'not_found');
}

export async function requireRoutes(id, routes) {
  for (const [method, path] of routes) {
    if (!(await routeExists(method, path))) {
      finish({ id, status: 'skip', note: `route ${method} ${path} answers 404 not_found (not built yet)` });
    }
  }
}

// Names for made-up people, organisations and events.

const FIRST = ['Amara', 'Bruno', 'Chloe', 'Dmitri', 'Elena', 'Farah', 'Gareth', 'Hana', 'Ivan', 'Julia', 'Kenji', 'Leila', 'Mateo', 'Nadia', 'Oscar', 'Priya', 'Quentin', 'Rosa', 'Samir', 'Tessa', 'Umar', 'Vera', 'Wesley', 'Ximena', 'Yusuf', 'Zoe', 'Aiden', 'Bianca', 'Callum', 'Daria'];
const LAST = ['Okafor', 'Lindqvist', 'Moreau', 'Petrov', 'Castillo', 'Haddad', 'Pryce', 'Tanaka', 'Novak', 'Brennan', 'Sato', 'Rahimi', 'Ferreira', 'Kowalski', 'Lindgren', 'Raman', 'Dubois', 'Alvarez', 'Nasser', 'Whitfield', 'Qureshi', 'Horvat', 'Ashby', 'Reyes', 'Demir', 'Fitzgerald', 'Mensah', 'Rossi', 'MacLeod', 'Volkova'];
const ORG_A = ['Harbourfront', 'Junction', 'Danforth', 'Riverdale', 'Leslieville', 'Roncesvalles', 'Kensington', 'Parkdale', 'Annex', 'Cabbagetown', 'Liberty', 'Bloor', 'Ossington', 'Dufferin', 'Queen West', 'Distillery', 'Yorkville', 'Corktown', 'Trinity', 'Bellwoods', 'Midtown', 'Lakeshore'];
const ORG_B = ['Music Hall', 'Arts Collective', 'Comedy Club', 'Jazz Society', 'Film Society', 'Theatre Company', 'Supper Club', 'Book Fair', 'Running Club', 'Folk Festival', 'Design Week', 'Food Market'];
const EVENT_A = ['Late Night', 'Spring', 'Winter', 'Summer', 'Autumn', 'Sunday', 'Friday', 'Midweek', 'Harvest', 'Lantern', 'Open Air', 'Rooftop'];
const EVENT_B = ['Jazz Session', 'Comedy Showcase', 'Folk Night', 'Film Screening', 'Poetry Reading', 'Makers Market', 'Wine Tasting', 'String Quartet', 'Dance Party', 'Author Talk', 'Food Fair', 'Choir Concert', 'Startup Mixer', 'Vinyl Swap'];

const pick = (list, i) => list[i % list.length];
export function personName(i = Math.floor(Math.random() * 900)) {
  return `${pick(FIRST, i)} ${pick(LAST, Math.floor(i / FIRST.length) + i)}`;
}
export function orgName(i) {
  return `${pick(ORG_A, i)} ${pick(ORG_B, Math.floor(i / 3) + i)}`;
}
export function eventTitle(i) {
  return `${pick(EVENT_A, i)} ${pick(EVENT_B, Math.floor(i / 5) + i)}`;
}

// Fixtures through the public API.

export const CARD_OK = '4242424242424242';
export const CARD_DECLINE = '4000000000000002';

export function strongPassword() {
  return `pw-${randomBytes(12).toString('base64url')}`;
}

export async function registerUser(i) {
  const name = personName(i);
  const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${randomBytes(4).toString('hex')}@example.com`;
  const password = strongPassword();
  const res = await api('POST', '/api/auth/register', { body: { email, password, name } });
  if (res.status !== 201) throw new Error(`register failed: ${show(res)}`);
  return { user: res.body.user, token: res.body.token, email, password, name };
}

/** Registers n users, a few at a time (password hashing is slow by design). */
export async function registerUsers(n, concurrency = 8) {
  const out = [];
  let next = 0;
  async function worker() {
    while (next < n) {
      const i = next++;
      out[i] = await registerUser(i + Math.floor(Math.random() * 500));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker));
  return out;
}

export async function createOrg(token, i = Math.floor(Math.random() * 500)) {
  const name = orgName(i);
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomBytes(3).toString('hex')}`.slice(0, 40);
  const res = await api('POST', '/api/orgs', { token, body: { name, slug } });
  if (res.status !== 201) throw new Error(`create org failed: ${show(res)}`);
  return res.body.org;
}

/** Wall-clock time `days` from now, at `hour`:00, as YYYY-MM-DDTHH:mm. */
export function localTime(days, hour = 19) {
  const d = new Date(Date.now() + days * 86400000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

export async function createEvent(token, orgId, { i = Math.floor(Math.random() * 500), days = 30 } = {}) {
  const res = await api('POST', `/api/orgs/${orgId}/events`, {
    token,
    body: {
      title: eventTitle(i),
      description: 'Doors open thirty minutes before the start. All ages welcome.',
      timezone: 'America/Toronto',
      starts_at_local: localTime(days, 19),
      ends_at_local: localTime(days, 22),
    },
  });
  if (res.status !== 201) throw new Error(`create event failed: ${show(res)}`);
  return res.body.event;
}

export async function createTicketType(token, orgId, eventId, fields = {}) {
  const body = { name: 'General Admission', price_cents: 2500, quantity: 10, ...fields };
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body });
  if (res.status !== 201) throw new Error(`create ticket type failed: ${show(res, body)}`);
  return res.body.ticket_type;
}

export async function publish(token, orgId, eventId) {
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/publish`, { token });
  if (res.status !== 200) throw new Error(`publish failed: ${show(res)}`);
  return res.body.event;
}

/** An owner, an org, a published event with the given ticket types. */
export async function setupEvent(owner, types = [{}]) {
  const org = owner.org || (owner.org = await createOrg(owner.token));
  const event = await createEvent(owner.token, org.id);
  const ticketTypes = [];
  for (const t of types) ticketTypes.push(await createTicketType(owner.token, org.id, event.id, t));
  await publish(owner.token, org.id, event.id);
  return { org, event, ticketTypes };
}

export async function remaining(eventId, ttId) {
  const res = await api('GET', `/api/events/${eventId}`);
  if (res.status !== 200) return { error: show(res) };
  const tt = res.body.ticket_types.find((t) => t.id === ttId);
  return tt ? tt.remaining : null;
}

export async function memberRemaining(token, orgId, eventId, ttId) {
  const res = await api('GET', `/api/orgs/${orgId}/events/${eventId}`, { token });
  const tt = res.body?.ticket_types?.find((t) => t.id === ttId);
  return tt ? tt.remaining : null;
}

export function order(token, eventId, items, key = randomUUID()) {
  return api('POST', `/api/events/${eventId}/orders`, { token, body: { items }, headers: { 'idempotency-key': key } });
}

export function pay(token, orderId, card = CARD_OK) {
  return api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: card } });
}

export async function buy(token, eventId, ttId, quantity = 1) {
  const o = await order(token, eventId, [{ ticket_type_id: ttId, quantity }]);
  if (o.status !== 201) throw new Error(`order failed: ${show(o)}`);
  if (o.body.order.status === 'paid') return o.body;
  const p = await pay(token, o.body.order.id);
  if (p.status !== 200) throw new Error(`pay failed: ${show(p)}`);
  return p.body;
}

export function refund(ownerToken, orgId, orderId, ticketIds, key = randomUUID()) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, { token: ownerToken, body: { ticket_ids: ticketIds }, headers: { 'idempotency-key': key } });
}

/** Follows next_cursor through a whole list. */
export async function listAll(token, path, max = 100000) {
  const items = [];
  let cursor = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    if (res.status !== 200) throw new Error(`list failed: ${show(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (res.body.summary) items.summary = res.body.summary;
  } while (cursor && items.length < max);
  return items;
}

export async function ledger(ownerToken, orgId) {
  const entries = await listAll(ownerToken, `/api/orgs/${orgId}/ledger`);
  return { entries, summary: entries.summary };
}

/** Imports comp tickets through the CSV route and returns their attendee rows. */
export async function importComps(token, orgId, eventId, ticketTypeName, n) {
  const rows = ['email,name,ticket_type'];
  for (let i = 0; i < n; i++) {
    const name = personName(i);
    rows.push(`${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${randomBytes(3).toString('hex')}@example.com,${name},${ticketTypeName}`);
  }
  const form = new FormData();
  form.append('file', new Blob([rows.join('\n') + '\n'], { type: 'text/csv' }), 'guests.csv');
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/attendees/import`, { token, form });
  if (res.status !== 200 || res.body.imported !== n) throw new Error(`import failed: ${show(res)}`);
  return listAll(token, `/api/orgs/${orgId}/events/${eventId}/attendees`);
}

/** Fires every thunk at once, after all are built. */
export function together(thunks) {
  return Promise.all(thunks.map((f) => f()));
}

export function compose(args, { timeoutMs = 180000 } = {}) {
  return execFileSync('docker', ['compose', '-p', COMPOSE_PROJECT, ...args], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The same, without blocking the event loop (traffic keeps flowing meanwhile). */
export function composeAsync(args, { timeoutMs = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('docker', ['compose', '-p', COMPOSE_PROJECT, ...args], { encoding: 'utf8', timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr }));
      else resolve(stdout);
    });
  });
}

export async function waitHealthy(limitMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < limitMs) {
    const res = await api('GET', '/api/health', { timeoutMs: 2000 });
    if (res.status === 200 && res.body?.status === 'ok') return Date.now() - started;
    await sleep(250);
  }
  return null;
}

/** Holds the stack was started with: the length of a fresh order's hold, in seconds. */
export function holdSeconds(orderBody) {
  if (!orderBody?.expires_at) return null;
  return (Date.parse(orderBody.expires_at) - Date.parse(orderBody.created_at)) / 1000;
}

// Rounds and results

/**
 * Runs `round(n)` ROUNDS times. A round returns { ok, numbers, repro }.
 * Prints the RESULT line run.sh reads, and exits 1 on any bad round.
 */
export async function runRounds(id, round, { rounds = ROUNDS } = {}) {
  const results = [];
  for (let n = 1; n <= rounds; n++) {
    let r;
    try {
      r = await round(n);
    } catch (err) {
      r = { ok: false, repro: [`round ${n} threw: ${err.stack || err}`] };
    }
    if (r.skip) finish({ id, status: 'skip', note: r.skip });
    results.push(r);
    console.log(`${id} round ${n}/${rounds}: ${r.ok ? 'ok' : 'BAD'} ${JSON.stringify(r.numbers || {})}`);
    if (!r.ok) for (const line of r.repro || []) console.log(`  ${line}`);
  }
  const bad = results.filter((r) => !r.ok);
  finish({
    id,
    status: bad.length ? 'fail' : 'pass',
    rounds,
    bad_rounds: bad.length,
    numbers: { ...mergeNumbers(results), latency_ms: latencySummary() },
    repro: bad.length ? bad[0].repro : undefined,
    note: results.find((r) => r.note)?.note,
  });
}

function mergeNumbers(results) {
  const out = {};
  for (const r of results) {
    for (const [k, v] of Object.entries(r.numbers || {})) {
      if (typeof v === 'number') out[k] = (out[k] || 0) + v;
      else if (v && typeof v === 'object') {
        out[k] = out[k] || {};
        for (const [kk, vv] of Object.entries(v)) if (typeof vv === 'number') out[k][kk] = (out[k][kk] || 0) + vv;
      }
    }
  }
  return out;
}

export function finish(result) {
  console.log(`RESULT ${JSON.stringify(result)}`);
  process.exit(result.status === 'fail' ? 1 : 0);
}
