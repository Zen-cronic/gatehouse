// Combined check (c): ids of another org on every route that takes one. A
// promo code id or code, a ticket id or code, a ticket type id, a team id,
// an order id, a webhook id or an event id of org B, sent by org A's owner
// (and A's staff in no team) through org A's paths and bodies, must answer
// exactly like an id that does not exist (same status, error code and
// message), and change nothing in org B. "Never reveal that another
// tenant's resource exists. Cross-tenant access is always a 404."
//
//   node security/combined-c-foreign-ids.mjs     # BASE_URL defaults to http://localhost:8187

import { randomBytes, randomUUID } from 'node:crypto';
import { UNKNOWN_ID, api, buildWorld, checkIn, must, order, refund, reporter, seatsBuilt, st, transfer, walk } from './combined-lib.mjs';

const r = reporter('combined (c) ids across orgs');
const w = await buildWorld();
const { users: U, events: E, orgA, orgB } = w;
const A = `/api/orgs/${orgA.id}`;
const B = `/api/orgs/${orgB.id}`;
const teamB = must('team B', await api('POST', `${B}/teams`, { token: U.ownerB.token, body: { name: 'Floor crew' } }), 201).team;
const hookB = must('hook B', await api('POST', `${B}/webhooks`, { token: U.ownerB.token, body: { url: 'https://hooks.invalid/b', events: ['order.paid'] } }), 201).webhook;

async function snapshotB() {
  const tok = U.ownerB.token;
  const parts = await Promise.all([
    api('GET', `${B}/events/${E.b.event.id}`, { token: tok }),
    walk(tok, `${B}/events/${E.b.event.id}/promo-codes`),
    walk(tok, `${B}/events/${E.b.event.id}/attendees`),
    walk(tok, `${B}/teams`),
    walk(tok, `${B}/webhooks`),
    api('GET', `/api/orders/${E.b.order.id}`, { token: tok }),
    api('GET', `${B}/ledger`, { token: tok }),
  ]);
  return JSON.stringify(parts.map((p) => p.body ?? p.items));
}
const before = await snapshotB();

const same = (a, b) => a.status === b.status && a.body?.error?.code === b.body?.error?.code && a.body?.error?.message === b.body?.error?.message;
let pairs = 0;
async function compare(label, foreign, unknown, token = U.owner.token) {
  pairs += 1;
  const [f, u] = [await foreign(token), await unknown(token)];
  r.ok('c', same(f, u) && f.status < 500, `${label}: foreign ${st(f)} vs unknown ${st(u)}${f.body?.error?.message === u.body?.error?.message ? '' : ' (messages differ)'}`);
}
const mus = E.music;
const pathEv = (ev) => `${A}/events/${ev}`;

for (const [who, tok] of [['owner', U.owner.token], ['staffNoTeam', U.staffNoTeam.token]]) {
  const C = (label, f, u) => compare(`${who} ${label}`, f, u, tok);
  // Promo codes.
  await C('promo id of B in edit path', (t) => api('PATCH', `${pathEv(mus.event.id)}/promo-codes/${E.b.promo.id}`, { token: t, body: { active: false } }), (t) => api('PATCH', `${pathEv(mus.event.id)}/promo-codes/${UNKNOWN_ID}`, { token: t, body: { active: false } }));
  await C('event id of B in promo list path', (t) => api('GET', `${pathEv(E.b.event.id)}/promo-codes`, { token: t }), (t) => api('GET', `${pathEv(UNKNOWN_ID)}/promo-codes`, { token: t }));
  await C('event id of B in promo create path', (t) => api('POST', `${pathEv(E.b.event.id)}/promo-codes`, { token: t, body: { code: 'FOREIGN1', discount_type: 'percent', discount_value: 5 } }), (t) => api('POST', `${pathEv(UNKNOWN_ID)}/promo-codes`, { token: t, body: { code: 'FOREIGN1', discount_type: 'percent', discount_value: 5 } }));
  await C('B ticket type id in promo ticket_type_ids', (t) => api('POST', `${pathEv(mus.event.id)}/promo-codes`, { token: t, body: { code: `X${randomBytes(4).toString('hex')}`, discount_type: 'percent', discount_value: 5, ticket_type_ids: [E.b.tt.id] } }), (t) => api('POST', `${pathEv(mus.event.id)}/promo-codes`, { token: t, body: { code: `X${randomBytes(4).toString('hex')}`, discount_type: 'percent', discount_value: 5, ticket_type_ids: [UNKNOWN_ID] } }));
  await C('B promo code on an A order', (t) => order(t, mus.event.id, [{ ticket_type_id: mus.tt.id, quantity: 1 }], { promo: E.b.code }), (t) => order(t, mus.event.id, [{ ticket_type_id: mus.tt.id, quantity: 1 }], { promo: `ZQ${randomBytes(4).toString('hex').toUpperCase()}` }));
  // Ticket types, orders, tickets.
  await C('B ticket type in an A order line', (t) => order(t, mus.event.id, [{ ticket_type_id: E.b.tt.id, quantity: 1 }]), (t) => order(t, mus.event.id, [{ ticket_type_id: UNKNOWN_ID, quantity: 1 }]));
  await C('B ticket type in A edit path', (t) => api('PATCH', `${pathEv(mus.event.id)}/ticket-types/${E.b.tt.id}`, { token: t, body: { fee_cents: 0 } }), (t) => api('PATCH', `${pathEv(mus.event.id)}/ticket-types/${UNKNOWN_ID}`, { token: t, body: { fee_cents: 0 } }));
  await C('B order id in the refund path', (t) => refund(t, orgA.id, E.b.order.id, [E.b.tickets[3].id]), (t) => refund(t, orgA.id, UNKNOWN_ID, [E.b.tickets[3].id]));
  await C('B order id read', (t) => api('GET', `/api/orders/${E.b.order.id}`, { token: t }), (t) => api('GET', `/api/orders/${UNKNOWN_ID}`, { token: t }));
  await C('B ticket id in an A refund body', (t) => refund(t, orgA.id, mus.order.id, [E.b.tickets[3].id]), (t) => refund(t, orgA.id, mus.order.id, [UNKNOWN_ID]));
  await C('B ticket id read', (t) => api('GET', `/api/tickets/${E.b.tickets[3].id}`, { token: t }), (t) => api('GET', `/api/tickets/${UNKNOWN_ID}`, { token: t }));
  await C('B ticket id transfer', (t) => transfer(t, E.b.tickets[3].id, 'someone@example.org'), (t) => transfer(t, UNKNOWN_ID, 'someone@example.org'));
  await C('B ticket code at A check-in', (t) => checkIn(t, orgA.id, mus.event.id, E.b.codes[3]), (t) => checkIn(t, orgA.id, mus.event.id, randomBytes(24).toString('base64url')));
  await C('B new (transferred) code at A check-in', (t) => checkIn(t, orgA.id, mus.event.id, E.b.newCode), (t) => checkIn(t, orgA.id, mus.event.id, randomBytes(24).toString('base64url')));
  // Teams.
  await C('B team id as an event team_id on create', (t) => api('POST', `${A}/events`, { token: t, body: { title: 'Foreign team', description: 'x', timezone: 'America/Toronto', starts_at_local: '2027-06-01T19:00', ends_at_local: '2027-06-01T21:00', team_id: teamB.id } }), (t) => api('POST', `${A}/events`, { token: t, body: { title: 'Foreign team', description: 'x', timezone: 'America/Toronto', starts_at_local: '2027-06-01T19:00', ends_at_local: '2027-06-01T21:00', team_id: UNKNOWN_ID } }));
  await C('B team id as an event team_id on edit', (t) => api('PATCH', pathEv(mus.event.id), { token: t, body: { team_id: teamB.id } }), (t) => api('PATCH', pathEv(mus.event.id), { token: t, body: { team_id: UNKNOWN_ID } }));
  await C('B team id as parent_team_id', (t) => api('POST', `${A}/teams`, { token: t, body: { name: 'Child', parent_team_id: teamB.id } }), (t) => api('POST', `${A}/teams`, { token: t, body: { name: 'Child', parent_team_id: UNKNOWN_ID } }));
  await C('B team id in the member list path', (t) => api('GET', `${A}/teams/${teamB.id}/members`, { token: t }), (t) => api('GET', `${A}/teams/${UNKNOWN_ID}/members`, { token: t }));
  await C('B team id in the member add path', (t) => api('POST', `${A}/teams/${teamB.id}/members`, { token: t, body: { user_id: U.staffNoTeam.id, role: 'member' } }), (t) => api('POST', `${A}/teams/${UNKNOWN_ID}/members`, { token: t, body: { user_id: U.staffNoTeam.id, role: 'member' } }));
  await C('B team id in the delete path', (t) => api('DELETE', `${A}/teams/${teamB.id}`, { token: t }), (t) => api('DELETE', `${A}/teams/${UNKNOWN_ID}`, { token: t }));
  // Webhooks, events.
  await C('B webhook id deliveries', (t) => api('GET', `${A}/webhooks/${hookB.id}/deliveries`, { token: t }), (t) => api('GET', `${A}/webhooks/${UNKNOWN_ID}/deliveries`, { token: t }));
  await C('B webhook id delete', (t) => api('DELETE', `${A}/webhooks/${hookB.id}`, { token: t }), (t) => api('DELETE', `${A}/webhooks/${UNKNOWN_ID}`, { token: t }));
  await C('B event id in attendees', (t) => api('GET', `${pathEv(E.b.event.id)}/attendees`, { token: t }), (t) => api('GET', `${pathEv(UNKNOWN_ID)}/attendees`, { token: t }));
  await C('B event id edit tax', (t) => api('PATCH', pathEv(E.b.event.id), { token: t, body: { tax_rate_bps: 0 } }), (t) => api('PATCH', pathEv(UNKNOWN_ID), { token: t, body: { tax_rate_bps: 0 } }));
}
// A buyer (no org) on the holder routes: another org's ticket and an unknown id.
await compare('buyer: B ticket id read', (t) => api('GET', `/api/tickets/${E.b.tickets[3].id}`, { token: t }), (t) => api('GET', `/api/tickets/${randomUUID()}`, { token: t }), U.recipient.token);
await compare('B owner: A ticket id read', (t) => api('GET', `/api/tickets/${E.music.tickets[3].id}`, { token: t }), (t) => api('GET', `/api/tickets/${randomUUID()}`, { token: t }), U.ownerB.token);

const seats = await seatsBuilt(U.owner.token, orgA.id, E.none.event.id);
if (!seats.built) r.notrun('c', `seat labels of another org: reserved seats not built on this stack (probe ${st(seats.res)})`);

const after = await snapshotB();
r.ok('c', before === after, 'org B unchanged after every call (events, promo codes, attendees, teams, webhooks, order, ledger)');
console.log(`\n${pairs} foreign-versus-unknown pairs`);
r.done();
