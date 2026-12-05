// Journey 5: reserved seats with the rest (Addendum B 3 with promo codes, fees,
// tax, transfers, the door, exports and CSV import). The lapsed-hold part is in
// j5-seats-waitlist.expiry.test.mjs. Skipped with the reason when seats are not
// on the build under test.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, people, newOrg, newEvent, order, pay, cancelOrder, refund, transfer, getTicket, checkIn, mustPromo, api, seatMapPath, walk, evPath,
  exportCsv, importCsv, expectErr, expectOk, together, seatsMissing, taxOf, uniq, email,
} from '../helpers/combined.mjs';

const SKIP = await seatsMissing();
const opt = { skip: SKIP ?? false };
const BPS = 800;
let w;

before(async () => {
  if (SKIP) return;
  const owner = await person('owner');
  const org = await newOrg(owner, 'Gallowgate Playhouse');
  const race = Array.from({ length: 60 }, (_, i) => `R${i + 1}`);
  const { event, tt: [floor, raceType, ga] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS,
    types: [
      { name: 'Floor', price_cents: 6000, fee_cents: 500, seats: ['A1', 'A2', 'A3', 'A4', 'BAL-3'], max_per_order: 3 },
      { name: 'Race Rows', price_cents: 1000, seats: race },
      { name: 'General Admission', price_cents: 2000, quantity: 20 },
    ],
  });
  w = { owner, org, event, floor, raceType, ga };
});

const statusOf = async (eventId, ttId) => Object.fromEntries((await walk(undefined, seatMapPath(eventId, ttId))).items.map((s) => [s.label, s.status]));

test('J5: seats bought with a code, a fee and tax; the seat map goes held then sold; check-in, attendees and export show the seat', opt, async () => {
  assert.equal(w.floor.seated, true);
  assert.equal(w.floor.quantity, 5, '"Its quantity is the number of seats."');
  assert.equal(w.ga.seated, false);
  const code = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: `seat-${uniq('s').slice(-6)}`, discount_type: 'amount', discount_value: 1000, ticket_type_ids: [w.floor.id] });
  const buyer = await person('buyer');
  // Orders match labels ignoring case; responses use the label as created.
  const made = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['a1', 'bal-3'] }, { ticket_type_id: w.ga.id, quantity: 1 }], { promo: code.code }), 201, 'seat order');
  const seatTax = taxOf(5000, 500, BPS);
  const gaTax = taxOf(2000, 0, BPS);
  const o = made.order;
  assert.deepEqual([o.subtotal_cents, o.discount_cents, o.fees_cents, o.tax_cents, o.total_cents], [14000, 2000, 1000, 2 * seatTax + gaTax, 12000 + 1000 + 2 * seatTax + gaTax]);
  let map = await statusOf(w.event.id, w.floor.id);
  assert.deepEqual(map, { A1: 'held', A2: 'available', A3: 'available', A4: 'available', 'BAL-3': 'held' });
  // "If any requested seat isn't available, nothing is held and the response is 409 seat_unavailable."
  const rival = await person('rival');
  expectErr(await order(rival.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['A2', 'A1'] }]), 409, 'seat_unavailable');
  assert.equal((await statusOf(w.event.id, w.floor.id)).A2, 'available', 'nothing held by the refused order');
  // "max_per_order counts seats."
  expectErr(await order(rival.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['A2', 'A3', 'A4', 'BAL-3'] }]), 400, 'max_per_order_exceeded', 'four seats over a maximum of 3');
  expectErr(await order(rival.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['A2', 'a2'] }]), 400, 'validation_error', 'the same seat twice');
  expectErr(await order(rival.token, w.event.id, [{ ticket_type_id: w.floor.id, quantity: 1 }]), 400, 'validation_error', 'quantity on a seated type');
  expectErr(await order(rival.token, w.event.id, [{ ticket_type_id: w.ga.id, seats: ['A2'] }]), 400, 'validation_error', 'seats on an unseated type');

  const paid = expectOk(await pay(buyer.token, o.id), 200, 'pay');
  map = await statusOf(w.event.id, w.floor.id);
  assert.deepEqual([map.A1, map['BAL-3']], ['sold', 'sold']);
  const seats = paid.tickets.map((t) => t.seat).sort((a, b) => String(a).localeCompare(String(b)));
  assert.deepEqual(seats, ['A1', 'BAL-3', null], 'unseated tickets have seat: null');
  const a1 = paid.tickets.find((t) => t.seat === 'A1');
  assert.deepEqual([a1.price_paid_cents, a1.fee_cents, a1.tax_cents], [5000, 500, seatTax]);
  const pub = expectOk(await api('GET', `/api/events/${w.event.id}`), 200);
  assert.equal(pub.ticket_types.find((t) => t.id === w.floor.id).remaining, 3, '"remaining is the number of available seats"');

  // "Transfers: a transferred ticket keeps its seat."
  const friend = await person('friend');
  const moved = expectOk(await transfer(buyer.token, a1.id, friend.email), 200, 'transfer seat A1').ticket;
  assert.equal(moved.seat, 'A1');
  const held = expectOk(await getTicket(friend.token, a1.id), 200).ticket;
  assert.deepEqual([held.seat, held.price_paid_cents, held.tax_cents], ['A1', 5000, seatTax]);
  // "Check-in, attendee lists and CSV exports show each ticket's seat."
  const inside = expectOk(await checkIn(w.owner.token, w.org.id, w.event.id, held.code), 200, 'check in A1');
  assert.equal(inside.ticket.seat, 'A1');
  const att = (await walk(w.owner.token, `${evPath(w.org.id, w.event.id)}/attendees`)).items;
  assert.equal(att.find((t) => t.id === a1.id).seat, 'A1');
  assert.equal(att.find((t) => t.id === a1.id).holder_email.toLowerCase(), friend.email);
  const csv = await exportCsv(w.owner.token, w.org.id, w.event.id);
  expectOk(csv.res, 200, 'export');
  assert.deepEqual(csv.header, ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at'], 'seat column after ticket_type');
  const rec = csv.records.find((r) => r.ticket_id === a1.id);
  assert.deepEqual([rec.seat, rec.email.toLowerCase(), rec.status], ['A1', friend.email, 'checked_in']);
  assert.equal(csv.records.find((r) => r.ticket_type === 'General Admission').seat, '');
});

test('J5: CSV import reports rows for a seated ticket type as errors and still imports the valid rows', opt, async () => {
  const before = expectOk(await api('GET', `/api/events/${w.event.id}`), 200).ticket_types.find((t) => t.id === w.floor.id).remaining;
  const winifred = email('winifred');
  const text = `email,name,ticket_type\n${email('hugo')},Hugo Marchetti,Floor\n${winifred},Winifred Osei,General Admission\n`;
  const res = expectOk(await importCsv(w.owner.token, w.org.id, w.event.id, text), 200, 'import');
  assert.equal(res.imported, 1);
  assert.deepEqual(res.errors.map((e) => e.row), [1], '"rows for a seated ticket type are invalid and reported in errors"');
  const after = expectOk(await api('GET', `/api/events/${w.event.id}`), 200).ticket_types.find((t) => t.id === w.floor.id).remaining;
  assert.equal(after, before, 'no seat taken');
  const att = (await walk(w.owner.token, `${evPath(w.org.id, w.event.id)}/attendees?q=${encodeURIComponent(winifred)}`)).items;
  assert.equal(att.length, 1);
  // "Tickets issued by CSV import cost nothing: price, fee and tax are all 0."
  assert.deepEqual([att[0].price_paid_cents, att[0].fee_cents, att[0].tax_cents, att[0].seat], [0, 0, 0, null]);
});

test('J5: two buyers after overlapping seats at once: each seat goes to exactly one, 20 rounds', opt, async () => {
  const buyers = await people(40, 'seat');
  for (let r = 0; r < 20; r += 1) {
    const [x, y, z] = [`R${3 * r + 1}`, `R${3 * r + 2}`, `R${3 * r + 3}`];
    const [a, b] = await Promise.all([
      order(buyers[2 * r].token, w.event.id, [{ ticket_type_id: w.raceType.id, seats: [x, y] }]),
      order(buyers[2 * r + 1].token, w.event.id, [{ ticket_type_id: w.raceType.id, seats: [y, z] }]),
    ]);
    // "each seat goes to at most one of them, and every request gets a normal response"
    const winners = [a, b].filter((q) => q.status === 201);
    assert.equal(winners.length, 1, `round ${r + 1}: one winner, got ${a.status} and ${b.status}`);
    expectErr([a, b].find((q) => q.status !== 201), 409, 'seat_unavailable', `round ${r + 1}`);
  }
  const map = await statusOf(w.event.id, w.raceType.id);
  for (let r = 0; r < 20; r += 1) {
    const s = [map[`R${3 * r + 1}`], map[`R${3 * r + 2}`], map[`R${3 * r + 3}`]];
    assert.equal(s[1], 'held', `round ${r + 1}: the shared seat is held once`);
    assert.equal(s.filter((x) => x === 'held').length, 2, `round ${r + 1}: the loser holds nothing`);
  }
  const pub = expectOk(await api('GET', `/api/events/${w.event.id}`), 200);
  assert.equal(pub.ticket_types.find((t) => t.id === w.raceType.id).remaining, 20);
});

test('J5: a refund and an order cancellation each free their seat; an unknown label is 400; a seat line counts its seats', opt, async () => {
  const buyer = await person('buyer');
  // Addendum B 3, "an unknown label ... returns 400 validation_error"
  expectErr(await order(buyer.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['Z99'] }]), 400, 'validation_error', 'unknown label');
  const held = expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['A3', 'A4'] }]), 201, 'hold A3 A4');
  // "Its quantity is the number of seats."
  assert.equal(held.order.items.find((i) => i.ticket_type_id === w.floor.id).quantity, 2);
  expectOk(await cancelOrder(buyer.token, held.order.id), 200, 'cancel the hold');
  let map = await statusOf(w.event.id, w.floor.id);
  assert.deepEqual([map.A3, map.A4], ['available', 'available'], '"Seats freed by ... cancellation are available again"');
  const paid = expectOk(await pay(buyer.token, expectOk(await order(buyer.token, w.event.id, [{ ticket_type_id: w.floor.id, seats: ['A3'] }]), 201).order.id), 200);
  const r = expectOk(await refund(w.owner.token, w.org.id, paid.order.id, [paid.tickets[0].id]), 201, 'refund A3');
  assert.equal(r.refund.amount_cents, 6000 + taxOf(6000, 500, BPS), 'price paid plus tax, no fee');
  map = await statusOf(w.event.id, w.floor.id);
  assert.equal(map.A3, 'available', '"Seats freed by a refund ... are available again" when nobody waits');
});
