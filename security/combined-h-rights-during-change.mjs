// Combined check (h): rights that change while the caller keeps sending
// requests. Addendum A rules 4, 7 and 8 and "rights change from the moment
// the membership changes" (TEST-PLAN S16), asked of every route that returns
// data of an event, an order, the ledger, a webhook, a promo code or a ticket,
// and, when reserved seats are built, the public seat map (never holder data).
//
// For each kind of change, a caller C sends reads in a burst at the same
// moment as the change. An answer leaks when it carries data that C could
// not see before the change and cannot see after it.
//
//   removeOrg       C (lead of Music) is removed from the org
//   removeLastTeam  C (lead of Music, in no other team) is removed from Music
//   ownerToStaff    C (an owner who is also lead of Music) becomes staff
//   teamMoved       Music is moved under Sports and back (C leads Music)
//   teamDeleted     C (lead of Music and member of an empty team Spare) loses Spare when it is deleted
//
// Data C must not see (the "forbidden" markers), per change:
//   removeOrg, teamMoved, teamDeleted: anything of the Sports event (event,
//     order, ticket and promo ids, the promo code, ticket codes) and the
//     owner's webhook id
//   removeLastTeam: after the change C is staff in no team and sees every
//     event, so only the owner's webhook id (C's webhook list) and Sports
//     ledger entries (C's ledger) are never visible
//   ownerToStaff: C sees everything before the change, so nothing can leak;
//     the run checks for 5xx only
//
// Each round: the change and 19 reads at once (10 routes, then 9 again after
// 0 to 10 ms), at most 20 requests in flight. The change is then undone with
// no reads running (undoing removeOrg passes through "staff in no team",
// which may see everything). Before the run, each route is read once as the
// org owner to show that the markers are found when present.
//
//   node security/combined-h-rights-during-change.mjs [rounds]   # default 150
//   CHANGES=removeOrg,teamDeleted node security/combined-h-rights-during-change.mjs
//
// Exit code 1 on any leak or 5xx. Node 24, no dependencies.

import { randomBytes } from 'node:crypto';
import { api, buy, localTime, must, register, reporter, sleep, st, transfer, uniq } from './combined-lib.mjs';

const ROUNDS = Number(process.argv[2] ?? 150);
const ONLY = process.env.CHANGES ? process.env.CHANGES.split(',') : null;
const r = reporter('combined (h) rights during a change');

const tag = uniq('h');
const owner = await register('Genevieve Abara');
const buyer = await register('Mathias Oduya');
const org = must('org', await api('POST', '/api/orgs', { token: owner.token, body: { name: `Queen West Rooms ${tag}`, slug: uniq('qw') } }), 201).org;
const A = `/api/orgs/${org.id}`;
const mkTeam = async (name, parent) => must('team', await api('POST', `${A}/teams`, { token: owner.token, body: { name: `${name} ${uniq('t')}`, ...(parent ? { parent_team_id: parent } : {}) } }), 201).team;
const music = await mkTeam('Music');
const sports = await mkTeam('Sports');

async function mkEvent(title, teamId) {
  const e = must('event', await api('POST', `${A}/events`, {
    token: owner.token,
    body: { title, description: 'Programme.', timezone: 'America/Toronto', starts_at_local: localTime(30), ends_at_local: localTime(30, 22), tax_rate_bps: 1300, team_id: teamId },
  }), 201).event;
  const tt = must('tt', await api('POST', `${A}/events/${e.id}/ticket-types`, { token: owner.token, body: { name: 'Floor', price_cents: 2100, fee_cents: 150, quantity: 100 } }), 201).ticket_type;
  must('publish', await api('POST', `${A}/events/${e.id}/publish`, { token: owner.token }), 200);
  const code = `H${randomBytes(4).toString('hex').toUpperCase()}`;
  const promo = must('promo', await api('POST', `${A}/events/${e.id}/promo-codes`, { token: owner.token, body: { code, discount_type: 'amount', discount_value: 100 } }), 201).promo_code;
  const { order, tickets } = await buy(buyer.token, e.id, tt.id, 3, code);
  return { e, tt, code, promo, order, tickets };
}
const musicEv = await mkEvent(`Quartet Evening ${tag}`, music.id);
const sportsEv = await mkEvent(`Relay Final ${tag}`, sports.id);
// One Sports ticket passed on, so a new code exists too.
const recipient = await register('Annika Szabo');
must('transfer', await transfer(buyer.token, sportsEv.tickets[0].id, recipient.email), 200);
const newCode = must('read', await api('GET', `/api/tickets/${sportsEv.tickets[0].id}`, { token: recipient.token }), 200).ticket.code;

// Reserved seats, when built: a seated type on the Sports event with two seats sold.
const seatProbe = await api('POST', `${A}/events/${sportsEv.e.id}/ticket-types`, { token: owner.token, body: { name: 'Boxes', price_cents: 1500, seats: ['S1', 'S2', 'S3'] } });
const seated = seatProbe.status === 201 && seatProbe.body?.ticket_type?.seated === true ? seatProbe.body.ticket_type : null;
let seatTickets = [];
if (seated) {
  const o = must('seat order', await api('POST', `/api/events/${sportsEv.e.id}/orders`, { token: buyer.token, headers: { 'idempotency-key': `h-${randomBytes(6).toString('hex')}` }, body: { items: [{ ticket_type_id: seated.id, seats: ['S1', 'S2'] }] } }), 201);
  seatTickets = must('seat pay', await api('POST', `/api/orders/${o.order.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } }), 200).tickets;
}

const ownerHook = must('owner hook', await api('POST', `${A}/webhooks`, { token: owner.token, body: { url: 'https://hooks.invalid/owner', events: ['order.paid'] } }), 201).webhook;

const SPORTS = [sportsEv.e.id, sportsEv.order.id, sportsEv.promo.id, sportsEv.code, newCode, ...sportsEv.tickets.map((t) => t.id), ...sportsEv.tickets.map((t) => t.code)];
const ALL = [...SPORTS, ownerHook.id];

const routes = {
  eventDetail: `${A}/events/${sportsEv.e.id}`,
  eventList: `${A}/events?limit=100`,
  orderList: `${A}/orders?limit=100`,
  orderDetail: `/api/orders/${sportsEv.order.id}`,
  attendees: `${A}/events/${sportsEv.e.id}/attendees?limit=100`,
  csv: `${A}/events/${sportsEv.e.id}/attendees.csv`,
  promoList: `${A}/events/${sportsEv.e.id}/promo-codes?limit=100`,
  ledger: `${A}/ledger?limit=100`,
  webhooks: `${A}/webhooks?limit=100`,
  ticket: `/api/tickets/${sportsEv.tickets[1].id}`,
  ...(seated ? { seatMap: `/api/events/${sportsEv.e.id}/ticket-types/${seated.id}/seats?limit=100` } : {}),
};
// The seat map is public: labels and states only. Holder data of its tickets never belongs in it.
const SEAT_HOLDER = [buyer.email, ...seatTickets.map((t) => t.code), ...seatTickets.map((t) => t.id), ...seatTickets.map((t) => t.order_id)];
const names = Object.keys(routes);
const found = (text, markers) => markers.filter((m) => text.includes(m));

// Control: the detector finds the markers where the owner may see them.
for (const name of names) {
  const res = await api('GET', routes[name], { token: owner.token });
  const hits = found(res.text, ALL);
  if (name === 'seatMap') { r.ok('h', res.status === 200 && found(res.text, SEAT_HOLDER).length === 0 && res.text.includes('S1'), `control: seatMap as owner -> ${st(res)}, labels shown, no holder data`); continue; }
  if (name === 'ticket') r.ok('h', res.status === 404 && hits.length === 0, `control: ${name} as owner -> ${st(res)} (holder-only route, 404 for the owner)`);
  else r.ok('h', res.status === 200 && hits.length > 0, `control: ${name} as owner -> ${st(res)}, ${hits.length} markers found (detector works)`);
}

async function addToOrg(u, role = 'staff') {
  must('add to org', await api('POST', `${A}/members`, { token: owner.token, body: { email: u.email, role } }), 201);
}
const addToTeam = async (team, u, role) => must('add to team', await api('POST', `${A}/teams/${team.id}/members`, { token: owner.token, body: { user_id: u.id, role } }), 201);

async function newCaller(name, role = 'staff') {
  const u = await register(name);
  await addToOrg(u, role);
  await addToTeam(music, u, 'lead');
  // The caller's own webhook, which they may always list.
  must('own hook', await api('POST', `${A}/webhooks`, { token: u.token, body: { url: `https://hooks.invalid/${uniq('c')}`, events: ['order.paid'] } }), 201);
  return u;
}

/** One kind of change. setup() returns the state; apply/undo change it; forbidden(route) names markers never visible. */
const changes = {
  removeOrg: {
    async setup() { return { c: await newCaller('Cordelia Mwangi') }; },
    apply: (s) => api('DELETE', `${A}/members/${s.c.id}`, { token: owner.token }),
    async undo(s) { await addToOrg(s.c); await addToTeam(music, s.c, 'lead'); },
    forbidden: () => ALL,
    readDuringUndo: false,
  },
  removeLastTeam: {
    async setup() { return { c: await newCaller('Ignatius Rautio') }; },
    apply: (s) => api('DELETE', `${A}/teams/${music.id}/members/${s.c.id}`, { token: owner.token }),
    async undo(s) { await addToTeam(music, s.c, 'lead'); },
    forbidden: (route) => (route === 'webhooks' ? [ownerHook.id] : route === 'ledger' ? [sportsEv.order.id] : []),
    readDuringUndo: false,
  },
  ownerToStaff: {
    async setup() { return { c: await newCaller('Beatrix Holmgren', 'owner') }; },
    apply: (s) => api('PATCH', `${A}/members/${s.c.id}`, { token: owner.token, body: { role: 'staff' } }),
    async undo(s) { must('back to owner', await api('PATCH', `${A}/members/${s.c.id}`, { token: owner.token, body: { role: 'owner' } }), 200); },
    forbidden: () => [],
    readDuringUndo: false,
  },
  teamMoved: {
    async setup() { return { c: await newCaller('Leander Okafor'), under: false }; },
    async apply(s) {
      s.under = !s.under;
      return api('PATCH', `${A}/teams/${music.id}`, { token: owner.token, body: { parent_team_id: s.under ? sports.id : null } });
    },
    async undo() {},
    forbidden: () => ALL,
    readDuringUndo: true,
  },
  teamDeleted: {
    async setup() {
      const c = await newCaller('Seraphina Castellanos');
      const spare = await mkTeam('Spare');
      await addToTeam(spare, c, 'member');
      return { c, spare };
    },
    apply: (s) => api('DELETE', `${A}/teams/${s.spare.id}`, { token: owner.token }),
    async undo(s) { s.spare = await mkTeam('Spare'); await addToTeam(s.spare, s.c, 'member'); },
    forbidden: () => ALL,
    readDuringUndo: false,
  },
};

const summary = [];
for (const [kind, ch] of Object.entries(changes)) {
  if (ONLY && !ONLY.includes(kind)) continue;
  const s = await ch.setup();
  const stats = Object.fromEntries(names.map((n) => [n, { reads: 0, leaks: 0, server: 0, statuses: {} }]));
  const examples = [];
  let changeStatuses = {};
  for (let round = 0; round < ROUNDS; round += 1) {
    const read = async (name) => {
      const res = await api('GET', routes[name], { token: s.c.token });
      const st0 = stats[name];
      st0.reads += 1;
      st0.statuses[res.status] = (st0.statuses[res.status] ?? 0) + 1;
      if (res.status >= 500 || res.status === 0) st0.server += 1;
      const hits = res.status === 200 ? found(res.text, name === 'seatMap' ? SEAT_HOLDER : ch.forbidden(name)) : [];
      if (hits.length) {
        st0.leaks += 1;
        if (examples.length < 5) examples.push(`round ${round} ${name} -> ${res.status} carried ${hits.length} forbidden markers`);
      }
    };
    const delay = Math.floor(Math.random() * 11);
    const [changeRes] = await Promise.all([
      ch.apply(s),
      ...names.map(read),
      sleep(delay).then(() => Promise.all(names.filter((n) => n !== 'ticket' && n !== 'seatMap' && !(seated && n === 'webhooks')).map(read))),
    ]);
    changeStatuses[changeRes.status] = (changeStatuses[changeRes.status] ?? 0) + 1;
    await ch.undo(s);
  }
  const totalLeaks = names.reduce((n, k) => n + stats[k].leaks, 0);
  const totalServer = names.reduce((n, k) => n + stats[k].server, 0);
  r.info('h', `${kind}: change answered ${JSON.stringify(changeStatuses)} over ${ROUNDS} rounds`);
  for (const name of names) {
    const x = stats[name];
    r.ok('h', x.leaks === 0 && x.server === 0, `${kind} ${name}: ${x.leaks} leaks, ${x.server} 5xx in ${x.reads} reads during the change (statuses ${JSON.stringify(x.statuses)})`);
  }
  for (const e of examples) r.info('h', `${kind} example: ${e}`);
  summary.push(`${kind}: ${totalLeaks} leaking answers, ${totalServer} 5xx`);
}
if (!seated) r.notrun('h', `seat map: reserved seats not built on this stack (probe ${st(seatProbe)})`);
console.log(`\n${summary.join('\n')}`);
r.done();
