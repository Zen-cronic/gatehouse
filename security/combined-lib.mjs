// Shared pieces for the combined checks (security round 3): the places where
// Addendum A (teams) meets Addendum B (promo codes, fees and tax, transfers,
// seats). Black-box over HTTP; Node 24, no dependencies.
//
// BASE_URL defaults to http://localhost:8187 (the security stack). The
// webhook checks need WEBHOOK_ALLOWED_HOSTS=host.docker.internal on the stack.
// Nothing here prints a token, a full ticket code or a webhook secret.

import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

export const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8187').replace(/\/$/, '');
export const RECEIVER_HOST = process.env.WEBHOOK_TEST_HOST ?? 'host.docker.internal';
export const GOOD_CARD = '4242424242424242';
export const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
export const LEAK = /\bat [\w.<>]+ \(|node_modules|\bSELECT\b|\bINSERT\b|\bUPDATE\b.*\bSET\b|syntax error|relation "|stack|TypeError|ReferenceError/i;
export const ALL_TYPES = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled', 'ticket.transferred'];

/** One HTTP call: { status, headers, body, text }. */
export async function api(method, path, { token, body, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    h['content-type'] ??= 'application/json';
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(`${BASE_URL}${path}`, { method, headers: h, body: payload, redirect: 'manual' });
      const text = await res.text();
      let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
      return { status: res.status, headers: res.headers, body: parsed, text };
    } catch (err) {
      // An oversized body can be cut by the server after it has answered 413.
      if (attempt >= 2) return { status: 0, headers: new Headers(), body: null, text: String(err?.cause?.code ?? err) };
    }
  }
}

export const uniq = (p) => `${p}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
export const st = (r) => `${r.status}${r.body?.error?.code ? ` ${r.body.error.code}` : ''}`;
export const cut = (c) => (typeof c === 'string' ? `${c.slice(0, 4)}…` : String(c));

export function localTime(days, hour = 19) {
  const d = new Date(Date.now() + days * 86_400_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(hour)}:00`;
}

/** Reporter: PASS, FAIL, INFO, NOTRUN lines and a summary; exit code 1 on any FAIL. */
export function reporter(name) {
  const counts = { PASS: 0, FAIL: 0, INFO: 0, NOTRUN: 0 };
  const fails = [];
  const line = (v, id, text) => {
    counts[v] += 1;
    if (v === 'FAIL') fails.push(`${id} ${text}`);
    console.log(`${v.padEnd(6)} ${id.padEnd(4)} ${text}`);
  };
  return {
    ok: (id, cond, text) => { line(cond ? 'PASS' : 'FAIL', id, text); return cond; },
    info: (id, text) => line('INFO', id, text),
    notrun: (id, text) => line('NOTRUN', id, text),
    done() {
      console.log(`\n${name}: ${counts.PASS} pass, ${counts.FAIL} fail, ${counts.INFO} info, ${counts.NOTRUN} not run`);
      for (const f of fails) console.log(`  FAIL ${f}`);
      if (counts.FAIL) process.exitCode = 1;
      return counts;
    },
  };
}

export function must(step, res, status) {
  if (res.status !== status) throw new Error(`setup "${step}" expected ${status}, got ${st(res)}`);
  return res.body;
}

export async function register(name) {
  const email = `${uniq(name.split(' ')[0].toLowerCase())}@example.org`;
  const b = must('register', await api('POST', '/api/auth/register', { body: { email, password: `pw-${randomBytes(12).toString('hex')}`, name } }), 201);
  return { id: b.user.id, email, name, token: b.token };
}

export const order = (token, eventId, items, { promo, key = randomUUID(), extra = {} } = {}) =>
  api('POST', `/api/events/${eventId}/orders`, {
    token, headers: { 'idempotency-key': key },
    body: { items, ...(promo === undefined ? {} : { promo_code: promo }), ...extra },
  });
export const pay = (token, orderId) => api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: GOOD_CARD } });

export async function buy(token, eventId, ttId, quantity, promo) {
  const o = must('order', await order(token, eventId, [{ ticket_type_id: ttId, quantity }], { promo }), 201);
  if (o.order.status === 'paid') return { order: o.order, tickets: o.tickets };
  const p = must('pay', await pay(token, o.order.id), 200);
  return { order: p.order, tickets: p.tickets };
}

export const refund = (token, orgId, orderId, ticketIds, key = randomUUID()) =>
  api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, { token, headers: { 'idempotency-key': key }, body: { ticket_ids: ticketIds } });
export const transfer = (token, ticketId, toEmail) => api('POST', `/api/tickets/${ticketId}/transfer`, { token, body: { to_email: toEmail } });
export const checkIn = (token, orgId, eventId, code) => api('POST', `/api/orgs/${orgId}/events/${eventId}/check-in`, { token, body: { code } });

/** Every page of a list route; { status, items, pages }. */
export async function walk(token, path) {
  const items = [];
  const pages = [];
  let cursor = null;
  for (let i = 0; i < 100; i += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    pages.push(res);
    if (res.status !== 200) return { status: res.status, items, pages, res };
    items.push(...res.body.items);
    if (!res.body.next_cursor) return { status: 200, items, pages, res, body: res.body };
    cursor = res.body.next_cursor;
  }
  throw new Error(`${path} never ended`);
}

/** A local webhook receiver reachable from the API container. */
export async function receiver() {
  const hits = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { hits.push({ path: req.url, raw: Buffer.concat(chunks).toString('utf8') }); res.writeHead(204).end(); });
  });
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  const port = server.address().port;
  return { hits, url: (p) => `http://${RECEIVER_HOST}:${port}/${p}`, close: () => new Promise((r) => server.close(r)) };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const together = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
export function tally(list) {
  const out = {};
  for (const r of list) out[st(r)] = (out[st(r)] || 0) + 1;
  return out;
}

/** Whether the stack sells seated ticket types (Addendum B part 3 landed). */
export async function seatsBuilt(token, orgId, eventId) {
  const res = await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, {
    token, body: { name: `Probe seats ${uniq('s')}`, price_cents: 1000, seats: ['Z1'] },
  });
  return { built: res.status === 201 && res.body?.ticket_type?.seated === true, res };
}

/**
 * The shared two-org fixture with teams, fees, tax, promo codes, orders,
 * refunds and transfers. Callers in org A:
 *   owner, leadMusic (lead of Music), memberMusic (member of Music),
 *   staffSports (member of Sports, the sibling of Music), leadSports (lead of
 *   Sports), staffNoTeam (staff in no team), formerLead (was lead of Music,
 *   now only a member of Sports).
 * Org B: ownerB with one event. Non-members: buyer, recipient.
 * Events of A: music (team Music), sports (team Sports), none (no team).
 * Each event: fee and tax, a promo code, a paid order of 4 tickets bought
 * with the code by `buyer`; ticket 0 refunded, ticket 1 transferred to
 * `recipient`, ticket 2 checked in, ticket 3 kept.
 */
export async function buildWorld({ hooks = false } = {}) {
  const tag = uniq('r3');
  const [owner, ownerB, buyer, recipient] = await Promise.all([
    register('Augustina Pellegrini'), register('Rasmus Thorvaldsen'), register('Imogen Achebe'), register('Casimir Delacroix-Mbeki'),
  ]);
  const orgA = must('org A', await api('POST', '/api/orgs', { token: owner.token, body: { name: `Harbourfront Hall ${tag}`, slug: uniq('hh') } }), 201).org;
  const orgB = must('org B', await api('POST', '/api/orgs', { token: ownerB.token, body: { name: `Kingsway Arena ${tag}`, slug: uniq('ka') } }), 201).org;
  const A = `/api/orgs/${orgA.id}`;
  const team = async (name, parent) => must('team', await api('POST', `${A}/teams`, { token: owner.token, body: { name: `${name} ${tag}`, ...(parent ? { parent_team_id: parent } : {}) } }), 201).team;
  const music = await team('Music');
  const sports = await team('Sports');
  const member = async (name, role = 'staff') => {
    const u = await register(name);
    must('add member', await api('POST', `${A}/members`, { token: owner.token, body: { email: u.email, role } }), 201);
    return u;
  };
  const users = {
    owner, ownerB, buyer, recipient,
    leadMusic: await member('Ottoline Varga'),
    memberMusic: await member('Desmond Ferreira-Holt'),
    staffSports: await member('Yusra Lindqvist'),
    leadSports: await member('Florian Adeyemi'),
    staffNoTeam: await member('Perpetua Nakamura'),
    formerLead: await member('Lazarus Oyelowo'),
  };
  const join = async (t, u, role) => must('team member', await api('POST', `${A}/teams/${t.id}/members`, { token: owner.token, body: { user_id: u.id, role } }), 201);
  await join(music, users.leadMusic, 'lead');
  await join(music, users.memberMusic, 'member');
  await join(sports, users.staffSports, 'member');
  await join(sports, users.leadSports, 'lead');
  await join(music, users.formerLead, 'lead');
  await join(sports, users.formerLead, 'member');

  const rx = hooks ? await receiver() : null;
  const hookIds = {};
  if (rx) {
    for (const [who, org] of [['owner', orgA], ['leadMusic', orgA], ['leadSports', orgA], ['formerLead', orgA], ['ownerB', orgB]]) {
      const res = await api('POST', `/api/orgs/${org.id}/webhooks`, { token: users[who].token, body: { url: rx.url(who), events: ALL_TYPES } });
      must(`webhook ${who}`, res, 201);
      hookIds[who] = res.body.webhook.id;
    }
  }
  // The former lead leaves Music: from now on they lead nothing and see only Sports.
  must('former lead leaves', await api('DELETE', `${A}/teams/${music.id}/members/${users.formerLead.id}`, { token: owner.token }), 204);

  const mkEvent = async (org, token, title, teamId, { price, fee, bps }) => {
    const e = must('event', await api('POST', `/api/orgs/${org.id}/events`, {
      token, body: { title, description: 'Evening programme.', timezone: 'America/Toronto', starts_at_local: localTime(30), ends_at_local: localTime(30, 22), tax_rate_bps: bps, ...(teamId ? { team_id: teamId } : {}) },
    }), 201).event;
    const tt = must('tt', await api('POST', `/api/orgs/${org.id}/events/${e.id}/ticket-types`, { token, body: { name: 'Stalls', price_cents: price, fee_cents: fee, quantity: 400, max_per_order: 50 } }), 201).ticket_type;
    must('publish', await api('POST', `/api/orgs/${org.id}/events/${e.id}/publish`, { token }), 200);
    const code = `R3${randomBytes(4).toString('hex').toUpperCase()}`;
    const promo = must('promo', await api('POST', `/api/orgs/${org.id}/events/${e.id}/promo-codes`, { token, body: { code, discount_type: 'percent', discount_value: 10 } }), 201).promo_code;
    return { org, event: e, tt, promo, code };
  };
  const events = {
    music: await mkEvent(orgA, owner.token, `Chamber Night ${tag}`, music.id, { price: 1717, fee: 133, bps: 1300 }),
    sports: await mkEvent(orgA, owner.token, `Derby Day ${tag}`, sports.id, { price: 2929, fee: 177, bps: 500 }),
    none: await mkEvent(orgA, owner.token, `Open House ${tag}`, null, { price: 3131, fee: 99, bps: 800 }),
    b: await mkEvent(orgB, ownerB.token, `Arena Finals ${tag}`, null, { price: 4141, fee: 211, bps: 1500 }),
  };
  for (const ev of Object.values(events)) {
    const { order: o, tickets } = await buy(buyer.token, ev.event.id, ev.tt.id, 4, ev.code);
    ev.order = o;
    ev.tickets = tickets;
    ev.codes = tickets.map((t) => t.code);
    const ownerTok = ev.org.id === orgA.id ? owner.token : ownerB.token;
    must('refund', await refund(ownerTok, ev.org.id, o.id, [tickets[0].id]), 201);
    const moved = must('transfer', await transfer(buyer.token, tickets[1].id, recipient.email), 200).ticket;
    const held = must('recipient read', await api('GET', `/api/tickets/${moved.id}`, { token: recipient.token }), 200).ticket;
    ev.newCode = held.code;
    must('check-in', await checkIn(ownerTok, ev.org.id, ev.event.id, tickets[2].code), 200);
    const promoRead = must('promo list', await api('GET', `/api/orgs/${ev.org.id}/events/${ev.event.id}/promo-codes`, { token: ownerTok }), 200);
    ev.promo = promoRead.items.find((p) => p.id === ev.promo.id) ?? ev.promo;
  }
  return { tag, orgA, orgB, teams: { music, sports }, users, events, rx, hookIds };
}

/**
 * Markers of one event that must never reach a caller who cannot see it:
 * the event, order, ticket and promo ids, the promo code, every ticket code
 * (old and new).
 */
export function markersOf(ev) {
  const m = [ev.event.id, ev.order.id, ev.promo.id, ev.code, ...ev.tickets.map((t) => t.id), ...ev.codes];
  if (ev.newCode) m.push(ev.newCode);
  return m.filter(Boolean);
}
