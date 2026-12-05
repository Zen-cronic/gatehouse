// Combined check (e): counting rules under 20 simultaneous requests, 10
// rounds each, every end state read back through the API:
//   e1 a code's max_redemptions (5) against 20 different buyers
//   e2 once per user: one buyer, 20 orders with the same code and different keys
//   e3 a ticket transferred exactly once by 20 transfers to 20 addresses
//   e4 a ticket checked in exactly once by 20 check-ins
//   e5 a ticket refunded exactly once by 20 refunds with different keys
//   e6 stock never below zero: 5 left, 20 buyers of 1 (with a promo code)
//   e7 one ticket: a transfer, a check-in with its code and a refund at once
//      (plus 17 reads): exactly one consistent outcome, one refund entry at most
//   e8 seats: one seat, 20 buyers (only when reserved seats are built)
// One bad round fails the check.
//
//   node security/combined-e-counting-races.mjs [rounds]     # default 10; BASE_URL defaults to http://localhost:8187

import { randomBytes, randomUUID } from 'node:crypto';
import { api, buy, checkIn, localTime, must, order, refund, register, reporter, seatsBuilt, st, tally, together, transfer, uniq, walk } from './combined-lib.mjs';

const ROUNDS = Number(process.argv[2] ?? 10);
const N = 20;
const r = reporter('combined (e) counting rules under 20 clients');
const owner = await register('Margarethe Oduya');
const org = must('org', await api('POST', '/api/orgs', { token: owner.token, body: { name: `Junction Hall ${uniq('e')}`, slug: uniq('jh') } }), 201).org;
const A = `/api/orgs/${org.id}`;
const team = must('team', await api('POST', `${A}/teams`, { token: owner.token, body: { name: 'Front of house' } }), 201).team;
const buyers = await Promise.all(Array.from({ length: N }, (_, i) => register(`Rowena Castell${i}`)));

async function mkEvent(quantity = 500) {
  const e = must('event', await api('POST', `${A}/events`, { token: owner.token, body: { title: `Race ${uniq('ev')}`, description: 'x', timezone: 'America/Toronto', starts_at_local: localTime(20), ends_at_local: localTime(20, 23), tax_rate_bps: 1300, team_id: team.id } }), 201).event;
  const tt = must('tt', await api('POST', `${A}/events/${e.id}/ticket-types`, { token: owner.token, body: { name: 'Pit', price_cents: 2500, fee_cents: 200, quantity, max_per_order: 10 } }), 201).ticket_type;
  must('publish', await api('POST', `${A}/events/${e.id}/publish`, { token: owner.token }), 200);
  return { e, tt };
}
const promo = async (ev, body) => must('promo', await api('POST', `${A}/events/${ev.e.id}/promo-codes`, { token: owner.token, body: { code: `E${randomBytes(4).toString('hex').toUpperCase()}`, discount_type: 'percent', discount_value: 20, ...body } }), 201).promo_code;
const promoRead = async (ev, id) => (await walk(owner.token, `${A}/events/${ev.e.id}/promo-codes`)).items.find((p) => p.id === id);
const ledgerRefunds = async (orderId) => (await walk(owner.token, `${A}/ledger`)).items.filter((x) => x.order_id === orderId && x.type === 'refund').length;
const fiveXX = (list) => list.filter((x) => x.status >= 500 || x.status === 0).length;
const line = (ev, q = 1) => [{ ticket_type_id: ev.tt.id, quantity: q }];
const results = {};
const round = (id, ok, detail) => { (results[id] ??= []).push({ ok, detail }); };

const ev = await mkEvent(5000);
for (let i = 0; i < ROUNDS; i += 1) {
  // e1
  const p1 = await promo(ev, { max_redemptions: 5 });
  const a1 = await together(N, (k) => order(buyers[k].token, ev.e.id, line(ev), { promo: p1.code }));
  const won1 = a1.filter((x) => x.status === 201).length;
  const read1 = await promoRead(ev, p1.id);
  round('e1', won1 === 5 && a1.filter((x) => x.body?.error?.code === 'promo_code_exhausted').length === 15 && read1.redemptions === 5 && fiveXX(a1) === 0, `${JSON.stringify(tally(a1))}, redemptions ${read1.redemptions}`);
  // e2
  const p2 = await promo(ev, {});
  const solo = buyers[i % N];
  const a2 = await together(N, () => order(solo.token, ev.e.id, line(ev), { promo: p2.code, key: randomUUID() }));
  const read2 = await promoRead(ev, p2.id);
  round('e2', a2.filter((x) => x.status === 201).length === 1 && a2.filter((x) => x.body?.error?.code === 'promo_code_already_used').length === N - 1 && read2.redemptions === 1, `${JSON.stringify(tally(a2))}, redemptions ${read2.redemptions}`);
  // e3
  const holder = buyers[(i + 1) % N];
  const { tickets: t3 } = await buy(holder.token, ev.e.id, ev.tt.id, 1);
  const to = Array.from({ length: N }, () => `${uniq('to')}@example.org`);
  const a3 = await together(N, (k) => transfer(holder.token, t3[0].id, to[k]));
  const row3 = (await walk(owner.token, `${A}/events/${ev.e.id}/attendees?q=${encodeURIComponent(t3[0].id.slice(0, 0))}`)).items.find((x) => x.id === t3[0].id);
  const winner = a3.findIndex((x) => x.status === 200);
  round('e3', a3.filter((x) => x.status === 200).length === 1 && a3.filter((x) => x.status === 404).length === N - 1 && row3?.transfer_count === 1 && row3?.holder_email === to[winner], `${JSON.stringify(tally(a3))}, transfer_count ${row3?.transfer_count}`);
  // e4
  const { tickets: t4 } = await buy(holder.token, ev.e.id, ev.tt.id, 1);
  const a4 = await together(N, () => checkIn(owner.token, org.id, ev.e.id, t4[0].code));
  round('e4', a4.filter((x) => x.status === 200).length === 1 && a4.filter((x) => x.body?.error?.code === 'already_checked_in').length === N - 1, JSON.stringify(tally(a4)));
  // e5
  const { order: o5, tickets: t5 } = await buy(holder.token, ev.e.id, ev.tt.id, 2);
  const a5 = await together(N, () => refund(owner.token, org.id, o5.id, [t5[0].id]));
  const entries5 = await ledgerRefunds(o5.id);
  round('e5', a5.filter((x) => x.status === 201).length === 1 && a5.filter((x) => x.body?.error?.code === 'already_refunded').length === N - 1 && entries5 === 1, `${JSON.stringify(tally(a5))}, refund entries ${entries5}`);
  // e6
  const small = await mkEvent(5);
  const p6 = await promo(small, {});
  const a6 = await together(N, (k) => order(buyers[k].token, small.e.id, line(small), { promo: p6.code }));
  const tt6 = (await api('GET', `/api/events/${small.e.id}`)).body.ticket_types[0];
  const read6 = await promoRead(small, p6.id);
  round('e6', a6.filter((x) => x.status === 201).length === 5 && a6.filter((x) => x.body?.error?.code === 'sold_out').length === 15 && tt6.remaining === 0 && read6.redemptions === 5, `${JSON.stringify(tally(a6))}, remaining ${tt6.remaining}, redemptions ${read6.redemptions}`);
  // e7
  const { order: o7, tickets: t7 } = await buy(holder.token, ev.e.id, ev.tt.id, 2);
  const target = `${uniq('mix')}@example.org`;
  const a7 = await Promise.all([
    transfer(holder.token, t7[0].id, target),
    checkIn(owner.token, org.id, ev.e.id, t7[0].code),
    refund(owner.token, org.id, o7.id, [t7[0].id]),
    ...Array.from({ length: 17 }, () => api('GET', `/api/orders/${o7.id}`, { token: holder.token })),
  ]);
  const [tr, ci, rf] = a7;
  const after = (await walk(owner.token, `${A}/events/${ev.e.id}/attendees`)).items.find((x) => x.id === t7[0].id);
  const entries7 = await ledgerRefunds(o7.id);
  let consistent;
  if (ci.status === 200) consistent = after.status === 'checked_in' && rf.body?.error?.code === 'ticket_checked_in' && entries7 === 0 && (tr.body?.error?.code === 'ticket_checked_in');
  else if (rf.status === 201 && tr.status !== 200) consistent = after.status === 'void' && tr.body?.error?.code === 'ticket_void' && ci.body?.error?.code === 'ticket_void' && entries7 === 1; // the code is still the ticket's: a void ticket is 409 ticket_void at check-in
  else if (tr.status === 200) consistent = ci.status === 404 && after.holder_email === target && after.transfer_count === 1 && ((rf.status === 201 && after.status === 'void' && entries7 === 1) || (rf.status !== 201 && after.status === 'valid' && entries7 === 0));
  else consistent = false;
  round('e7', consistent && fiveXX(a7) === 0, `transfer ${st(tr)}, check-in ${st(ci)}, refund ${st(rf)}, ticket ${after?.status}, refund entries ${entries7}`);
}
for (const [id, label] of [['e1', 'max_redemptions 5 against 20 buyers'], ['e2', 'once per user: 20 orders, one user, same code'], ['e3', 'one ticket, 20 transfers'], ['e4', 'one ticket, 20 check-ins'], ['e5', 'one ticket, 20 refunds'], ['e6', '5 left, 20 buyers with a code'], ['e7', 'transfer, check-in and refund of one ticket at once']]) {
  const list = results[id] ?? [];
  const badRounds = list.filter((x) => !x.ok);
  r.ok(id, list.length === ROUNDS && badRounds.length === 0, `${label}: ${list.length - badRounds.length} of ${ROUNDS} rounds right (last: ${list.at(-1)?.detail})`);
  for (const b of badRounds.slice(0, 3)) r.info(id, `bad round: ${b.detail}`);
}
const seats = await seatsBuilt(owner.token, org.id, ev.e.id);
if (!seats.built) r.notrun('e8', `one seat, 20 buyers: reserved seats not built (probe ${st(seats.res)})`);
else {
  let good = 0;
  for (let i = 0; i < ROUNDS; i += 1) {
    const s = must('seated', await api('POST', `${A}/events/${ev.e.id}/ticket-types`, { token: owner.token, body: { name: `Row ${i}`, price_cents: 1000, seats: ['K1', 'K2'] } }), 201).ticket_type;
    const a = await together(N, (k) => order(buyers[k].token, ev.e.id, [{ ticket_type_id: s.id, seats: ['k1'] }]));
    const map = (await walk(null, `/api/events/${ev.e.id}/ticket-types/${s.id}/seats`)).items;
    if (a.filter((x) => x.status === 201).length === 1 && a.filter((x) => x.body?.error?.code === 'seat_unavailable').length === N - 1 && map.find((x) => x.label === 'K1')?.status === 'held') good += 1;
  }
  r.ok('e8', good === ROUNDS, `one seat, 20 buyers: ${good} of ${ROUNDS} rounds right`);
}
r.done();
