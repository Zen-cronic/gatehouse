// Reserved seats: buying seats, the tickets they issue, and mixed orders (Addendum B, part 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { registerUser, payOrder } from '../helpers/fixtures.mjs';
import { seatedEvent, orderSeats, holdSeats, buySeats, seatStatus, labels, GOOD_CARD } from '../helpers/seats.mjs';

test('S-B1: a seated line sends `seats`; the order quantity is the seat count and the total is right', async () => {
  const w = await seatedEvent({ seats: labels(6), price_cents: 3000 });
  const buyer = await registerUser();
  const res = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2', 'A5']);
  assert.equal(res.status, 201, brief(res));
  const order = res.body.order;
  assert.equal(order.status, 'pending', brief(res));
  assert.equal(order.items.length, 1, brief(res));
  assert.equal(order.items[0].ticket_type_id, w.seated.id, brief(res));
  assert.equal(order.items[0].quantity, 3, brief(res));
  assert.equal(order.total_cents, 9000, brief(res));
});

test('S-B2: paying issues one ticket per seat, each with its `seat` label', async () => {
  const w = await seatedEvent({ seats: labels(6) });
  const buyer = await registerUser();
  const order = await holdSeats(buyer.token, w.event.id, w.seated.id, ['A3', 'A4']);
  const paid = await payOrder(buyer.token, order.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  const seats = paid.body.tickets.map((t) => t.seat).sort();
  assert.deepEqual(seats, ['A3', 'A4'], brief(paid));
  for (const t of paid.body.tickets) assert.equal(t.ticket_type_id, w.seated.id, brief(paid));
  const read = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
  assert.equal(read.status, 200, brief(read));
  assert.deepEqual(read.body.tickets.map((t) => t.seat).sort(), ['A3', 'A4'], brief(read));
});

test('S-B3: labels match ignoring case and responses use the label as created', async () => {
  const w = await seatedEvent({ seats: ['Box-a', 'bal-3', 'C9'] });
  const buyer = await registerUser();
  const { tickets } = await buySeats(buyer.token, w.event.id, w.seated.id, ['BOX-A', 'Bal-3', 'c9']);
  assert.deepEqual(tickets.map((t) => t.seat).sort(), ['Box-a', 'C9', 'bal-3'], 'ticket seats use the created labels');
  const mine = await api('GET', '/api/me/tickets?limit=100', { token: buyer.token });
  assert.equal(mine.status, 200, brief(mine));
  const seats = mine.body.items.filter((t) => t.event_id === w.event.id).map((t) => t.seat).sort();
  assert.deepEqual(seats, ['Box-a', 'C9', 'bal-3'], brief(mine));
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.deepEqual(map, { 'Box-a': 'sold', 'bal-3': 'sold', C9: 'sold' }, 'the map uses the created labels');
});

test('S-B4: a mixed order (seated line and unseated line) works; unseated tickets have seat: null', async () => {
  const w = await seatedEvent({ seats: labels(4), price_cents: 3000, unseated: true });
  const buyer = await registerUser();
  const res = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A2', 'A3'], {
    extraLines: [{ ticket_type_id: w.general.id, quantity: 3 }],
  });
  assert.equal(res.status, 201, brief(res));
  const byType = Object.fromEntries(res.body.order.items.map((i) => [i.ticket_type_id, i.quantity]));
  assert.equal(byType[w.seated.id], 2, brief(res));
  assert.equal(byType[w.general.id], 3, brief(res));
  assert.equal(res.body.order.total_cents, 2 * 3000 + 3 * 1000, brief(res));
  const paid = await payOrder(buyer.token, res.body.order.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  const tickets = paid.body.tickets;
  assert.equal(tickets.length, 5, brief(paid));
  const seated = tickets.filter((t) => t.ticket_type_id === w.seated.id).map((t) => t.seat).sort();
  assert.deepEqual(seated, ['A2', 'A3'], brief(paid));
  for (const t of tickets.filter((x) => x.ticket_type_id === w.general.id)) {
    assert.ok('seat' in t, `unseated ticket has a seat field: ${brief(paid)}`);
    assert.equal(t.seat, null, brief(paid));
  }
});

test('S-B5: tickets of an unseated-only order have seat: null', async () => {
  const w = await seatedEvent({ seats: labels(2), unseated: true });
  const buyer = await registerUser();
  const res = await api('POST', `/api/events/${w.event.id}/orders`, {
    token: buyer.token,
    body: { items: [{ ticket_type_id: w.general.id, quantity: 2 }] },
    headers: { 'Idempotency-Key': `k-${Date.now()}-${Math.random()}` },
  });
  assert.equal(res.status, 201, brief(res));
  const paid = await payOrder(buyer.token, res.body.order.id, GOOD_CARD);
  assert.equal(paid.status, 200, brief(paid));
  assert.equal(paid.body.tickets.length, 2, brief(paid));
  for (const t of paid.body.tickets) assert.equal(t.seat, null, brief(paid));
});

test('S-B6: two lines of one seated type with different seats are added together', async () => {
  const w = await seatedEvent({ seats: labels(5), price_cents: 2000 });
  const buyer = await registerUser();
  const res = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], {
    extraLines: [{ ticket_type_id: w.seated.id, seats: ['A4', 'A5'] }],
  });
  assert.equal(res.status, 201, brief(res));
  const qty = res.body.order.items.filter((i) => i.ticket_type_id === w.seated.id).reduce((a, i) => a + i.quantity, 0);
  assert.equal(qty, 3, brief(res));
  assert.equal(res.body.order.total_cents, 6000, brief(res));
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.deepEqual(map, { A1: 'held', A2: 'available', A3: 'available', A4: 'held', A5: 'held' }, brief(res));
});

test('S-B7: max_per_order counts seats: up to the limit is fine', async () => {
  const w = await seatedEvent({ seats: labels(5), max_per_order: 2 });
  const buyer = await registerUser();
  const res = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2']);
  assert.equal(res.status, 201, brief(res));
});

for (const [label, lines] of [
  ['three seats in one line', [['A1', 'A2', 'A3']]],
  ['two lines that add up to three seats', [['A1', 'A2'], ['A3']]],
]) {
  test(`S-B8: max_per_order counts seats: ${label} over a limit of 2 is 400 max_per_order_exceeded`, async () => {
    const w = await seatedEvent({ seats: labels(5), max_per_order: 2 });
    const buyer = await registerUser();
    const [first, ...rest] = lines;
    const res = await orderSeats(buyer.token, w.event.id, w.seated.id, first, {
      extraLines: rest.map((s) => ({ ticket_type_id: w.seated.id, seats: s })),
    });
    assert.equal(res.status, 400, brief(res));
    assert.equal(res.body?.error?.code, 'max_per_order_exceeded', brief(res));
    const map = await seatStatus(w.event.id, w.seated.id);
    assert.ok(Object.values(map).every((s) => s === 'available'), `nothing held after ${brief(res)}`);
  });
}

test('S-B9: a free seated order is paid at once and its seats are sold', async () => {
  const w = await seatedEvent({ seats: labels(3), price_cents: 0 });
  const buyer = await registerUser();
  const res = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A2']);
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.order.status, 'paid', brief(res));
  assert.deepEqual(res.body.tickets.map((t) => t.seat), ['A2'], brief(res));
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.equal(map.A2, 'sold', brief(res));
});
