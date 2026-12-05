// Journey 6: idempotency across features (base Idempotency, Addendum B 1, 3, 4).
// Base, "The same key with the same body returns the original response with the same status code, and creates nothing new."
// Base, "The same key with a different body returns 409 idempotency_conflict."
// Addendum B 1, "The promo code is part of the body for idempotency ... A replay doesn't count as another redemption."
// Addendum B 3, "For idempotency, the order of seats in a line doesn't make a body different."
// The spec keys only order creation and refunds. Payment and transfer take no
// key, so for them the journey checks the base rules for a repeat instead:
// "Paying twice must never charge twice or issue tickets twice", and a second
// transfer by the old holder is 404 (Addendum B 4 Races).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  person, newOrg, newEvent, order, pay, refund, transfer, getTicket, mustPromo, api, promosPath, seatMapPath, walk, ledger,
  assertBalanced, expectErr, expectOk, together, seatsMissing, uniq, email, taxOf,
} from '../helpers/combined.mjs';

const SEATS_SKIP = await seatsMissing();

async function world(seats) {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Saltmarsh Concert Rooms');
  const types = [{ name: 'Hall', price_cents: 4000, fee_cents: 200, quantity: 50 }];
  if (seats) types.push({ name: 'Front Rows', price_cents: 7000, fee_cents: 300, seats: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] });
  const { event, tt } = await newEvent(owner.token, org.id, { tax_rate_bps: 1300, types });
  const code = await mustPromo(owner.token, org.id, event.id, { code: `idem-${uniq('i').slice(-6)}`, discount_type: 'percent', discount_value: 10 });
  const other = await mustPromo(owner.token, org.id, event.id, { code: `alt-${uniq('a').slice(-6)}`, discount_type: 'amount', discount_value: 100 });
  return { owner, org, event, hall: tt[0], rows: tt[1], code, other };
}

const redemptions = async (w, id) => expectOk(await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=100`, { token: w.owner.token }), 200).items.find((p) => p.id === id).redemptions;

test('J6: an order with a code replays its first answer; a different code, or a code where there was none, is a conflict; one redemption', async () => {
  const w = await world(false);
  const buyer = await person('buyer');
  const key = `k-${randomUUID()}`;
  const lines = [{ ticket_type_id: w.hall.id, quantity: 2 }];
  // Concurrent requests with the same key: "must still produce exactly one order".
  const burst = await together(10, () => order(buyer.token, w.event.id, lines, { promo: w.code.code, key }));
  const ids = new Set(burst.filter((r) => r.status === 201).map((r) => r.body.order.id));
  assert.equal(ids.size, 1, `one order, statuses ${burst.map((r) => r.status).join(',')}`);
  const first = burst.find((r) => r.status === 201);
  // Split lines and another letter case of the code are the same body.
  const replay = await order(buyer.token, w.event.id, [{ ticket_type_id: w.hall.id, quantity: 1 }, { ticket_type_id: w.hall.id, quantity: 1 }], { promo: w.code.code, key });
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.body, first.body, 'the original response');
  assert.equal(await redemptions(w, w.code.id), 1, 'a replay is not another redemption');
  expectErr(await order(buyer.token, w.event.id, lines, { promo: w.other.code, key }), 409, 'idempotency_conflict', 'a different code');
  expectErr(await order(buyer.token, w.event.id, lines, { key }), 409, 'idempotency_conflict', 'no code where there was one');
  const plainKey = `k-${randomUUID()}`;
  expectOk(await order(buyer.token, w.event.id, lines, { key: plainKey }), 201, 'no code');
  expectErr(await order(buyer.token, w.event.id, lines, { key: plainKey, promo: w.other.code }), 409, 'idempotency_conflict', 'a code where there was none');
  assert.equal(await redemptions(w, w.other.id), 0, 'a refused conflict redeems nothing');
  const tax = taxOf(3600, 200, 1300);
  assert.deepEqual([first.body.order.discount_cents, first.body.order.total_cents], [800, 2 * (3600 + 200 + tax)]);
});

test('J6: paying twice charges once; a refund replays with its key and conflicts with another list; a repeated transfer is 404', async () => {
  const w = await world(false);
  const buyer = await person('buyer');
  const made = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.hall.id, quantity: 3 }], { promo: w.code.code }), 201);
  const pays = await together(5, () => pay(buyer.token, made.order.id));
  assert.equal(pays.filter((r) => r.status === 200).length, 1, `one payment wins: ${pays.map((r) => r.status).join(',')}`);
  for (const r of pays.filter((x) => x.status !== 200)) expectErr(r, 409, 'invalid_order_state');
  const tickets = pays.find((r) => r.status === 200).body.tickets;
  assert.equal(tickets.length, 3, 'tickets issued once');

  // Base refunds, "Refunds are idempotent in the same way as orders: the same key never refunds twice."
  const key = `r-${randomUUID()}`;
  const r1 = expectOk(await refund(w.owner.token, w.org.id, made.order.id, [tickets[0].id], { key }), 201, 'refund');
  const r2 = await refund(w.owner.token, w.org.id, made.order.id, [tickets[0].id], { key });
  assert.equal(r2.status, 201);
  assert.deepEqual(r2.body, r1, 'the original refund answer');
  expectErr(await refund(w.owner.token, w.org.id, made.order.id, [tickets[1].id], { key }), 409, 'idempotency_conflict', 'same key, other ticket');
  const l = await ledger(w.owner.token, w.org.id);
  assert.equal(l.items.filter((e) => e.type === 'refund').length, 1, 'one refund entry');
  assert.equal(l.items.filter((e) => e.type === 'payment').length, 1, 'one payment entry');
  assert.equal(r1.refund.amount_cents, 3600 + taxOf(3600, 200, 1300));
  assertBalanced(l);
  assert.equal(await redemptions(w, w.code.id), 1, 'refunds never release a redemption');

  const friend = await person('friend');
  expectOk(await transfer(buyer.token, tickets[2].id, friend.email), 200, 'transfer');
  expectErr(await transfer(buyer.token, tickets[2].id, friend.email), 404, 'not_found', 'the same transfer again');
  assert.equal(expectOk(await getTicket(friend.token, tickets[2].id), 200).ticket.transfer_count, 1);
  // The new holder can pass it on once more; the count does not count the refused repeat (B13).
  assert.equal(expectOk(await transfer(friend.token, tickets[2].id, email('later')), 200).ticket.transfer_count, 2);
});

test('J6: an order with a code and seats replays; another seat is a conflict; a replay never holds a seat twice', { skip: SEATS_SKIP ?? false }, async () => {
  const w = await world(true);
  const buyer = await person('buyer');
  const key = `s-${randomUUID()}`;
  const first = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.rows.id, seats: ['F1', 'F2'] }], { promo: w.code.code, key }), 201, 'seats with a code');
  const replay = await order(buyer.token, w.event.id, [{ ticket_type_id: w.rows.id, seats: ['F2', 'F1'] }], { promo: w.code.code, key });
  assert.equal(replay.status, 201, 'the order of seats does not change the body');
  assert.deepEqual(replay.body, first, 'the original response');
  expectErr(await order(buyer.token, w.event.id, [{ ticket_type_id: w.rows.id, seats: ['F1', 'F3'] }], { promo: w.code.code, key }), 409, 'idempotency_conflict', 'another seat');
  expectErr(await order(buyer.token, w.event.id, [{ ticket_type_id: w.rows.id, seats: ['F1', 'F2'] }], { promo: w.other.code, key }), 409, 'idempotency_conflict', 'another code');
  const map = (await walk(undefined, seatMapPath(w.event.id, w.rows.id))).items;
  assert.deepEqual(map.map((s) => [s.label, s.status]), [['F1', 'held'], ['F2', 'held'], ['F3', 'available'], ['F4', 'available'], ['F5', 'available'], ['F6', 'available']]);
  assert.equal(await redemptions(w, w.code.id), 1);
  const pub = expectOk(await api('GET', `/api/events/${w.event.id}`), 200);
  assert.equal(pub.ticket_types.find((t) => t.id === w.rows.id).remaining, 4);
});
