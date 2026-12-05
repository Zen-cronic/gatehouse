// Journey 3: Addendum A's team rules over everything Addendum B added.
// Addendum B, "Team rules from Addendum A apply to every new organizer route below: staff in teams can only use them for events they cover."
// Addendum A rule 8, "Events a staff member can't see are 404 for them, not 403 ... the ledger and CSV exports are all filtered by the same rule."
// One tree (Toronto > Music, Toronto > Sports). The music event belongs to Music.
// Callers: owner, lead and member of Music, lead and member of Sports (the sibling), staff in no team.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  teamWorld, person, order, pay, cancelOrder, getOrder, refund, checkIn, transfer, getTicket, walk, api, evPath, promosPath,
  ledger, exportCsv, importCsv, newEvent, expectErr, expectOk, uniq, email,
} from '../helpers/combined.mjs';

let w;
let paidOrder; // two tickets on the music event, bought by a member of the public
let moved; // { id, oldCode, newCode, holder } of a music ticket passed on
let sportsOrder;

before(async () => {
  w = await teamWorld();
  const buyer = await person('buyer');
  const made = expectOk(await order(buyer.token, w.music.event.id, [{ ticket_type_id: w.music.tt.id, quantity: 3 }]), 201, 'music order');
  const paid = expectOk(await pay(buyer.token, made.order.id), 200, 'pay music');
  paidOrder = { ...paid, buyer };
  const friend = await person('friend');
  const t = paid.tickets[0];
  expectOk(await transfer(buyer.token, t.id, friend.email), 200, 'pass on a music ticket');
  const newCode = expectOk(await getTicket(friend.token, t.id), 200).ticket.code;
  moved = { id: t.id, oldCode: t.code, newCode, holder: friend };
  const sb = await person('buyer');
  sportsOrder = expectOk(await pay(sb.token, expectOk(await order(sb.token, w.sports.event.id, [{ ticket_type_id: w.sports.tt.id, quantity: 1 }]), 201).order.id), 200);
});

const SEES = ['owner', 'lead', 'member', 'noTeam'];
const HIDDEN = ['sibLead', 'sibMember'];

test('J3: promo routes follow coverage: 404 for an event the caller cannot see, 2xx for every member who covers it', async () => {
  for (const who of SEES) {
    const tok = w.u[who].token;
    const made = expectOk(await api('POST', promosPath(w.org.id, w.music.event.id), {
      token: tok, body: { code: `${who.slice(0, 4)}-${uniq('c').slice(-8)}`, discount_type: 'percent', discount_value: 10 },
    }), 201, `${who} creates a code`);
    expectOk(await api('GET', promosPath(w.org.id, w.music.event.id), { token: tok }), 200, `${who} lists codes`);
    expectOk(await api('PATCH', `${promosPath(w.org.id, w.music.event.id)}/${made.promo_code.id}`, { token: tok, body: { active: false } }), 200, `${who} edits a code`);
  }
  const target = expectOk(await api('POST', promosPath(w.org.id, w.music.event.id), {
    token: w.owner.token, body: { code: `hide-${uniq('h').slice(-8)}`, discount_type: 'amount', discount_value: 100 },
  }), 201).promo_code;
  for (const who of HIDDEN) {
    const tok = w.u[who].token;
    const body = { code: `sib-${uniq('s').slice(-8)}`, discount_type: 'percent', discount_value: 10 };
    expectErr(await api('POST', promosPath(w.org.id, w.music.event.id), { token: tok, body }), 404, 'not_found', `${who} create`);
    expectErr(await api('GET', promosPath(w.org.id, w.music.event.id), { token: tok }), 404, 'not_found', `${who} list`);
    expectErr(await api('PATCH', `${promosPath(w.org.id, w.music.event.id)}/${target.id}`, { token: tok, body: { active: false } }), 404, 'not_found', `${who} edit`);
    // Their own team's event works.
    expectOk(await api('GET', promosPath(w.org.id, w.sports.event.id), { token: tok }), 200, `${who} lists sports codes`);
  }
});

test('J3: the ledger with fees and tax is filtered to the events a lead leads; staff who lead nothing get 403', async () => {
  const full = await ledger(w.owner.token, w.org.id);
  const musicIds = new Set([paidOrder.order.id]);
  assert.ok(full.items.some((e) => e.order_id === sportsOrder.order.id), 'the owner sees every event');
  // Addendum A Leads, "It only contains entries for events they lead, and summary covers the same entries."
  const lead = await ledger(w.u.lead.token, w.org.id);
  assert.ok(lead.items.length >= 1 && lead.items.every((e) => musicIds.has(e.order_id)), 'only music entries for the music lead');
  const leadGross = lead.items.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
  assert.equal(lead.summary.gross_cents, leadGross);
  const sib = await ledger(w.u.sibLead.token, w.org.id);
  assert.ok(sib.items.every((e) => e.order_id === sportsOrder.order.id), 'the sibling lead never sees a music amount');
  assert.equal(sib.summary.gross_cents, w.each);
  assert.equal(sib.summary.fees_cents, w.fee);
  assert.equal(sib.summary.tax_cents, w.tax);
  // A9: other staff 403.
  for (const who of ['member', 'sibMember', 'noTeam']) {
    expectErr(await api('GET', `/api/orgs/${w.org.id}/ledger`, { token: w.u[who].token }), 403, 'forbidden', `${who} ledger`);
  }
});

test('J3: refunds with fees: the lead refunds price paid plus tax; others get 403 or 404', async () => {
  const [, t2, t3] = paidOrder.tickets;
  for (const who of ['member', 'noTeam']) {
    expectErr(await refund(w.u[who].token, w.org.id, paidOrder.order.id, [t3.id]), 403, 'forbidden', `${who} refund`);
  }
  for (const who of HIDDEN) {
    expectErr(await refund(w.u[who].token, w.org.id, paidOrder.order.id, [t3.id]), 404, 'not_found', `${who} refund`);
  }
  const r = expectOk(await refund(w.u.lead.token, w.org.id, paidOrder.order.id, [t2.id]), 201, 'lead refunds');
  assert.equal(r.refund.amount_cents, w.price + w.tax, 'Addendum B 2, price_paid_cents + tax_cents; fees are not refunded');
  const lead = await ledger(w.u.lead.token, w.org.id);
  assert.equal(lead.summary.refunded_cents, w.price + w.tax);
  assert.equal(lead.summary.fees_cents, 3 * w.fee);
  // The sibling lead's view does not move.
  assert.equal((await ledger(w.u.sibLead.token, w.org.id)).summary.refunded_cents, 0);
});

test('J3: attendee list, export and check-in after a transfer: current holder for those who cover the event, 404 for the sibling team', async () => {
  for (const who of SEES) {
    const tok = w.u[who].token;
    const { items } = await walk(tok, `${evPath(w.org.id, w.music.event.id)}/attendees`);
    const row = items.find((t) => t.id === moved.id);
    assert.ok(row, `${who} sees the ticket`);
    // Addendum B 4, "Attendee lists and CSV exports show the current holder."
    assert.equal(row.holder_email.toLowerCase(), moved.holder.email, `${who}: current holder`);
    assert.notEqual(row.code, moved.oldCode, `${who}: never the old code`);
    const csv = await exportCsv(tok, w.org.id, w.music.event.id);
    expectOk(csv.res, 200, `${who} export`);
    assert.equal(csv.records.find((r) => r.ticket_id === moved.id)?.email?.toLowerCase(), moved.holder.email);
    assert.ok(!csv.res.text.includes(moved.newCode) && !csv.res.text.includes(moved.oldCode), 'D30: no code in the export');
  }
  for (const who of HIDDEN) {
    const tok = w.u[who].token;
    expectErr(await api('GET', `${evPath(w.org.id, w.music.event.id)}/attendees`, { token: tok }), 404, 'not_found', `${who} attendees`);
    expectErr(await api('GET', `${evPath(w.org.id, w.music.event.id)}/attendees.csv`, { token: tok }), 404, 'not_found', `${who} export`);
    expectErr(await checkIn(tok, w.org.id, w.music.event.id, moved.newCode), 404, 'not_found', `${who} check-in`);
  }
  expectErr(await checkIn(w.u.member.token, w.org.id, w.music.event.id, moved.oldCode), 404, 'not_found', 'old code');
  expectOk(await checkIn(w.u.member.token, w.org.id, w.music.event.id, moved.newCode), 200, 'member checks in the new code');
});

test('J3: orders of the music event: hidden from the sibling team in detail and lists, 403 on pay or cancel for staff who see it', async () => {
  for (const who of HIDDEN) {
    const tok = w.u[who].token;
    expectErr(await getOrder(tok, paidOrder.order.id), 404, 'not_found', `${who} order detail`);
    const { items } = await walk(tok, `/api/orgs/${w.org.id}/orders`);
    assert.ok(!items.some((o) => o.event_id === w.music.event.id), `${who}: no music order in the org list`);
    assert.ok(items.some((o) => o.id === sportsOrder.order.id), `${who}: sports orders are there`);
    const events = (await walk(tok, `/api/orgs/${w.org.id}/events`)).items.map((e) => e.id);
    assert.ok(!events.includes(w.music.event.id) && events.includes(w.sports.event.id), `${who}: event list filtered`);
  }
  const stranger = await person('buyer');
  const pending = expectOk(await order(stranger.token, w.music.event.id, [{ ticket_type_id: w.music.tt.id, quantity: 1 }]), 201).order;
  for (const who of ['member', 'noTeam', 'lead']) {
    expectOk(await getOrder(w.u[who].token, paidOrder.order.id), 200, `${who} reads the order`);
    expectErr(await pay(w.u[who].token, pending.id), 403, 'forbidden', `${who} pays another's order`);
    expectErr(await cancelOrder(w.u[who].token, pending.id), 403, 'forbidden', `${who} cancels another's order`);
  }
  for (const who of HIDDEN) {
    expectErr(await pay(w.u[who].token, pending.id), 404, 'not_found', `${who} pay`);
    expectErr(await cancelOrder(w.u[who].token, pending.id), 404, 'not_found', `${who} cancel`);
  }
});

test('J3: a sibling-team member who buys a music ticket and passes it on never sees its new code', async () => {
  // Addendum A rule 9, buyers keep their own orders; Addendum B 4, "only the new holder and the org's owners and staff may see the new code".
  const sib = w.u.sibMember;
  const mine = expectOk(await pay(sib.token, expectOk(await order(sib.token, w.music.event.id, [{ ticket_type_id: w.music.tt.id, quantity: 1 }]), 201).order.id), 200);
  const to = email('pal');
  expectOk(await transfer(sib.token, mine.tickets[0].id, to), 200, 'sibling passes it on');
  const read = expectOk(await getOrder(sib.token, mine.order.id), 200, 'buyer reads their own order');
  assert.equal(read.tickets[0].code, undefined, 'no code for a ticket someone else holds');
  assert.equal(read.tickets[0].holder_email, to);
  const listed = (await walk(sib.token, '/api/me/orders')).items.find((o) => o.id === mine.order.id);
  assert.ok(listed, 'the order is in /api/me/orders');
  for (const t of listed.tickets ?? []) assert.equal(t.code, undefined, 'no code in /api/me/orders either');
  expectErr(await getTicket(sib.token, mine.tickets[0].id), 404, 'not_found', 'no longer the holder');
});

// D40: a host that does not resolve is accepted at registration, so .invalid hosts are used here.
test('J3: webhook routes: leads 201, staff who lead nothing 403', async () => {
  const body = { url: `https://hooks-${uniq('wh')}.invalid/in`, events: ['ticket.transferred', 'order.paid'] };
  expectOk(await api('POST', `/api/orgs/${w.org.id}/webhooks`, { token: w.u.lead.token, body }), 201, 'lead registers');
  for (const who of ['member', 'sibMember', 'noTeam']) {
    expectErr(await api('POST', `/api/orgs/${w.org.id}/webhooks`, { token: w.u[who].token, body }), 403, 'forbidden', `${who} registers`);
  }
});

test('J3: coverage reaches events with no team and stops at the parent team\'s events; detail and import are 404 outside it; public reads are not affected', async () => {
  // Addendum A, "A user covers an event if the event has no team"; rule 7, "Access never flows up or sideways."
  const loose = await newEvent(w.owner.token, w.org.id, { title: 'Open Rehearsal', types: [{ name: 'Seat', price_cents: 1000, fee_cents: 50, quantity: 5 }] });
  const parent = await newEvent(w.owner.token, w.org.id, { title: 'Toronto Showcase', team_id: w.teams.toronto.id, types: [{ name: 'Seat', price_cents: 1000, quantity: 5 }] });
  const body = () => ({ code: `cov-${uniq('v').slice(-8)}`, discount_type: 'percent', discount_value: 5 });
  for (const who of ['member', 'sibMember', 'lead']) {
    expectOk(await api('POST', promosPath(w.org.id, loose.event.id), { token: w.u[who].token, body: body() }), 201, `${who}: event with no team`);
    expectErr(await api('POST', promosPath(w.org.id, parent.event.id), { token: w.u[who].token, body: body() }), 404, 'not_found', `${who}: the parent team's event`);
  }
  // A lead leads nothing outside their subtree: refunding a teamless event's order is 403 (they cover it, rule 5 does not apply).
  const b = await person('buyer');
  const p = expectOk(await pay(b.token, expectOk(await order(b.token, loose.event.id, [{ ticket_type_id: loose.tt[0].id, quantity: 1 }]), 201).order.id), 200);
  expectErr(await refund(w.u.lead.token, w.org.id, p.order.id, [p.tickets[0].id]), 403, 'forbidden', 'lead refunds a teamless event');
  assert.ok(!(await ledger(w.u.lead.token, w.org.id)).items.some((e) => e.order_id === p.order.id), 'not in the lead\'s ledger');
  // Rule 8 on the event detail and CSV import for the sibling team.
  for (const who of HIDDEN) {
    expectErr(await api('GET', evPath(w.org.id, w.music.event.id), { token: w.u[who].token }), 404, 'not_found', `${who} detail`);
    expectErr(await importCsv(w.u[who].token, w.org.id, w.music.event.id, `email,name,ticket_type\n${email('edmund')},Edmund Ruiz,Main Room\n`), 404, 'not_found', `${who} import`);
    // Rule 9, "Public routes ... are not affected by teams."
    const pub = expectOk(await api('GET', `/api/events/${w.music.event.id}`, { token: w.u[who].token }), 200, `${who} public read`);
    assert.equal(pub.event.tax_rate_bps, 1300);
  }
});
