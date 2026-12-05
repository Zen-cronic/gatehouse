// Round 4: everything together. One mixed workload on the seeded org with
// teams (load/seed.mjs, then load/seed-teams.mjs), on a stack with a short
// hold (ORDER_HOLD_SECONDS 3 to 10) so holds lapse during the run.
//
// Four workload events are added to the seeded org:
//   E1 general admission, 4,000 tickets, fee 250, tax 13%, in a team with a lead,
//      code TAKE20 (20% off, at most 25 redemptions)
//   E2 general admission, 3,000 tickets, no fee, no tax, code FRIENDS (500 cents off,
//      unlimited); the owner cancels E2 halfway through the run
//   E3 seated (1,200 seats) when the API takes `seats`, otherwise general
//      admission, 1,200; fee 100, tax 5%
//   E4 general admission, 60 tickets (sells out), no code
// CLIENTS buyers (default 50) for SECONDS (default 180): order with and without
// a code, on seated and unseated types; pay (5% declined); cancel; leave holds
// to lapse; transfer paid tickets to another buyer; the owner and staff check in
// and refund (a lead refunds on E1); readers page the public list, the org
// order list, the attendee list and the ledger.
// Afterwards, once the sweeper has had time, every invariant is checked through
// the API and the database, and reported as a count checked and a count broken:
//   no ticket type oversold; no seat held or sold twice; each code within its
//   maximum and live at most once per user; every ticket in exactly one state;
//   the ledger balanced against orders and refunds to the cent; no order left
//   pending past its expiry; no 5xx.
//
//   CLIENTS=50 SECONDS=180 node load/scenarios/mixed-all.mjs

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COMPOSE_PROJECT, api, code, finish, ledger, listAll, percentile, sleep, tally } from '../lib.mjs';

const ID = 'MIX';
const CLIENTS = Number(process.env.CLIENTS || 50);
const SECONDS = Number(process.env.SECONDS || 180);
const seed = JSON.parse(readFileSync(fileURLToPath(new URL('../.seed.json', import.meta.url)), 'utf8'));
if (!seed.teams) finish({ id: ID, status: 'skip', note: 'the seed has no teams: run load/seed-teams.mjs first' });
const org = seed.org_id;
const owner = seed.owner.token;
const staff = seed.staff.token;
const lead = seed.teams.staff.find((s) => s.memberships.some((m) => m.role === 'lead' && m.level === 1));
const pickOne = (l) => l[Math.floor(Math.random() * l.length)];

function psql(sql) {
  return execFileSync('docker', ['compose', '-p', COMPOSE_PROJECT, 'exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-qtA', '-F', '|', '-c', sql], { encoding: 'utf8' }).trim();
}

async function must(res, want, what) {
  if (res.status !== want) throw new Error(`${what}: ${res.status} ${res.text}`);
  return res.body;
}

// Setup
psql('select 1'); // fails early when the database cannot be reached

async function makeEvent(title, { team, tax = 0 } = {}) {
  const body = { title, description: 'Doors open thirty minutes before the start.', timezone: 'America/Toronto', starts_at_local: '2027-02-14T19:00', ends_at_local: '2027-02-14T22:00', tax_rate_bps: tax };
  if (team) body.team_id = team;
  return (await must(await api('POST', `/api/orgs/${org}/events`, { token: owner, body }), 201, `create ${title}`)).event;
}
async function makeType(eventId, fields) {
  const res = await api('POST', `/api/orgs/${org}/events/${eventId}/ticket-types`, { token: owner, body: { max_per_order: 4, ...fields } });
  return res;
}
const publish = async (id) => must(await api('POST', `/api/orgs/${org}/events/${id}/publish`, { token: owner }), 200, 'publish');
const promo = async (eventId, body) => (await must(await api('POST', `/api/orgs/${org}/events/${eventId}/promo-codes`, { token: owner, body }), 201, 'promo code')).promo_code;

const leadTeam = lead.memberships.find((m) => m.role === 'lead').team;
const e1 = await makeEvent('Harbourfront Winter Jazz Night', { team: leadTeam, tax: 1300 });
const t1 = await must(await makeType(e1.id, { name: 'General Admission', price_cents: 4500, fee_cents: 250, quantity: 4000 }), 201, 'E1 type');
const e2 = await makeEvent('Danforth Comedy Showcase');
const t2 = await must(await makeType(e2.id, { name: 'General Admission', price_cents: 2500, quantity: 3000 }), 201, 'E2 type');
const e3 = await makeEvent('Roncesvalles String Quartet', { tax: 500 });
const labels = Array.from({ length: 1200 }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 50))}${(i % 50) + 1}`);
let seatedRes = await makeType(e3.id, { name: 'Orchestra', price_cents: 6000, fee_cents: 100, seats: labels });
const seated = seatedRes.status === 201;
if (!seated) seatedRes = await makeType(e3.id, { name: 'Orchestra', price_cents: 6000, fee_cents: 100, quantity: 1200 });
const t3 = await must(seatedRes, 201, 'E3 type');
const e4 = await makeEvent('Kensington Vinyl Swap');
const t4 = await must(await makeType(e4.id, { name: 'General Admission', price_cents: 1500, quantity: 60 }), 201, 'E4 type');
for (const e of [e1, e2, e3, e4]) await publish(e.id);
const p1 = await promo(e1.id, { code: 'TAKE20', discount_type: 'percent', discount_value: 20, max_redemptions: 25 });
const p2 = await promo(e2.id, { code: 'FRIENDS', discount_type: 'amount', discount_value: 500 });
const events = [
  { ev: e1, tt: t1.ticket_type, code: 'TAKE20' },
  { ev: e2, tt: t2.ticket_type, code: 'FRIENDS' },
  { ev: e3, tt: t3.ticket_type, code: null, seated },
  { ev: e4, tt: t4.ticket_type, code: null },
];
const live = new Set(events.map((e) => e.ev.id));
console.log(`setup: 4 events (E3 ${seated ? 'seated' : 'not seated: the API did not take seats'}), codes TAKE20 and FRIENDS, lead ${lead.id} on E1`);

// Workload
const buyers = seed.buyers.slice(0, CLIENTS);
const responses = [];
const timeline = [];
const tickets = new Map(); // ticket id -> { order, event, holder (buyer index) }
const rec = (kind, r) => { r.kind = kind; responses.push(r); return r; };
const deadline = Date.now() + SECONDS * 1000;
let cancelled = null;

async function client(i) {
  const me = buyers[i];
  const pending = [];
  while (Date.now() < deadline) {
    const r = Math.random();
    if (r < 0.34 || !pending.length) {
      const e = pickOne(events.filter((x) => live.has(x.ev.id)));
      const n = 1 + Math.floor(Math.random() * 2);
      const line = e.seated ? { ticket_type_id: e.tt.id, seats: Array.from({ length: n }, () => pickOne(labels)).filter((v, k, a) => a.indexOf(v) === k) } : { ticket_type_id: e.tt.id, quantity: n };
      const body = { items: [line] };
      if (e.code && Math.random() < 0.4) body.promo_code = e.code;
      const res = rec('order', await api('POST', `/api/events/${e.ev.id}/orders`, { token: me.token, body, headers: { 'idempotency-key': randomUUID() } }));
      if (res.status === 201 && res.body.order.status === 'pending' && Math.random() < 0.8) pending.push(res.body.order.id);
    } else if (r < 0.54) {
      const id = pending.shift();
      const res = rec('pay', await api('POST', `/api/orders/${id}/pay`, { token: me.token, body: { card_number: Math.random() < 0.05 ? '4000000000000002' : '4242424242424242' } }));
      if (res.status === 200) for (const t of res.body.tickets) tickets.set(t.id, { order: id, event: res.body.order.event_id, holder: i });
    } else if (r < 0.59) {
      rec('cancel', await api('POST', `/api/orders/${pending.shift()}/cancel`, { token: me.token }));
    } else if (r < 0.67) {
      const mine = [...tickets].filter(([, t]) => t.holder === i);
      if (!mine.length) continue;
      const [tid, t] = pickOne(mine);
      const to = (i + 1 + Math.floor(Math.random() * (buyers.length - 1))) % buyers.length;
      const res = rec('transfer', await api('POST', `/api/tickets/${tid}/transfer`, { token: me.token, body: { to_email: buyers[to].email } }));
      if (res.status === 200) t.holder = to;
    } else if (r < 0.74) {
      const all = [...tickets];
      if (!all.length) continue;
      const [, t] = pickOne(all);
      const detail = await api('GET', `/api/orders/${t.order}`, { token: owner });
      const ticket = pickOne(detail.body?.tickets || [{}]);
      if (!ticket.code) continue;
      rec('check-in', await api('POST', `/api/orgs/${org}/events/${t.event}/check-in`, { token: Math.random() < 0.5 ? staff : owner, body: { code: ticket.code } }));
    } else if (r < 0.81) {
      const all = [...tickets];
      if (!all.length) continue;
      const [tid, t] = pickOne(all);
      const by = t.event === e1.id && Math.random() < 0.5 ? lead.token : owner;
      rec('refund', await api('POST', `/api/orgs/${org}/orders/${t.order}/refunds`, { token: by, body: { ticket_ids: [tid] }, headers: { 'idempotency-key': randomUUID() } }));
    } else {
      const k = Math.floor(Math.random() * 4);
      const e = pickOne(events);
      if (k === 0) rec('read', await api('GET', '/api/events'));
      else if (k === 1) rec('read', await api('GET', `/api/orgs/${org}/orders`, { token: staff }));
      else if (k === 2) rec('read', await api('GET', `/api/orgs/${org}/events/${e.ev.id}/attendees`, { token: staff }));
      else rec('read', await api('GET', `/api/orgs/${org}/ledger`, { token: owner }));
    }
  }
}

const canceller = (async () => {
  await sleep((SECONDS * 1000) / 2);
  live.delete(e2.id);
  cancelled = rec('event-cancel', await api('POST', `/api/orgs/${org}/events/${e2.id}/cancel`, { token: owner, timeoutMs: 120000 }));
  timeline.push(`event cancel of E2 answered ${cancelled.status} in ${Math.round(cancelled.ms)} ms`);
})();
const t0 = Date.now();
await Promise.all([...buyers.map((_, i) => client(i)), canceller]);
const ran = (Date.now() - t0) / 1000;

// Let every hold lapse and the sweeper run.
const holdRow = psql("select coalesce(max(extract(epoch from expires_at - created_at)), 0) from orders where event_id in (" + events.map((e) => `'${e.ev.id}'`).join(',') + ") and expires_at is not null");
const holdSeconds = Math.ceil(Number(holdRow || 0));
await sleep(Math.min(holdSeconds, 15) * 1000 + 8000);

// Invariants
const inv = [];
const check = (name, checked, broken, examples = []) => inv.push({ name, checked, broken, examples: examples.slice(0, 3) });
const ids = events.map((e) => `'${e.ev.id}'`).join(',');

// 1. No ticket type oversold: counters within quantity, and equal to live tickets and live holds.
{
  const rows = psql(`select tt.id, tt.quantity, tt.held, tt.sold,
      (select count(*) from tickets t where t.ticket_type_id = tt.id and t.status in ('valid','checked_in')),
      (select coalesce(sum(oi.quantity),0) from order_items oi join orders o on o.id = oi.order_id where oi.ticket_type_id = tt.id and o.status = 'pending' and o.expires_at > now())
    from ticket_types tt join events e on e.id = tt.event_id where e.org_id = '${org}'`).split('\n').filter(Boolean).map((l) => l.split('|').map((x, k) => (k ? Number(x) : x)));
  const bad = rows.filter(([, q, held, sold, live, holds]) => held + sold > q || sold !== live || held !== holds);
  check('no ticket type oversold (held + sold within quantity; sold equals live tickets; held equals live holds)', rows.length, bad.length, bad.map((r) => JSON.stringify(r)));
  const pub = await api('GET', `/api/events/${e4.id}`);
  check('remaining never negative (public read of the sold-out event)', 1, pub.body?.ticket_types?.some((t) => t.remaining < 0) ? 1 : 0);
}

// 2. No seat held or sold twice.
if (seated) {
  const att = await listAll(owner, `/api/orgs/${org}/events/${e3.id}/attendees`);
  const liveSeats = att.filter((t) => t.status !== 'void').map((t) => t.seat);
  const dup = liveSeats.filter((s, k) => liveSeats.indexOf(s) !== k);
  check('no seat sold twice (live tickets of the seated type)', liveSeats.length, dup.length, dup);
  const map = await listAll(null, `/api/events/${e3.id}/ticket-types/${t3.ticket_type.id}/seats`);
  const soldInMap = map.filter((s) => s.status === 'sold').map((s) => s.label).sort();
  const mismatch = soldInMap.length !== liveSeats.length || soldInMap.some((l, k) => l !== [...liveSeats].sort()[k]);
  check('seat map agrees with the live tickets', map.length, mismatch ? 1 : 0, mismatch ? [`map sold ${soldInMap.length}, live tickets ${liveSeats.length}`] : []);
} else {
  check('no seat sold twice', 0, 0, ['not run: the API on this commit has no reserved seats']);
}

// 3. Codes within their maximum, and live at most once per user.
{
  const rows = psql(`select p.code, p.max_redemptions, count(r.*) filter (where r.released_at is null),
      count(distinct r.user_id) filter (where r.released_at is null)
    from promo_codes p left join promo_redemptions r on r.promo_code_id = p.id where p.event_id in (${ids}) group by p.id`).split('\n').filter(Boolean).map((l) => l.split('|'));
  const over = rows.filter(([, max, liveN]) => max !== '' && Number(liveN) > Number(max));
  const twice = rows.filter(([, , liveN, users]) => Number(liveN) !== Number(users));
  check('each code within its maximum', rows.length, over.length, over.map((r) => r.join(' ')));
  check('each code live at most once per user', rows.length, twice.length, twice.map((r) => r.join(' ')));
  const api1 = await api('GET', `/api/orgs/${org}/events/${e1.id}/promo-codes`, { token: owner });
  const shown = api1.body?.items?.find((p) => p.code === 'TAKE20')?.redemptions;
  check('TAKE20 redemptions as read through the API within 25', 1, shown > 25 ? 1 : 0, [`redemptions ${shown}`]);
  void p1; void p2;
}

// 4. Every ticket in exactly one state, consistent with its timestamps and money.
{
  const rows = psql(`select t.id, t.status, t.checked_in_at is not null, t.voided_at is not null, t.refunded_cents
    from tickets t where t.event_id in (${ids})`).split('\n').filter(Boolean).map((l) => l.split('|'));
  const bad = rows.filter(([, st, ci, vo, rc]) => !['valid', 'void', 'checked_in'].includes(st)
    || (st === 'checked_in' && (ci !== 't' || vo === 't'))
    || (st === 'valid' && vo === 't')
    || (st === 'void' && (vo !== 't' || rc === '')));
  check('every ticket in exactly one state (valid, checked_in or void, with matching timestamps and a refunded amount when void)', rows.length, bad.length, bad.map((r) => r.join(' ')));
}

// 5. The ledger balanced against orders and refunds, to the cent (API, owner view).
{
  const { entries, summary } = await ledger(owner, org);
  const orders = (await listAll(owner, `/api/orgs/${org}/orders`)).filter((o) => events.some((e) => e.ev.id === o.event_id));
  const ordersAll = await listAll(owner, `/api/orgs/${org}/orders`);
  const paidish = new Set(['paid', 'partially_refunded', 'refunded']);
  const pay = new Map();
  const ref = new Map();
  for (const e of entries) (e.type === 'payment' ? pay : ref).set(e.order_id, (e.type === 'payment' ? pay : ref).get(e.order_id) ? [...(e.type === 'payment' ? pay : ref).get(e.order_id), e.amount_cents] : [e.amount_cents]);
  let broken = 0;
  const examples = [];
  for (const o of orders) {
    const p = pay.get(o.id) || [];
    const want = paidish.has(o.status) && o.total_cents > 0 ? [o.total_cents] : [];
    if (p.length !== want.length || (want.length && p[0] !== want[0])) { broken++; examples.push(`order ${o.id} ${o.status} total ${o.total_cents}: payments ${JSON.stringify(p)}`); }
    if (paidish.has(o.status)) {
      const d = await api('GET', `/api/orders/${o.id}`, { token: owner });
      const back = (d.body?.tickets || []).filter((t) => t.status === 'void').reduce((s, t) => s + (t.refunded_cents || 0), 0);
      const got = (ref.get(o.id) || []).reduce((s, x) => s + x, 0);
      if (back !== got) { broken++; examples.push(`order ${o.id}: refund entries ${got}, refunded_cents of void tickets ${back}`); }
    }
  }
  const gross = entries.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
  const refunded = entries.filter((e) => e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
  const sumBad = summary.gross_cents !== gross || summary.refunded_cents !== refunded || summary.net_cents !== gross - refunded;
  const totalPaid = ordersAll.filter((o) => paidish.has(o.status)).reduce((s, o) => s + o.total_cents, 0);
  check('ledger: each order of the run has exactly its payment entry and refund entries equal to its void tickets', orders.length * 2, broken, examples);
  check('ledger: summary equals its entries, and gross equals every order ever paid in the org', 2, (sumBad ? 1 : 0) + (summary.gross_cents !== totalPaid ? 1 : 0), [`summary ${JSON.stringify(summary)}; entries gross ${gross} refunded ${refunded}; orders paid total ${totalPaid}`]);
}

// 6. No order left pending past its expiry once the sweeper has run.
{
  const n = Number(psql(`select count(*) from orders where org_id = '${org}' and status = 'pending' and expires_at < now() - interval '5 seconds'`));
  const total = Number(psql(`select count(*) from orders where org_id = '${org}' and expires_at is not null`));
  check('no order pending past its expiry (5 s after the sweeper had time)', total, n, n ? [`${n} lapsed pending orders`] : []);
}

// 7. No 5xx.
const fivexx = responses.filter((r) => r.status >= 500 || r.status === 0);
check('no 5xx or unanswered request', responses.length, fivexx.length, fivexx.map((r) => `${r.method} ${r.path} -> ${r.status} ${r.text.slice(0, 160)}`));

const byKind = {};
for (const r of responses) {
  byKind[r.kind] = byKind[r.kind] || [];
  byKind[r.kind].push(r);
}
const kinds = Object.fromEntries(Object.entries(byKind).map(([k, rs]) => [k, { n: rs.length, p50: percentile(rs.map((x) => x.ms), 50), p95: percentile(rs.map((x) => x.ms), 95), answers: tally(rs) }]));
const broken = inv.filter((x) => x.broken);
for (const x of inv) console.log(`${x.broken ? 'BROKEN' : 'ok    '} ${x.name}: ${x.checked} checked, ${x.broken} broken${x.broken ? ` ${JSON.stringify(x.examples)}` : ''}`);
finish({
  id: ID,
  status: broken.length ? 'fail' : 'pass',
  rounds: 1,
  bad_rounds: broken.length ? 1 : 0,
  numbers: { clients: CLIENTS, seconds: Math.round(ran), seated, hold_seconds: holdSeconds, requests: responses.length, by_kind: kinds, invariants: inv.map((x) => ({ name: x.name, checked: x.checked, broken: x.broken })) },
  note: timeline.join('; ') + (seated ? '' : '; reserved seats not on this commit: E3 ran unseated'),
  repro: broken.flatMap((x) => [`${x.name}: ${x.broken} of ${x.checked} broken`, ...x.examples]),
});
void code;
