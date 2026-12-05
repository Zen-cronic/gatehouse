// Combined checks (a), (c), (d) and (e) on reserved seats (Addendum B part
// 3), run when seats are built:
//   (a) team rules: seated ticket type create and edit, the attendee list,
//       CSV and check-in of a seated event, by each caller of buildWorld:
//       404 for an event they cannot see, and no seat label or holder of
//       an invisible event in any answer; the public seat map shows labels
//       and states only
//   (c) a seat label that exists only in another org's seated type, and a
//       seated type id of another org in A's seat map path, answer exactly
//       like ones that do not exist
//   (d) seats and quantity cannot be changed on a seated type; seat state
//       and seat fields sent by a client are refused; the map is unchanged
//   (e) one seat against 20 buyers, 10 rounds: one 201, the rest
//       seat_unavailable, the seat held once
//
//   node security/combined-s-seats.mjs     # BASE_URL defaults to http://localhost:8187

import { randomUUID } from 'node:crypto';
import { UNKNOWN_ID, api, buildWorld, must, pay, reporter, seatsBuilt, st, together, walk } from './combined-lib.mjs';

const r = reporter('combined seats (a, c, d, e)');
const w = await buildWorld();
const { users: U, events: E, orgA, orgB } = w;
const A = `/api/orgs/${orgA.id}`;
const probe = await seatsBuilt(U.owner.token, orgA.id, E.none.event.id);
if (!probe.built) {
  r.notrun('s', `reserved seats not built on this stack (probe ${st(probe.res)})`);
  r.done();
  process.exit(0);
}
const seatOrder = (token, ev, tt, seats, extra = {}) => api('POST', `/api/events/${ev}/orders`, { token, headers: { 'idempotency-key': randomUUID() }, body: { items: [{ ticket_type_id: tt, seats, ...extra }] } });
// A seated type on each event, two seats sold to the buyer on each.
for (const [k, ev] of Object.entries(E)) {
  const org = k === 'b' ? orgB : orgA;
  const tok = k === 'b' ? U.ownerB.token : U.owner.token;
  const label = k === 'b' ? 'ZB9' : `${k.slice(0, 1).toUpperCase()}1`;
  ev.seated = must('seated', await api('POST', `/api/orgs/${org.id}/events/${ev.event.id}/ticket-types`, { token: tok, body: { name: 'Stalls seated', price_cents: 1800, fee_cents: 100, seats: [label, `${label}X`, `${label}Y`] } }), 201).ticket_type;
  ev.seatLabel = label;
  const o = must('seat order', await seatOrder(U.buyer.token, ev.event.id, ev.seated.id, [label]), 201).order;
  ev.seatTickets = must('seat pay', await pay(U.buyer.token, o.id), 200).tickets;
}

// (a)
const SEES = { owner: ['music', 'sports', 'none'], leadMusic: ['music', 'none'], memberMusic: ['music', 'none'], staffSports: ['sports', 'none'], leadSports: ['sports', 'none'], staffNoTeam: ['music', 'sports', 'none'], formerLead: ['sports', 'none'], ownerB: [] };
const keys = ['music', 'sports', 'none'];
for (const [who, sees] of Object.entries(SEES)) {
  const tok = U[who].token;
  const foreign = [...keys.filter((k) => !sees.includes(k)).flatMap((k) => [E[k].seated.id, ...E[k].seatTickets.map((t) => t.id), ...E[k].seatTickets.map((t) => t.code)]), ...(who === 'ownerB' ? [] : [E.b.seated.id, ...E.b.seatTickets.map((t) => t.code)])];
  for (const k of keys) {
    const base = `${A}/events/${E[k].event.id}`;
    const v = sees.includes(k);
    const calls = [
      ['seated create (duplicate label)', await api('POST', `${base}/ticket-types`, { token: tok, body: { name: 'Box', price_cents: 500, seats: ['Q1', 'Q1'] } }), v ? 400 : 404],
      ['seated edit of seats', await api('PATCH', `${base}/ticket-types/${E[k].seated.id}`, { token: tok, body: { seats: ['NEW1'] } }), v ? 400 : 404],
      ['attendees', await api('GET', `${base}/attendees?limit=100`, { token: tok }), v ? 200 : 404],
      ['attendees.csv', await api('GET', `${base}/attendees.csv`, { token: tok }), v ? 200 : 404],
      ['check-in (empty body)', await api('POST', `${base}/check-in`, { token: tok, body: {} }), v ? 400 : 404],
      ['event detail', await api('GET', base, { token: tok }), v ? 200 : 404],
    ];
    for (const [label, res, want] of calls) {
      const leaks = foreign.filter((m) => res.text.includes(m)).length;
      r.ok('a', res.status === want && leaks === 0, `${who} ${k} ${label} -> ${st(res)} (want ${want}), ${leaks} foreign markers`);
    }
    if (v && who !== 'ownerB') {
      const csv = await api('GET', `${base}/attendees.csv`, { token: tok });
      r.ok('a', csv.text.split('\n')[0].includes('seat') && csv.text.includes(E[k].seatLabel), `${who} ${k} CSV has the seat column and the seat`);
    }
  }
}
for (const k of [...keys, 'b']) {
  const map = await walk(null, `/api/events/${E[k].event.id}/ticket-types/${E[k].seated.id}/seats`);
  const holder = [U.buyer.email, ...E[k].seatTickets.map((t) => t.code), ...E[k].seatTickets.map((t) => t.id)].filter((m) => map.pages.some((p) => p.text.includes(m))).length;
  const keysOk = map.items.every((x) => Object.keys(x).sort().join() === 'label,status');
  r.ok('a', map.status === 200 && holder === 0 && keysOk && map.items.find((x) => x.label === E[k].seatLabel)?.status === 'sold', `${k} public seat map: ${map.items.length} seats, only label and status, ${holder} holder markers`);
}

// (c)
const same = (a, b) => a.status === b.status && a.body?.error?.code === b.body?.error?.code && a.body?.error?.message === b.body?.error?.message;
const pairs = [
  ['B-only seat label in an A order', () => seatOrder(U.recipient.token, E.music.event.id, E.music.seated.id, [E.b.seatLabel]), () => seatOrder(U.recipient.token, E.music.event.id, E.music.seated.id, ['NOPE9'])],
  ['B seated type in an A seat order', () => seatOrder(U.recipient.token, E.music.event.id, E.b.seated.id, ['M1X']), () => seatOrder(U.recipient.token, E.music.event.id, UNKNOWN_ID, ['M1X'])],
  ['B seated type in A event seat map path', () => api('GET', `/api/events/${E.music.event.id}/ticket-types/${E.b.seated.id}/seats`), () => api('GET', `/api/events/${E.music.event.id}/ticket-types/${UNKNOWN_ID}/seats`)],
  ['B seated type edit in A path', () => api('PATCH', `${A}/events/${E.music.event.id}/ticket-types/${E.b.seated.id}`, { token: U.owner.token, body: { name: 'x' } }), () => api('PATCH', `${A}/events/${E.music.event.id}/ticket-types/${UNKNOWN_ID}`, { token: U.owner.token, body: { name: 'x' } })],
];
for (const [label, f, u] of pairs) {
  const [x, y] = [await f(), await u()];
  r.ok('c', same(x, y) && x.status < 500, `${label}: foreign ${st(x)} vs unknown ${st(y)}`);
}

// (d)
const mus = E.music;
const mapBefore = JSON.stringify((await walk(null, `/api/events/${mus.event.id}/ticket-types/${mus.seated.id}/seats`)).items);
const ttPath = `${A}/events/${mus.event.id}/ticket-types/${mus.seated.id}`;
for (const [label, body] of [['seats', { seats: ['M9'] }], ['quantity', { quantity: 50 }], ['seated false', { seated: false }], ['remaining', { remaining: 3 }], ['seat status', { seat_status: { M1X: 'sold' } }]]) {
  const res = await api('PATCH', ttPath, { token: U.owner.token, body });
  r.ok('d', res.status === 400, `seated type edit with ${label} -> ${st(res)} (want 400)`);
}
for (const [label, extra] of [['quantity with seats', { quantity: 1 }], ['status', { status: 'held' }], ['price_paid_cents', { price_paid_cents: 0 }]]) {
  const res = await seatOrder(U.recipient.token, mus.event.id, mus.seated.id, ['M1X'], extra);
  r.ok('d', res.status === 400, `seat order line with ${label} -> ${st(res)} (want 400)`);
}
const unseatedWithSeats = await api('POST', `/api/events/${mus.event.id}/orders`, { token: U.recipient.token, headers: { 'idempotency-key': randomUUID() }, body: { items: [{ ticket_type_id: mus.tt.id, seats: ['M1X'] }] } });
r.ok('d', unseatedWithSeats.status === 400, `seats on an unseated type -> ${st(unseatedWithSeats)} (want 400)`);
const transferSeat = await api('POST', `/api/tickets/${mus.seatTickets[0].id}/transfer`, { token: U.buyer.token, body: { to_email: U.recipient.email, seat: 'M1X' } });
r.ok('d', transferSeat.status === 400, `transfer body with seat -> ${st(transferSeat)} (want 400)`);
const mapAfter = JSON.stringify((await walk(null, `/api/events/${mus.event.id}/ticket-types/${mus.seated.id}/seats`)).items);
r.ok('d', mapBefore === mapAfter, 'seat map unchanged after the refused writes');

// (e)
const buyers = Object.values(U).filter((u) => u.token).slice(0, 10);
let good = 0;
const bad = [];
for (let i = 0; i < 10; i += 1) {
  const s = must('race type', await api('POST', `${A}/events/${E.none.event.id}/ticket-types`, { token: U.owner.token, body: { name: `Row ${i}`, price_cents: 900, seats: ['R1', 'R2'] } }), 201).ticket_type;
  const res = await together(20, (k) => seatOrder(buyers[k % buyers.length].token, E.none.event.id, s.id, [k % 2 ? 'r1' : 'R1']));
  const map = (await walk(null, `/api/events/${E.none.event.id}/ticket-types/${s.id}/seats`)).items;
  const ok = res.filter((x) => x.status === 201).length === 1 && res.filter((x) => x.body?.error?.code === 'seat_unavailable').length === 19 && map.find((x) => x.label === 'R1')?.status === 'held' && map.find((x) => x.label === 'R2')?.status === 'available';
  if (ok) good += 1; else bad.push(JSON.stringify(res.reduce((m, x) => ({ ...m, [st(x)]: (m[st(x)] ?? 0) + 1 }), {})));
}
r.ok('e', good === 10, `one seat, 20 buyers (mixed letter case): ${good} of 10 rounds right${bad.length ? `; ${bad[0]}` : ''}`);
r.done();
