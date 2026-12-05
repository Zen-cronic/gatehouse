// Combined check (f): guessing. A promo code or a ticket code (or a ticket,
// order or promo id) must not be confirmable by a difference between a wrong
// value and a value that belongs to another event or another org: same
// status, error code, message, body shape and headers (date, length and
// request id aside). "All four cases use the same message." "Checking in
// with it returns 404, like any unknown code." "Never reveal that another
// tenant's resource exists." Timing is not measured on this shared machine.
//
//   node security/combined-f-guessing.mjs     # BASE_URL defaults to http://localhost:8187

import { randomBytes, randomUUID } from 'node:crypto';
import { api, buildWorld, checkIn, must, order, reporter, st, transfer, walk } from './combined-lib.mjs';

const r = reporter('combined (f) guessing');
const w = await buildWorld();
const { users: U, events: E, orgA } = w;
const A = `/api/orgs/${orgA.id}`;
const mus = E.music;
const SKIP = new Set(['date', 'content-length', 'x-request-id', 'request-id', 'keep-alive', 'connection']);
const shape = (res) => JSON.stringify({
  status: res.status,
  body: res.body,
  headers: [...res.headers.entries()].filter(([k]) => !SKIP.has(k)).sort(),
});
let groups = 0;
async function alike(label, cases) {
  groups += 1;
  const out = [];
  for (const [name, fn] of Object.entries(cases)) out.push([name, await fn()]);
  const ref = shape(out[0][1]);
  const differ = out.filter(([, res]) => shape(res) !== ref).map(([name, res]) => `${name} ${st(res)}`);
  r.ok('f', differ.length === 0 && out[0][1].status < 500, `${label}: ${out.length} cases answer alike (${st(out[0][1])})${differ.length ? `; differ: ${differ.join(', ')}` : ''}`);
}

// An inactive and an expired code on the Music event.
const inactive = must('inactive', await api('POST', `${A}/events/${mus.event.id}/promo-codes`, { token: U.owner.token, body: { code: `OFF${randomBytes(3).toString('hex').toUpperCase()}`, discount_type: 'percent', discount_value: 5, active: false } }), 201).promo_code;
const line = [{ ticket_type_id: mus.tt.id, quantity: 1 }];
const o = (code) => () => order(U.recipient.token, mus.event.id, line, { promo: code });
await alike('promo code on an order', {
  unknown: o(`NO${randomBytes(4).toString('hex').toUpperCase()}`),
  otherEventSameOrg: o(E.sports.code),
  otherEventNoTeam: o(E.none.code),
  otherOrg: o(E.b.code),
  inactive: o(inactive.code),
  otherOrgLowerCase: o(E.b.code.toLowerCase()),
});
r.ok('f', (await walk(U.recipient.token, '/api/me/orders')).items.length === 0, 'no order was created or held by the refused codes');

const ci = (code) => () => checkIn(U.owner.token, orgA.id, mus.event.id, code);
await alike('ticket code at check-in', {
  unknown: ci(randomBytes(24).toString('base64url')),
  otherEventSameOrg: ci(E.sports.codes[3]),
  otherOrg: ci(E.b.codes[3]),
  otherOrgNewCode: ci(E.b.newCode),
  oldCodeAfterTransfer: ci(mus.codes[1]),
  otherEventCaseChanged: ci(E.sports.codes[3].toUpperCase()),
});
const rd = (id) => () => api('GET', `/api/tickets/${id}`, { token: U.recipient.token });
await alike('ticket id read by a holder of other tickets', {
  unknown: rd(randomUUID()),
  otherOrgTicket: rd(E.b.tickets[3].id),
  sameOrgNotHeld: rd(mus.tickets[3].id),
  notAnId: rd('not-a-ticket'),
});
const tr = (id) => () => transfer(U.recipient.token, id, 'someone@example.org');
await alike('ticket id transfer by a non-holder', {
  unknown: tr(randomUUID()),
  otherOrgTicket: tr(E.b.tickets[3].id),
  sameOrgNotHeld: tr(mus.tickets[3].id),
  formerTicketOfCaller: () => transfer(U.buyer.token, mus.tickets[1].id, 'someone@example.org'),
});
const od = (id) => () => api('GET', `/api/orders/${id}`, { token: U.recipient.token });
await alike('order id read by a stranger', { unknown: od(randomUUID()), otherOrg: od(E.b.order.id), sameOrg: od(mus.order.id) });
const pp = (ev, id) => () => api('PATCH', `${A}/events/${ev}/promo-codes/${id}`, { token: U.owner.token, body: { active: true } });
await alike('promo id in an edit path', { unknown: pp(mus.event.id, randomUUID()), otherEventSameOrg: pp(mus.event.id, E.sports.promo.id), otherOrg: pp(mus.event.id, E.b.promo.id) });
const sp = (who) => () => api('GET', `${A}/events/${E.sports.event.id}/promo-codes`, { token: U[who].token });
await alike('a team event that the caller cannot see, against an unknown event', {
  hiddenEvent: sp('memberMusic'),
  unknownEvent: () => api('GET', `${A}/events/${randomUUID()}/promo-codes`, { token: U.memberMusic.token }),
});
console.log(`\n${groups} groups compared`);
r.done();
