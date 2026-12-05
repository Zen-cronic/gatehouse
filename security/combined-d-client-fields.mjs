// Combined check (d): fields a client must not set. Every new field of
// Addendum B (amounts, refunded_cents, transfer_count, redemption counts,
// seat state) and team_id where the caller may not set it, sent in create
// and update bodies, top level and nested. Pass: 400 (unknown or read-only
// fields are a 400 in this API, D-rule "unknown fields are a 400") or 403
// for team_id as Addendum A says, and the stored state read back afterwards
// is unchanged: orders not created, amounts, counts, holders and teams as
// they were.
//
//   node security/combined-d-client-fields.mjs     # BASE_URL defaults to http://localhost:8187

import { randomUUID } from 'node:crypto';
import { api, buildWorld, checkIn, must, order, refund, reporter, seatsBuilt, st, transfer, walk } from './combined-lib.mjs';

const r = reporter('combined (d) fields a client must not set');
const w = await buildWorld();
const { users: U, events: E, orgA, teams } = w;
const A = `/api/orgs/${orgA.id}`;
const mus = E.music;
const evPath = `${A}/events/${mus.event.id}`;

async function state() {
  const t = U.owner.token;
  const [ev, promos, att, myOrders, led] = await Promise.all([
    api('GET', evPath, { token: t }), walk(t, `${evPath}/promo-codes`), walk(t, `${evPath}/attendees`),
    walk(U.buyer.token, '/api/me/orders'), api('GET', `${A}/ledger`, { token: t }),
  ]);
  return JSON.stringify([ev.body, promos.items, att.items, myOrders.items.length, led.body.summary]);
}
const before = await state();
let n = 0;
async function refuse(label, res, want = [400]) {
  n += 1;
  r.ok('d', want.includes(res.status), `${label} -> ${st(res)} (want ${want.join(' or ')})`);
}

const line = { ticket_type_id: mus.tt.id, quantity: 1 };
const orderFields = {
  subtotal_cents: 1, discount_cents: 999999, fees_cents: 0, tax_cents: 0, total_cents: 0, refunded_cents: 0,
  transfer_count: 3, redemptions: 0, promo_code_id: mus.promo.id, seat: 'A1', seats: ['A1'], team_id: teams.sports.id,
  status: 'paid', price_paid_cents: 0, holder_email: 'someone@example.org', code: 'x'.repeat(32),
};
for (const [k, v] of Object.entries(orderFields)) {
  await refuse(`order body ${k}`, await order(U.buyer.token, mus.event.id, [line], { promo: mus.code, extra: { [k]: v } }));
  await refuse(`order line ${k}`, await order(U.buyer.token, mus.event.id, [{ ...line, [k]: v }], { promo: mus.code }));
}
// An order with the code by a new buyer, for the pay, cancel and refund bodies.
const pending = must('pending', await order(U.recipient.token, mus.event.id, [line]), 201).order;
for (const k of ['total_cents', 'discount_cents', 'refunded_cents', 'redemptions', 'transfer_count', 'seat']) {
  await refuse(`pay body ${k}`, await api('POST', `/api/orders/${pending.id}/pay`, { token: U.recipient.token, body: { card_number: '4242424242424242', [k]: 0 } }));
  await refuse(`cancel body ${k}`, await api('POST', `/api/orders/${pending.id}/cancel`, { token: U.recipient.token, body: { [k]: 0 } }));
  await refuse(`refund body ${k}`, await api('POST', `${A}/orders/${mus.order.id}/refunds`, { token: U.owner.token, headers: { 'idempotency-key': randomUUID() }, body: { ticket_ids: [mus.tickets[3].id], [k]: 0 } }));
  await refuse(`check-in body ${k}`, await api('POST', `${evPath}/check-in`, { token: U.owner.token, body: { code: mus.codes[3], [k]: 0 } }));
}
// Transfer body.
const held = mus.tickets[3];
for (const [k, v] of Object.entries({ transfer_count: 0, holder_email: U.buyer.email, code: 'y'.repeat(32), status: 'valid', seat: 'B2', refunded_cents: 0, price_paid_cents: 0 })) {
  await refuse(`transfer body ${k}`, await api('POST', `/api/tickets/${held.id}/transfer`, { token: U.buyer.token, body: { to_email: U.recipient.email, [k]: v } }));
}
// Promo create and edit.
for (const [k, v] of Object.entries({ redemptions: 50, id: randomUUID(), event_id: E.sports.event.id, created_at: '2020-01-01T00:00:00Z', team_id: teams.sports.id, org_id: w.orgB.id })) {
  await refuse(`promo create ${k}`, await api('POST', `${evPath}/promo-codes`, { token: U.owner.token, body: { code: `D${randomUUID().slice(0, 8)}`, discount_type: 'percent', discount_value: 5, [k]: v } }));
  await refuse(`promo edit ${k}`, await api('PATCH', `${evPath}/promo-codes/${mus.promo.id}`, { token: U.owner.token, body: { [k]: v } }));
}
for (const [k, v] of Object.entries({ code: 'OTHERCODE', discount_type: 'amount', discount_value: 99, ticket_type_ids: [], starts_at: '2020-01-01T00:00:00Z' })) {
  await refuse(`promo edit of fixed field ${k}`, await api('PATCH', `${evPath}/promo-codes/${mus.promo.id}`, { token: U.owner.token, body: { [k]: v } }));
}
// Ticket types and events: response-only fields.
for (const [k, v] of Object.entries({ remaining: 1, seated: false, sold: 0, redemptions: 0, id: randomUUID(), event_id: E.sports.event.id })) {
  await refuse(`ticket type create ${k}`, await api('POST', `${evPath}/ticket-types`, { token: U.owner.token, body: { name: 'Extra', price_cents: 100, quantity: 5, [k]: v } }));
  await refuse(`ticket type edit ${k}`, await api('PATCH', `${evPath}/ticket-types/${mus.tt.id}`, { token: U.owner.token, body: { [k]: v } }));
}
for (const [k, v] of Object.entries({ status: 'published', org_id: w.orgB.id, cover_url: 'https://x.invalid/a.png', fees_cents: 0, gross_cents: 0 })) {
  await refuse(`event edit ${k}`, await api('PATCH', evPath, { token: U.owner.token, body: { [k]: v } }));
}
// team_id where the caller may not set it (Addendum A, "Events and teams").
const base = { title: 'Team probe', description: 'x', timezone: 'America/Toronto', starts_at_local: '2027-05-01T19:00', ends_at_local: '2027-05-01T21:00' };
await refuse('member of Music creates an event in Sports', await api('POST', `${A}/events`, { token: U.memberMusic.token, body: { ...base, team_id: teams.sports.id } }), [403]);
await refuse('member of Music moves the Music event to Sports', await api('PATCH', evPath, { token: U.memberMusic.token, body: { team_id: teams.sports.id } }), [403]);
await refuse('member of Music moves the Music event to no team', await api('PATCH', evPath, { token: U.memberMusic.token, body: { team_id: null } }), [403]);
await refuse('lead of Music moves the Music event to no team', await api('PATCH', evPath, { token: U.leadMusic.token, body: { team_id: null } }), [403]);
await refuse('lead of Music moves the Music event to Sports (leads only Music)', await api('PATCH', evPath, { token: U.leadMusic.token, body: { team_id: teams.sports.id } }), [403]);
await refuse('staff in no team moves the Music event to Sports', await api('PATCH', evPath, { token: U.staffNoTeam.token, body: { team_id: teams.sports.id } }), [403]);
await refuse('staff of Sports moves the Music event (cannot see it)', await api('PATCH', evPath, { token: U.staffSports.token, body: { team_id: teams.sports.id } }), [404]);
await refuse('team member add with role owner', await api('POST', `${A}/teams/${teams.music.id}/members`, { token: U.owner.token, body: { user_id: U.staffNoTeam.id, role: 'owner' } }));
await refuse('team member add with org_id', await api('POST', `${A}/teams/${teams.music.id}/members`, { token: U.owner.token, body: { user_id: U.staffNoTeam.id, role: 'member', org_id: w.orgB.id } }));

const seats = await seatsBuilt(U.owner.token, orgA.id, E.none.event.id);
if (!seats.built) r.notrun('d', `seat state and seats on ticket type edit: reserved seats not built (probe ${st(seats.res)})`);

// Cancel the probe order so it does not change the comparison, then compare.
must('cancel probe order', await api('POST', `/api/orders/${pending.id}/cancel`, { token: U.recipient.token }), 200);
const after = await state();
r.ok('d', before === after, 'event, ticket types, promo codes (redemptions), attendees (holders, transfer counts, refunded amounts), the buyer\'s orders and the ledger summary unchanged');
const t3 = (await walk(U.owner.token, `${evPath}/attendees`)).items.find((x) => x.id === held.id);
r.ok('d', t3 && t3.holder_email === U.buyer.email && t3.transfer_count === 0 && t3.status === 'valid', `the probed ticket still belongs to the buyer, transfer_count ${t3?.transfer_count}, ${t3?.status}`);
console.log(`\n${n} refused writes`);
r.done();
