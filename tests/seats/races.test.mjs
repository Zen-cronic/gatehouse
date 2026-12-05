// Reserved seats under concurrency (Addendum B, part 3): "A seat is never held or sold twice.
// When orders asking for overlapping seats arrive at the same moment, each seat goes to at
// most one of them, and every request gets a normal response, never a 500 or a timeout."
// Each scenario runs 10 rounds; every round uses a fresh seated ticket type.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { payOrder } from '../helpers/fixtures.mjs';
import { seatedEvent, createSeatedType, orderSeats, seatStatus, memberTicketType, registerMany, labels, GOOD_CARD } from '../helpers/seats.mjs';

const ROUNDS = 10;
const SLOW_MS = 5000;

let w;
let buyers;

before(async () => {
  w = await seatedEvent({ seats: labels(1) });
  buyers = await registerMany(100);
});

let round = 0;
async function freshType(seats) {
  round += 1;
  return createSeatedType(w.owner.token, w.org.id, w.event.id, seats, { name: `Round ${round}`, max_per_order: 10 });
}

// Sends every request at once and records how long each took.
async function timed(requests) {
  return Promise.all(
    requests.map(async (fn) => {
      const start = Date.now();
      const res = await fn();
      return { res, ms: Date.now() - start };
    }),
  );
}

function assertNormal(results) {
  for (const { res } of results) assert.ok(res.status < 500, `no 5xx: ${brief(res)}`);
}

for (let r = 1; r <= ROUNDS; r += 1) {
  test(`S-R1 round ${r}: 20 buyers ask for the same seat at once; exactly one gets it`, async () => {
    const tt = await freshType(['A1', 'A2']);
    const results = await timed(buyers.slice(0, 20).map((b) => () => orderSeats(b.token, w.event.id, tt.id, ['A1'])));
    assertNormal(results);
    for (const { res, ms } of results) assert.ok(ms < SLOW_MS, `answered within ${SLOW_MS} ms (took ${ms}): ${brief(res)}`);
    const won = results.filter(({ res }) => res.status === 201);
    assert.equal(won.length, 1, `exactly one 201; statuses ${results.map(({ res }) => res.status).join(',')}`);
    for (const { res } of results.filter(({ res: x }) => x.status !== 201)) {
      assert.equal(res.status, 409, brief(res));
      assert.equal(res.body?.error?.code, 'seat_unavailable', brief(res));
    }
    assert.deepEqual(await seatStatus(w.event.id, tt.id), { A1: 'held', A2: 'available' }, 'the map after the race');
  });
}

const SETS = [['A1', 'A2'], ['A2', 'A3'], ['A3', 'A1']];

for (let r = 1; r <= ROUNDS; r += 1) {
  test(`S-R2 round ${r}: overlapping sets at once; one order wins and no loser holds part of its set`, async () => {
    const tt = await freshType(['A1', 'A2', 'A3']);
    const crowd = buyers.slice(20, 26);
    const results = await timed(crowd.map((b, i) => () => orderSeats(b.token, w.event.id, tt.id, SETS[i % 3])));
    assertNormal(results);
    const won = results.map((x, i) => ({ ...x, set: SETS[i % 3] })).filter(({ res }) => res.status === 201);
    assert.equal(won.length, 1, `every pair of sets overlaps, so exactly one wins; statuses ${results.map(({ res }) => res.status).join(',')}`);
    for (const { res } of results.filter(({ res: x }) => x.status !== 201)) {
      assert.equal(res.status, 409, brief(res));
      assert.equal(res.body?.error?.code, 'seat_unavailable', brief(res));
    }
    const map = await seatStatus(w.event.id, tt.id);
    const held = Object.keys(map).filter((k) => map[k] === 'held').sort();
    assert.deepEqual(held, [...won[0].set].sort(), 'only the winner\'s two seats are held');
    const free = Object.keys(map).find((k) => map[k] === 'available');
    const last = await orderSeats(buyers[26].token, w.event.id, tt.id, [free]);
    assert.equal(last.status, 201, `the seat no winner asked for is still buyable: ${brief(last)}`);
    const tt2 = await memberTicketType(w.owner.token, w.org.id, w.event.id, tt.id);
    assert.equal(tt2.remaining, 0, 'remaining after all three seats are held');
  });
}

for (let r = 1; r <= ROUNDS; r += 1) {
  test(`S-R3 round ${r}: 100 buyers, one random seat each, on 50 seats; every seat sold at most once`, async () => {
    const seats = labels(50, 'S');
    const tt = await freshType(seats);
    const picks = buyers.map(() => seats[Math.floor(Math.random() * seats.length)]);
    const results = await timed(buyers.map((b, i) => () => orderSeats(b.token, w.event.id, tt.id, [picks[i]])));
    assertNormal(results);
    const winners = [];
    for (let i = 0; i < results.length; i += 1) {
      const { res } = results[i];
      if (res.status === 201) winners.push({ buyer: buyers[i], seat: picks[i], order: res.body.order });
      else {
        assert.equal(res.status, 409, brief(res));
        assert.equal(res.body?.error?.code, 'seat_unavailable', brief(res));
      }
    }
    const wonSeats = winners.map((x) => x.seat);
    assert.equal(new Set(wonSeats).size, wonSeats.length, 'no seat went to two orders');
    assert.equal(wonSeats.length, new Set(picks).size, 'every seat somebody asked for went to exactly one order');
    const paid = await Promise.all(winners.map((x) => payOrder(x.buyer.token, x.order.id, GOOD_CARD)));
    for (const p of paid) assert.equal(p.status, 200, brief(p));
    const ticketSeats = paid.flatMap((p) => p.body.tickets.map((t) => t.seat));
    assert.equal(new Set(ticketSeats).size, ticketSeats.length, 'no seat on two tickets');
    assert.deepEqual([...ticketSeats].sort(), [...wonSeats].sort(), 'each winner\'s ticket has the seat it asked for');
    const map = await seatStatus(w.event.id, tt.id);
    const sold = Object.keys(map).filter((k) => map[k] === 'sold').sort();
    assert.deepEqual(sold, [...ticketSeats].sort(), 'the map\'s sold seats are exactly the tickets\' seats');
    assert.ok(Object.keys(map).filter((k) => map[k] !== 'sold').every((k) => map[k] === 'available'), 'every other seat is available');
    const tt2 = await memberTicketType(w.owner.token, w.org.id, w.event.id, tt.id);
    assert.equal(tt2.remaining, 50 - ticketSeats.length, 'remaining agrees with the map');
  });
}
