// Reserved seats: what frees a seat, and who gets it (Addendum B, part 3):
// "Seats freed by a refund, expiry or cancellation are available again,
// unless the waitlist takes them first" and "A freed seat goes to the first
// person in line, as a pending order for that seat."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { payOrder, registerUser } from '../helpers/fixtures.mjs';
import { cancelEvent, joinWaitlist, ordersFor, refund } from '../helpers/refunds.mjs';
import { buySeats, GOOD_CARD, holdSeats, labels, memberTicketType, orderSeats, seatedEvent, seatMap, seatStatus } from '../helpers/seats.mjs';

const cancelOrder = (token, orderId) => api('POST', `/api/orders/${orderId}/cancel`, { token });

test('cancelling a pending order frees its seats and remaining goes back', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const order = await holdSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A3']);
  assert.equal((await cancelOrder(buyer.token, order.id)).status, 200);
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'available', A2: 'available', A3: 'available' });
  assert.equal((await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 3);
  const other = await registerUser();
  assert.equal((await orderSeats(other.token, w.event.id, w.seated.id, ['A1'])).status, 201);
});

test('a refund frees the refunded ticket\'s seat only', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const { order, tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const a2 = tickets.find((t) => t.seat === 'A2');
  const res = await refund(w.owner.token, w.org.id, order.id, [a2.id]);
  assert.equal(res.status, 201, brief(res));
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'sold', A2: 'available', A3: 'available' });
  assert.equal((await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 2);
  // The void ticket still says which seat it was for; the seat can be sold again.
  const read = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(read.body.tickets.find((t) => t.id === a2.id).seat, 'A2');
  const next = await registerUser();
  const again = await buySeats(next.token, w.event.id, w.seated.id, ['A2']);
  assert.deepEqual(again.tickets.map((t) => t.seat), ['A2']);
});

test('joining the waitlist of a seated type needs every seat taken', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const buyer = await registerUser();
  await holdSeats(buyer.token, w.event.id, w.seated.id, ['A1']);
  const waiter = await registerUser();
  expectError(await joinWaitlist(waiter.token, w.event.id, w.seated.id), 409, 'not_sold_out');
  await holdSeats(buyer.token, w.event.id, w.seated.id, ['A2']);
  assert.equal((await joinWaitlist(waiter.token, w.event.id, w.seated.id)).status, 201);
});

test('a refunded seat goes to the first person in line as a pending order for that seat', async () => {
  const w = await seatedEvent({ seats: labels(2) });
  const buyer = await registerUser();
  const { order, tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2']);
  const [first, second, walkIn] = await Promise.all([registerUser(), registerUser(), registerUser()]);
  assert.equal((await joinWaitlist(first.token, w.event.id, w.seated.id)).status, 201);
  assert.equal((await joinWaitlist(second.token, w.event.id, w.seated.id)).status, 201);
  const a2 = tickets.find((t) => t.seat === 'A2');
  assert.equal((await refund(w.owner.token, w.org.id, order.id, [a2.id])).status, 201);

  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'sold', A2: 'held' }, 'the freed seat is held for the waitlist');
  const promoted = await ordersFor(first.token, w.event.id, 'pending');
  assert.equal(promoted.length, 1, 'the first in line has a pending order');
  assert.equal(promoted[0].items[0].quantity, 1);
  assert.deepEqual(promoted[0].items[0].seats, ['A2'], 'the order is for the freed seat');
  assert.equal((await ordersFor(second.token, w.event.id)).length, 0, 'the second in line still waits');
  expectError(await orderSeats(walkIn.token, w.event.id, w.seated.id, ['A2']), 409, 'seat_unavailable');

  const paid = await payOrder(first.token, promoted[0].id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  assert.deepEqual(paid.body.tickets.map((t) => t.seat), ['A2']);
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'sold', A2: 'sold' });
});

test('a cancelled hold with people waiting: seats go down the line in seat order', async () => {
  const w = await seatedEvent({ seats: labels(3), max_per_order: 3 });
  const buyer = await registerUser();
  const order = await holdSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2', 'A3']);
  const waiters = [await registerUser(), await registerUser()];
  for (const person of waiters) assert.equal((await joinWaitlist(person.token, w.event.id, w.seated.id)).status, 201);
  assert.equal((await cancelOrder(buyer.token, order.id)).status, 200);
  const got = [];
  for (const person of waiters) {
    const orders = await ordersFor(person.token, w.event.id, 'pending');
    assert.equal(orders.length, 1);
    got.push(orders[0].items[0].seats[0]);
  }
  assert.deepEqual(got, ['A1', 'A2'], 'first in line gets the first freed seat');
  assert.deepEqual(await seatStatus(w.event.id, w.seated.id), { A1: 'held', A2: 'held', A3: 'available' });
  assert.equal((await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 1);
});

test('cancelling the event voids seated tickets, closes held orders and hides the map', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const [payer, holder] = await Promise.all([registerUser(), registerUser()]);
  const bought = await buySeats(payer.token, w.event.id, w.seated.id, ['A1']);
  const pending = await holdSeats(holder.token, w.event.id, w.seated.id, ['A2']);
  assert.equal((await cancelEvent(w.owner.token, w.org.id, w.event.id)).status, 200);
  expectError(await seatMap(w.event.id, w.seated.id), 404, 'not_found');
  const paid = await api('GET', `/api/orders/${bought.order.id}`, { token: payer.token });
  assert.equal(paid.body.order.status, 'refunded');
  assert.equal(paid.body.tickets[0].status, 'void');
  assert.equal(paid.body.tickets[0].seat, 'A1');
  const held = await api('GET', `/api/orders/${pending.id}`, { token: holder.token });
  assert.equal(held.body.order.status, 'cancelled');
  assert.equal((await memberTicketType(w.owner.token, w.org.id, w.event.id, w.seated.id)).remaining, 3);
});
