// Reserved seats: a seat held by a lapsed order is available at once (D29),
// to the waitlist first. Skips unless the stack runs with a short hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { joinWaitlist, ordersFor } from '../helpers/refunds.mjs';
import { holdSeats, labels, orderSeats, seatedEvent, seatStatus } from '../helpers/seats.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(HOLD >= 1 && HOLD <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';
const afterHold = () => new Promise((resolve) => setTimeout(resolve, (HOLD + 1) * 1000 + 200));

test('a lapsed hold frees its seats: the map, remaining and a new order agree', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [slow, quick] = await Promise.all([registerUser(), registerUser()]);
  const lapsed = await holdSeats(slow.token, w.event.id, w.seated.id, ['A1', 'A2']);
  await afterHold();
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'available', A3: 'available' });
  const detail = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(detail.body.ticket_types.find((t) => t.id === w.seated.id).remaining, 3);
  const res = await orderSeats(quick.token, w.event.id, w.seated.id, ['A2', 'A3']);
  assert.equal(res.status, 201, brief(res));
  const read = await api('GET', `/api/orders/${lapsed.id}`, { token: slow.token });
  assert.equal(read.body.order.status, 'expired');
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'held', A3: 'held' });
});

test('many buyers order the seats of a hold the moment it lapses: one order per seat, all answers normal', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const slow = await registerUser();
  await holdSeats(slow.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const buyers = await Promise.all(Array.from({ length: 12 }, () => registerUser()));
  await afterHold();
  const results = await Promise.all(buyers.map((b, i) => orderSeats(b.token, w.event.id, w.seated.id, [i % 2 === 0 ? 'A1' : 'A2'])));
  for (const res of results) assert.ok(res.status === 201 || (res.status === 409 && res.body?.error?.code === 'seat_unavailable'), brief(res));
  assert.equal(results.filter((r) => r.status === 201).length, 2, 'one order per seat');
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'held', A2: 'held' });
});

test('a lapsed hold with someone waiting: the seat becomes their pending order', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(1) });
  const [slow, waiter, walkIn] = await Promise.all([registerUser(), registerUser(), registerUser()]);
  await holdSeats(slow.token, w.event.id, w.seated.id, ['A1']);
  assert.equal((await joinWaitlist(waiter.token, w.event.id, w.seated.id)).status, 201);
  await afterHold();
  const res = await orderSeats(walkIn.token, w.event.id, w.seated.id, ['A1']);
  assert.equal(res.status, 409, brief(res));
  assert.equal(res.body?.error?.code, 'seat_unavailable', brief(res));
  const promoted = await ordersFor(waiter.token, w.event.id, 'pending');
  assert.equal(promoted.length, 1);
  assert.deepEqual(promoted[0].items[0].seats, ['A1']);
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'held' });
});
