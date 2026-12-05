// Combined check (b): a ticket's code after a transfer. Addendum B part 4
// ("only the new holder and the org's owners and staff may see the new
// code") with Addendum A rules 4, 8 and 9. Buyers of different kinds (not a
// member, staff of a sibling team, staff of the event's team, another org's
// owner) each pass a ticket on twice (buyer, then holder 1, then holder 2).
// Then every route that returns tickets is read by the buyer, the former
// holder, staff of other teams, a lead of another team and another org's
// owner; none may receive the newest code. Also the transfer answers,
// replays of the order, webhook payloads (owner and leads) and the API log.
//
//   node security/combined-b-transferred-code.mjs     # BASE_URL defaults to http://localhost:8187
//
// Needs WEBHOOK_ALLOWED_HOSTS=host.docker.internal and access to
// `docker logs gatehouse-security-api-1` (API_CONTAINER to change it).

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ALL_TYPES, api, localTime, must, order, pay, receiver, register, reporter, sleep, st, transfer, uniq, walk } from './combined-lib.mjs';

const r = reporter('combined (b) ticket code after transfer');
const CONTAINER = process.env.API_CONTAINER ?? 'gatehouse-security-api-1';
const tag = uniq('b');
const owner = await register('Aurelio Bianchessi');
const org = must('org', await api('POST', '/api/orgs', { token: owner.token, body: { name: `Distillery Stage ${tag}`, slug: uniq('ds') } }), 201).org;
const A = `/api/orgs/${org.id}`;
const team = async (n) => must('team', await api('POST', `${A}/teams`, { token: owner.token, body: { name: `${n} ${tag}` } }), 201).team;
const music = await team('Music');
const sports = await team('Sports');
const staff = async (name, t, role) => {
  const u = await register(name);
  must('member', await api('POST', `${A}/members`, { token: owner.token, body: { email: u.email, role: 'staff' } }), 201);
  if (t) must('team member', await api('POST', `${A}/teams/${t.id}/members`, { token: owner.token, body: { user_id: u.id, role } }), 201);
  return u;
};
const staffMusic = await staff('Henrike Abasolo', music, 'member');
const leadMusic = await staff('Corentin Mbatha', music, 'lead');
const staffSports = await staff('Wilhelmina Arceneaux', sports, 'member');
const leadSports = await staff('Bogdan Halvorsen', sports, 'lead');
const staffNoTeam = await staff('Itzel Brennan', null);
const otherOwner = await register('Fenella Quist');
must('other org', await api('POST', '/api/orgs', { token: otherOwner.token, body: { name: `Bayview Club ${tag}`, slug: uniq('bv') } }), 201);
const stranger = await register('Osric Mendelssohn');

const rx = await receiver();
const hookFor = {};
for (const [who, u] of [['owner', owner], ['leadMusic', leadMusic], ['leadSports', leadSports]]) {
  hookFor[who] = must(`hook ${who}`, await api('POST', `${A}/webhooks`, { token: u.token, body: { url: rx.url(who), events: ALL_TYPES } }), 201).webhook.id;
}

const ev = must('event', await api('POST', `${A}/events`, { token: owner.token, body: { title: `Lantern Songs ${tag}`, description: 'Songs.', timezone: 'America/Toronto', starts_at_local: localTime(25), ends_at_local: localTime(25, 22), tax_rate_bps: 700, team_id: music.id } }), 201).event;
const tt = must('tt', await api('POST', `${A}/events/${ev.id}/ticket-types`, { token: owner.token, body: { name: 'Balcony', price_cents: 1900, fee_cents: 120, quantity: 200, max_per_order: 10 } }), 201).ticket_type;
must('publish', await api('POST', `${A}/events/${ev.id}/publish`, { token: owner.token }), 200);
const free = must('free tt', await api('POST', `${A}/events/${ev.id}/ticket-types`, { token: owner.token, body: { name: 'Guest list', price_cents: 0, quantity: 50 } }), 201).ticket_type;

const buyers = { buyer: await register('Ottilie Ramaswamy'), staffSports, staffMusic, otherOwner };
const allCodes = [];
const chains = [];
for (const [kind, b] of Object.entries(buyers)) {
  for (const [ttUsed, label] of [[tt, 'paid'], [free, 'free']]) {
    const key = randomUUID();
    const created = must('order', await order(b.token, ev.id, [{ ticket_type_id: ttUsed.id, quantity: 2 }], { key }), 201);
    const done = created.order.status === 'paid' ? created : must('pay', await pay(b.token, created.order.id), 200);
    const t = done.tickets[0];
    allCodes.push(...done.tickets.map((x) => x.code));
    const h1 = await register('Philippa Ngata');
    const h2 = await register('Evander Lindgren');
    const a1 = await transfer(b.token, t.id, h1.email);
    const a2 = await transfer(h1.token, t.id, h2.email);
    const newest = must('holder 2 read', await api('GET', `/api/tickets/${t.id}`, { token: h2.token }), 200).ticket.code;
    const middle = a1.status === 200 ? null : null;
    allCodes.push(newest);
    r.ok('b', a1.status === 200 && a2.status === 200 && !a1.text.includes(newest) && !a2.text.includes(newest) && !('code' in a1.body.ticket) && !('code' in a2.body.ticket),
      `${kind} ${label}: two transfers answered 200 without a code (${st(a1)}, ${st(a2)})`);
    chains.push({ kind, label, buyer: b, order: done.order, ticket: t, h1, h2, newest, key, ttUsed, middle });
  }
}

// Who must never see the newest code: the buyer (when not entitled as staff
// of the event), holder 1, staff and a lead of the sibling team, another
// org's owner, a stranger. Entitled: holder 2, the owner, staff of the
// event's team, staff in no team.
const watchers = { staffSports, leadSports, otherOwner, stranger };
let reads = 0;
for (const c of chains) {
  const blind = { ...watchers, holder1: c.h1 };
  if (c.kind !== 'staffMusic') blind.buyer = c.buyer;
  for (const [who, u] of Object.entries(blind)) {
    const paths = [
      `/api/orders/${c.order.id}`, `/api/tickets/${c.ticket.id}`, `${A}/orders?limit=100`,
      `${A}/events/${ev.id}/attendees?limit=100`, `${A}/events/${ev.id}/attendees.csv`,
      '/api/me/orders?limit=100', '/api/me/tickets?limit=100',
    ];
    let seen = 0;
    const statuses = [];
    for (const p of paths) {
      const res = await api('GET', p, { token: u.token });
      reads += 1;
      statuses.push(res.status);
      if (res.text.includes(c.newest)) seen += 1;
    }
    r.ok('b', seen === 0, `${c.kind} ${c.label}: ${who} never sees the newest code on 7 ticket routes (statuses ${statuses.join(',')})`);
  }
  // The buyer's replay of the order create: the stored answer, never the live code.
  const replay = await order(c.buyer.token, ev.id, [{ ticket_type_id: c.ttUsed.id, quantity: 2 }], { key: c.key });
  r.ok('b', !replay.text.includes(c.newest), `${c.kind} ${c.label}: replaying the order's key -> ${st(replay)}, no newest code`);
  // Entitled readers see it.
  const ownerRead = await api('GET', `/api/orders/${c.order.id}`, { token: owner.token });
  const musicRead = await api('GET', `/api/orders/${c.order.id}`, { token: staffMusic.token });
  const freeRead = await api('GET', `/api/orders/${c.order.id}`, { token: staffNoTeam.token });
  r.ok('b', [ownerRead, musicRead, freeRead].every((x) => x.status === 200 && x.text.includes(c.newest)), `${c.kind} ${c.label}: owner, staff of the event's team and staff in no team see the newest code (controls)`);
  const buyerRead = await api('GET', `/api/orders/${c.order.id}`, { token: c.buyer.token });
  const tk = buyerRead.body?.tickets?.find((x) => x.id === c.ticket.id);
  if (c.kind === 'otherOwner' || c.kind === 'buyer' || c.kind === 'staffSports') r.ok('b', buyerRead.status === 200 && tk && !('code' in tk) && tk.holder_email === c.h2.email, `${c.kind} ${c.label}: the buyer's order shows the ticket and its holder_email, without code`);
}

// The former holder cannot act on the ticket either.
for (const c of chains.slice(0, 2)) {
  const again = await transfer(c.h1.token, c.ticket.id, c.h1.email.replace('@', '+x@'));
  r.ok('b', again.status === 404, `${c.kind} ${c.label}: holder 1 transfers again -> ${st(again)} (want 404)`);
}

// Webhook payloads: no code at all, and only the event's own scope.
await sleep(4000);
const payloadCodes = rx.hits.filter((h) => allCodes.some((code) => h.raw.includes(code))).length;
const transfers = rx.hits.filter((h) => h.raw.includes('"ticket.transferred"'));
const per = (who) => transfers.filter((h) => h.path === `/${who}`).length;
r.ok('b', payloadCodes === 0, `${rx.hits.length} webhook deliveries, ${payloadCodes} holding any ticket code (old or new)`);
r.ok('b', per('owner') === chains.length * 2 && per('leadMusic') === chains.length * 2 && per('leadSports') === 0,
  `ticket.transferred deliveries: owner ${per('owner')}, lead of the event's team ${per('leadMusic')}, lead of the sibling team ${per('leadSports')} (want ${chains.length * 2}, ${chains.length * 2}, 0)`);
await rx.close();

// The API log: no ticket code, old or new.
try {
  const log = execFileSync('docker', ['logs', CONTAINER], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  const logErr = execFileSync('sh', ['-c', `docker logs ${CONTAINER} 2>&1 >/dev/null`], { encoding: 'utf8', maxBuffer: 1 << 30 });
  const inLog = allCodes.filter((code) => log.includes(code) || logErr.includes(code)).length;
  r.ok('b', inLog === 0, `API log (${log.split('\n').length} lines): ${inLog} of ${allCodes.length} ticket codes found`);
} catch (err) {
  r.notrun('b', `API log not readable: ${String(err).slice(0, 80)}`);
}
console.log(`\n${reads} reads by callers who must not see the code`);
r.done();
