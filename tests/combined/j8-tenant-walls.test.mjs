// Journey 8: tenant walls across the new ids.
// Base, "Never reveal that another tenant's resource exists. Cross-tenant access is always a 404, never a 403."
// A promo code (id and code text), a seat label, a ticket id and a team id from
// another org, used on every route that takes one, answer exactly like an id
// that does not exist: same status, same code, same message.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, buy, order, refund, checkIn, transfer, getTicket, api, evPath, promosPath, mustPromo,
  expectOk, seatsMissing, uniq, email, UNKNOWN_ID,
} from '../helpers/combined.mjs';

let home; // the caller's org: owner, org, event, ticket type, a paid order
let away; // another org: promo, ticket, team, seated type

const SEATS_SKIP = await seatsMissing();

function same(foreign, unknown, label) {
  assert.equal(foreign.status, unknown.status, `${label}: status ${foreign.status} vs ${unknown.status}`);
  assert.equal(foreign.body?.error?.code, unknown.body?.error?.code, `${label}: code`);
  assert.equal(foreign.body?.error?.message, unknown.body?.error?.message, `${label}: message`);
  assert.ok(foreign.status >= 400, `${label}: refused`);
}

before(async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Riverbend Opera Guild');
  const { event, tt: [ga] } = await newEvent(owner.token, org.id, { types: [{ name: 'Stalls', price_cents: 3000, fee_cents: 150, quantity: 20 }] });
  const buyer = await person('buyer');
  const paid = await buy(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 2 }]);
  const team = expectOk(await api('POST', `/api/orgs/${org.id}/teams`, { token: owner.token, body: { name: 'Riverbend Main' } }), 201).team;
  home = { owner, org, event, ga, buyer, paid, team };

  const o2 = await person('owner');
  const org2 = await newOrg(o2, 'Thistledown Players');
  const e2 = await newEvent(o2.token, org2.id, { types: [{ name: 'Pit', price_cents: 1800, quantity: 20 }] });
  const promo = await mustPromo(o2.token, org2.id, e2.event.id, { code: `away-${uniq('a').slice(-6)}`, discount_type: 'percent', discount_value: 20 });
  const b2 = await person('buyer');
  const p2 = await buy(b2.token, e2.event.id, [{ ticket_type_id: e2.tt[0].id, quantity: 1 }]);
  const team2 = expectOk(await api('POST', `/api/orgs/${org2.id}/teams`, { token: o2.token, body: { name: 'Thistledown Crew' } }), 201).team;
  away = { owner: o2, org: org2, event: e2.event, tt: e2.tt[0], promo, buyer: b2, paid: p2, team: team2 };
});

test('J8: another org\'s promo code id and code text behave like ones that do not exist', async () => {
  const tok = home.owner.token;
  const p = (id) => `${promosPath(home.org.id, home.event.id)}/${id}`;
  same(await api('PATCH', p(away.promo.id), { token: tok, body: { active: false } }), await api('PATCH', p(UNKNOWN_ID), { token: tok, body: { active: false } }), 'PATCH promo in my event');
  // The other org's own path is a 404 for a non-member, like an unknown org.
  const theirs = `${promosPath(away.org.id, away.event.id)}/${away.promo.id}`;
  same(await api('PATCH', theirs, { token: tok, body: { active: false } }), await api('PATCH', `${promosPath(UNKNOWN_ID, away.event.id)}/${away.promo.id}`, { token: tok, body: { active: false } }), 'PATCH in their org');
  same(await api('GET', promosPath(away.org.id, away.event.id), { token: tok }), await api('GET', promosPath(UNKNOWN_ID, UNKNOWN_ID), { token: tok }), 'list in their org');
  // Addendum B 1, "A code that doesn't exist for this event ... returns 400 invalid_promo_code."
  const line = [{ ticket_type_id: home.ga.id, quantity: 1 }];
  same(await order(home.buyer.token, home.event.id, line, { promo: away.promo.code }), await order(home.buyer.token, home.event.id, line, { promo: 'NOPE-NEVER' }), 'their code on my event');
  // "Another event's ticket type returns 400."
  const body = (ids) => ({ code: `mix-${uniq('m').slice(-6)}`, discount_type: 'amount', discount_value: 100, ticket_type_ids: ids });
  same(await api('POST', promosPath(home.org.id, home.event.id), { token: tok, body: body([away.tt.id]) }), await api('POST', promosPath(home.org.id, home.event.id), { token: tok, body: body([UNKNOWN_ID]) }), 'their ticket type in my code');
  // Their redemption count did not move.
  const list = expectOk(await api('GET', promosPath(away.org.id, away.event.id), { token: away.owner.token }), 200);
  assert.equal(list.items.find((x) => x.id === away.promo.id).redemptions, 0);
});

test('J8: another org\'s ticket id behaves like one that does not exist', async () => {
  const tok = home.owner.token;
  const them = away.paid.tickets[0];
  same(await refund(tok, home.org.id, home.paid.order.id, [them.id]), await refund(tok, home.org.id, home.paid.order.id, [UNKNOWN_ID]), 'refund my order with their ticket');
  same(await refund(tok, home.org.id, away.paid.order.id, [them.id]), await refund(tok, home.org.id, UNKNOWN_ID, [them.id]), 'refund their order through my org');
  same(await getTicket(tok, them.id), await getTicket(tok, UNKNOWN_ID), 'read their ticket');
  same(await transfer(tok, them.id, email('x')), await transfer(tok, UNKNOWN_ID, email('x')), 'transfer their ticket');
  same(await checkIn(tok, home.org.id, home.event.id, them.code), await checkIn(tok, home.org.id, home.event.id, [...them.code].reverse().join('')), 'check in their code at my door (an unknown code: the same characters reversed)');
  same(await api('GET', `/api/orders/${away.paid.order.id}`, { token: tok }), await api('GET', `/api/orders/${UNKNOWN_ID}`, { token: tok }), 'read their order');
  const mine = expectOk(await getTicket(away.buyer.token, them.id), 200).ticket;
  assert.equal(mine.status, 'valid', 'their ticket is untouched');
});

test('J8: another org\'s team id behaves like one that does not exist', async () => {
  const tok = home.owner.token;
  const tp = (id) => `/api/orgs/${home.org.id}/teams/${id}`;
  const pairs = [
    ['create event with their team', (id) => api('POST', `/api/orgs/${home.org.id}/events`, { token: tok, body: { title: 'Wall', timezone: 'America/Toronto', starts_at_local: '2031-05-01T19:00', ends_at_local: '2031-05-01T21:00', team_id: id } })],
    ['move my event to their team', (id) => api('PATCH', evPath(home.org.id, home.event.id), { token: tok, body: { team_id: id } })],
    ['child of their team', (id) => api('POST', `/api/orgs/${home.org.id}/teams`, { token: tok, body: { name: 'Child', parent_team_id: id } })],
    ['re-parent under their team', (id) => api('PATCH', tp(home.team.id), { token: tok, body: { parent_team_id: id } })],
    ['rename their team', (id) => api('PATCH', tp(id), { token: tok, body: { name: 'Taken' } })],
    ['delete their team', (id) => api('DELETE', tp(id), { token: tok })],
    ['list their team members', (id) => api('GET', `${tp(id)}/members`, { token: tok })],
    ['add to their team', (id) => api('POST', `${tp(id)}/members`, { token: tok, body: { user_id: home.owner.user.id, role: 'member' } })],
    ['remove from their team', (id) => api('DELETE', `${tp(id)}/members/${home.owner.user.id}`, { token: tok })],
  ];
  for (const [label, call] of pairs) {
    const foreign = await call(away.team.id);
    same(foreign, await call(UNKNOWN_ID), label);
    assert.equal(foreign.status, 404, `${label}: Addendum A "Teams of other orgs are 404"`);
  }
  const still = expectOk(await api('GET', `/api/orgs/${away.org.id}/teams`, { token: away.owner.token }), 200);
  assert.ok(still.items.some((t) => t.id === away.team.id && t.name === 'Thistledown Crew'), 'their team is untouched');
});

test('J8: another org\'s seat label behaves like a label that does not exist', { skip: SEATS_SKIP ?? false }, async () => {
  const seated = expectOk(await api('POST', `${evPath(away.org.id, away.event.id)}/ticket-types`, { token: away.owner.token, body: { name: 'Boxes', price_cents: 5000, seats: ['BOX-9', 'BOX-10'] } }), 201).ticket_type;
  const e = await newEvent(home.owner.token, home.org.id, { types: [{ name: 'Rows', price_cents: 2000, seats: ['R1', 'R2'] }] });
  const t = e.tt[0];
  // Addendum B 3, "an unknown label ... returns 400 validation_error"
  same(await order(home.buyer.token, e.event.id, [{ ticket_type_id: t.id, seats: ['BOX-9'] }]), await order(home.buyer.token, e.event.id, [{ ticket_type_id: t.id, seats: ['ZZ-404'] }]), 'their label on my seated type');
  same(await order(home.buyer.token, e.event.id, [{ ticket_type_id: seated.id, seats: ['BOX-9'] }]), await order(home.buyer.token, e.event.id, [{ ticket_type_id: UNKNOWN_ID, seats: ['BOX-9'] }]), 'their seated type on my event');
});
