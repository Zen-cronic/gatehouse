// Shared helpers for the fees-and-tax security checks (FT-S1 to FT-S5).
// Node 24, no dependencies. BASE_URL defaults to http://localhost:8189.
//
// Every script prints PASS or FAIL per check and exits non-zero on a FAIL.
// Only a refused connection (ECONNREFUSED, nothing was sent) is retried,
// after 20 s; any other failure is thrown, so a write is never sent twice.
// Response bodies are never printed: errors carry only the operation, the
// status and the error code (a register or login body holds a token).

import { randomBytes } from 'node:crypto';

export const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8189').replace(/\/$/, '');
export const CARD_OK = '4242424242424242';

/** One HTTP call. Returns { status, body, text, ms }. */
export async function api(method, path, { token, body, headers = {}, rawBody } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    h['content-type'] ??= 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    h['content-type'] ??= 'application/json';
  }
  for (let attempt = 0; ; attempt += 1) {
    const started = performance.now();
    try {
      const res = await fetch(`${BASE_URL}${path}`, { method, headers: h, body: payload });
      const text = await res.text();
      const ms = performance.now() - started;
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: res.status, body: parsed, text, ms };
    } catch (err) {
      const code = err.cause?.code ?? err.cause?.errors?.[0]?.code;
      if (code !== 'ECONNREFUSED' || attempt >= 3) throw new Error(`${method} ${path.split('?')[0]}: request failed (${code ?? err.message})`);
      console.log(`  (connection refused; retrying in 20 s)`);
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }
}

export function uniq(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

/** Wall-clock time `days` from now, as YYYY-MM-DDTHH:mm. */
export function localTime(days, hour) {
  const d = new Date(Date.now() + days * 86_400_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

export function must(step, res, status) {
  if (res.status !== status) {
    throw new Error(`setup step "${step}" expected ${status}, got ${res.status} ${res.body?.error?.code ?? ''}`.trim());
  }
  return res.body;
}

/** Runs async tasks with at most `limit` in flight. */
export async function pool(tasks, limit = 15) {
  const results = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= tasks.length) return;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

/** Check reporter. */
export function reporter(name) {
  let pass = 0;
  let fail = 0;
  const failures = [];
  return {
    check(id, ok, detail = '') {
      if (ok) pass += 1;
      else {
        fail += 1;
        failures.push(`${id}${detail ? `: ${detail}` : ''}`);
      }
      console.log(`${ok ? 'PASS' : 'FAIL'} ${id}${detail ? ` -- ${detail}` : ''}`);
    },
    finish() {
      console.log(`\n${name}: ${pass} passed, ${fail} failed`);
      if (fail) {
        console.log('Failures:');
        for (const f of failures) console.log(`  - ${f}`);
      }
      process.exit(fail ? 1 : 0);
    },
  };
}

export async function registerUser(name) {
  const email = `${uniq(name.split(' ')[0].toLowerCase())}@example.org`;
  const password = `pw-${randomBytes(12).toString('hex')}`;
  const body = must('register', await api('POST', '/api/auth/register', { body: { email, password, name } }), 201);
  return { id: body.user.id, email, name, token: body.token };
}

export async function createOrg(owner, name) {
  return must('create org', await api('POST', '/api/orgs', { token: owner.token, body: { name, slug: uniq('ft') } }), 201).org;
}

export async function addMember(owner, orgId, user, role = 'staff') {
  return must('add member', await api('POST', `/api/orgs/${orgId}/members`, { token: owner.token, body: { email: user.email, role } }), 201);
}

export async function createTeam(token, orgId, name, parentTeamId) {
  const body = parentTeamId ? { name, parent_team_id: parentTeamId } : { name };
  return must(`team ${name}`, await api('POST', `/api/orgs/${orgId}/teams`, { token, body }), 201).team;
}

export async function addTeamMember(token, orgId, teamId, userId, role) {
  return must('team member', await api('POST', `/api/orgs/${orgId}/teams/${teamId}/members`, { token, body: { user_id: userId, role } }), 201);
}

/** Creates an event (draft) with the given tax rate and optional team. */
export async function createEvent(token, orgId, { title = 'Harbour Lights Gala', tax_rate_bps, team_id } = {}) {
  const body = {
    title,
    description: 'An evening of live music.',
    timezone: 'America/Toronto',
    starts_at_local: localTime(40, 19),
    ends_at_local: localTime(40, 22),
  };
  if (tax_rate_bps !== undefined) body.tax_rate_bps = tax_rate_bps;
  if (team_id !== undefined) body.team_id = team_id;
  return must('create event', await api('POST', `/api/orgs/${orgId}/events`, { token, body }), 201).event;
}

export async function createTicketType(token, orgId, eventId, { name = 'General', price_cents, fee_cents, quantity = 100, max_per_order = 10 }) {
  const body = { name, price_cents, quantity, max_per_order };
  if (fee_cents !== undefined) body.fee_cents = fee_cents;
  return must('create ticket type', await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body }), 201).ticket_type;
}

export async function publish(token, orgId, eventId) {
  return must('publish', await api('POST', `/api/orgs/${orgId}/events/${eventId}/publish`, { token }), 200).event;
}

/** Creates an order. Returns the raw response. */
export function order(buyer, eventId, items, key = uniq('k')) {
  return api('POST', `/api/events/${eventId}/orders`, { token: buyer.token, headers: { 'idempotency-key': key }, body: { items } });
}

export async function buyAndPay(buyer, eventId, items) {
  const created = must('order', await order(buyer, eventId, items), 201);
  if (created.order.status === 'paid') return created;
  return must('pay', await api('POST', `/api/orders/${created.order.id}/pay`, { token: buyer.token, body: { card_number: CARD_OK } }), 200);
}

export function refund(owner, orgId, orderId, ticketIds, key = uniq('r')) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token: owner.token,
    headers: { 'idempotency-key': key },
    body: { ticket_ids: ticketIds },
  });
}

/** Every ledger entry and the summary, walking all pages. */
export async function readLedger(token, orgId) {
  const items = [];
  let cursor = null;
  let summary = null;
  let status = 200;
  const seen = new Set();
  for (;;) {
    const q = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100';
    const res = await api('GET', `/api/orgs/${orgId}/ledger${q}`, { token });
    if (res.status !== 200) return { status: res.status, body: res.body, items, summary };
    summary ??= res.body.summary;
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) break;
    if (seen.has(cursor)) throw new Error(`ledger of org ${orgId}: next_cursor repeated, the walk would loop`);
    seen.add(cursor);
  }
  return { status, items, summary };
}

/** Independent tax rule: (pricePaid + fee) * bps / 10000, halves up, BigInt. */
export function expectedTax(pricePaid, fee, bps) {
  const n = (BigInt(pricePaid) + BigInt(fee)) * BigInt(bps);
  return Number((n * 2n + 10_000n) / 20_000n);
}
