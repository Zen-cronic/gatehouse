// Reserved seats: holds that expire (Addendum B, part 3). Runs only when
// ORDER_HOLD_SECONDS is between 1 and 5 and the stack was started with the same value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, payOrder } from '../helpers/fixtures.mjs';
import { seatedEvent, holdSeats, orderSeats, seatStatus, myOrdersFor, eventually, labels, GOOD_CARD } from '../helpers/seats.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(HOLD >= 1 && HOLD <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';
const WAIT_MS = (HOLD + 4) * 1000;

const waitlist = (token, w) => api('POST', `/api/events/${w.event.id}/ticket-types/${w.seated.id}/waitlist`, { token });

test('S-X1: an expired hold makes its seats available and buyable again', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [a, b] = await Promise.all([registerUser(), registerUser()]);
  const order = await holdSeats(a.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const freed = await eventually(async () => {
    const m = await seatStatus(w.event.id, w.seated.id);
    return m.A1 === 'available' && m.A2 === 'available';
  }, WAIT_MS, 200);
  assert.ok(freed, 'both seats are available after the hold expired');
  const read = await api('GET', `/api/orders/${order.id}`, { token: a.token });
  assert.equal(read.body?.order?.status, 'expired', brief(read));
  expectError(await payOrder(a.token, order.id, GOOD_CARD), 409, 'invalid_order_state');
  const again = await orderSeats(b.token, w.event.id, w.seated.id, ['A2']);
  assert.equal(again.status, 201, brief(again));
});

test('S-X2: a seat freed by expiry goes to the first in line and shows held', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(1) });
  const [holder, first] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(holder.token, w.event.id, w.seated.id, ['A1']);
  assert.equal((await waitlist(first.token, w)).status, 201);
  const promoted = await eventually(async () => (await myOrdersFor(first.token, w.event.id, 'pending'))[0], WAIT_MS, 200);
  assert.ok(promoted, 'the first in line got a pending order');
  assert.equal(promoted.items[0].quantity, 1);
  assert.equal((await seatStatus(w.event.id, w.seated.id)).A1, 'held', 'the seat is held for the promoted order');
  const paid = await payOrder(first.token, promoted.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  assert.deepEqual(paid.body.tickets.map((t) => t.seat), ['A1'], brief(paid));
});

test('S-X3: a promoted seat order that expires with nobody left in line frees the seat', { skip }, async () => {
  const w = await seatedEvent({ seats: labels(1) });
  const [holder, first] = await Promise.all([registerUser(), registerUser()]);
  await holdSeats(holder.token, w.event.id, w.seated.id, ['A1']);
  assert.equal((await waitlist(first.token, w)).status, 201);
  const promoted = await eventually(async () => (await myOrdersFor(first.token, w.event.id, 'pending'))[0], WAIT_MS, 200);
  assert.ok(promoted, 'the first in line got a pending order');
  const back = await eventually(async () => (await seatStatus(w.event.id, w.seated.id)).A1 === 'available', WAIT_MS, 200);
  assert.ok(back, 'the seat is available again');
});
