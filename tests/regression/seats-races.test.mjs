// Reserved seats under races (Addendum B, part 3): "a seat is never held or
// sold twice ... every request gets a normal response, never a 500 or a
// timeout". Each buyer gets an answer in well under a second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import { createSeatedType, draftEvent, labels, orderSeats, postOrder, registerMany, seatedEvent, seatStatus } from '../helpers/seats.mjs';

const ROUNDS = 5;
const SLOW_MS = 1000;

// Sends every request at the same moment and times each one.
async function together(calls) {
  return Promise.all(
    calls.map(async (call) => {
      const started = performance.now();
      const res = await call();
      return { res, ms: performance.now() - started };
    }),
  );
}

function assertNormal(results) {
  for (const { res, ms } of results) {
    assert.ok(res.status === 201 || res.status === 409, `a normal answer: ${brief(res)}`);
    if (res.status === 409) assert.equal(res.body?.error?.code, 'seat_unavailable', brief(res));
    assert.ok(ms < SLOW_MS, `answered in ${Math.round(ms)} ms, well under a second`);
  }
}

async function publicRemaining(eventId, ttId) {
  const res = await api('GET', `/api/events/${eventId}`);
  assert.equal(res.status, 200, brief(res));
  return res.body.ticket_types.find((t) => t.id === ttId).remaining;
}

test('20 buyers on one seat: one order, 19 seat_unavailable, every answer fast', async () => {
  const buyers = await registerMany(20);
  for (let round = 0; round < ROUNDS; round += 1) {
    const w = await seatedEvent({ seats: labels(3) });
    const results = await together(buyers.map((b) => () => orderSeats(b.token, w.event.id, w.seated.id, ['A2'])));
    assertNormal(results);
    assert.equal(results.filter((r) => r.res.status === 201).length, 1, 'exactly one buyer gets the seat');
    assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'held', A3: 'available' });
    assert.equal(await publicRemaining(w.event.id, w.seated.id), 2, 'remaining equals the available seats');
  }
});

test('three buyers on overlapping pairs: one order, nothing half held, every answer fast', async () => {
  const buyers = await registerMany(3);
  const pairs = [['A1', 'A2'], ['A2', 'A3'], ['A3', 'A1']];
  for (let round = 0; round < ROUNDS; round += 1) {
    const w = await seatedEvent({ seats: labels(3) });
    const results = await together(buyers.map((b, i) => () => orderSeats(b.token, w.event.id, w.seated.id, pairs[i])));
    assertNormal(results);
    const won = results.map((r, i) => (r.res.status === 201 ? i : -1)).filter((i) => i >= 0);
    assert.equal(won.length, 1, 'any two pairs share a seat, so exactly one order is made');
    const map = await seatStatus(w.event.id, w.seated.id);
    const held = Object.keys(map).filter((label) => map[label] === 'held').sort();
    assert.deepEqual(held, [...pairs[won[0]]].sort(), 'the seats held are the winner\'s pair and nothing else');
    assert.equal(await publicRemaining(w.event.id, w.seated.id), 1);
  }
});

test('orders naming two seated types in opposite line order never block each other', async () => {
  const base = await draftEvent();
  const stalls = await createSeatedType(base.owner.token, base.org.id, base.event.id, labels(4, 'S'), { name: 'Stalls' });
  const circle = await createSeatedType(base.owner.token, base.org.id, base.event.id, labels(4, 'C'), { name: 'Circle' });
  const general = await createTicketType(base.owner.token, base.org.id, base.event.id, { name: 'General Admission', quantity: 100 });
  await publishEvent(base.owner.token, base.org.id, base.event.id);
  const buyers = await registerMany(16);
  const results = await together(
    buyers.map((b, i) => () => {
      const seat = (i % 4) + 1;
      const lines = [
        { ticket_type_id: stalls.id, seats: [`S${seat}`] },
        { ticket_type_id: general.id, quantity: 1 },
        { ticket_type_id: circle.id, seats: [`C${seat}`] },
      ];
      return postOrder(b.token, base.event.id, { items: i % 2 === 0 ? lines : lines.reverse() });
    }),
  );
  assertNormal(results);
  assert.equal(results.filter((r) => r.res.status === 201).length, 4, 'one order per seat pair');
  const map = await seatStatus(base.event.id, stalls.id);
  assert.ok(Object.values(map).every((s) => s === 'held'), 'every stalls seat is held once');
  // An unseated line of a refused order holds nothing.
  const detail = await api('GET', `/api/events/${base.event.id}`);
  assert.equal(detail.body.ticket_types.find((t) => t.id === general.id).remaining, 96);
});

test('40 buyers choosing among 10 seats: each seat goes to one order, the map and remaining agree', async () => {
  const w = await seatedEvent({ seats: labels(10), max_per_order: 3 });
  const buyers = await registerMany(40);
  const pick = (i) => [`A${(i % 10) + 1}`, `A${((i * 3 + 1) % 10) + 1}`].filter((s, n, all) => all.indexOf(s) === n);
  const results = await together(buyers.map((b, i) => () => orderSeats(b.token, w.event.id, w.seated.id, pick(i))));
  assertNormal(results);
  const heldByOrders = results.filter((r) => r.res.status === 201).flatMap((r) => r.res.body.order.items[0].seats);
  assert.equal(new Set(heldByOrders).size, heldByOrders.length, 'no seat is in two orders');
  const map = await seatStatus(w.event.id, w.seated.id);
  const held = Object.keys(map).filter((label) => map[label] === 'held').sort();
  assert.deepEqual(held, [...heldByOrders].sort(), 'the seat map equals the orders');
  assert.equal(await publicRemaining(w.event.id, w.seated.id), 10 - held.length);
});
