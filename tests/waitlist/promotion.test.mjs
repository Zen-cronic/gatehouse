// Waitlist: promotion when stock is released by a cancel, a refund or a quantity raise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, buyTickets, payOrder, setupPublishedEvent, localTime } from '../helpers/fixtures.mjs';
import {
  refund,
  getOrder,
  joinWaitlist,
  waitlistMe,
  patchTicketType,
  remaining,
  ordersFor,
  eventually,
  ledgerAll,
  soldOutSetup,
  assertSummary,
} from '../helpers/refunds.mjs';

async function queue(t, n) {
  const people = [];
  for (let i = 0; i < n; i++) {
    const u = await registerUser();
    const r = await joinWaitlist(u.token, t.event.id, t.ticketType.id);
    assert.equal(r.status, 201, r.text);
    people.push(u);
  }
  return people;
}

const cancelOrder = (token, orderId) => api('POST', `/api/orders/${orderId}/cancel`, { token });

// Waits for the user's promoted order on this event and returns it.
async function promotedOrder(u, t, status = 'pending') {
  const found = await eventually(async () => (await ordersFor(u.token, t.event.id, status))[0]);
  assert.ok(found, `promoted ${status} order exists`);
  return found;
}

function assertOneTicketOrder(order, t, price) {
  assert.equal(order.event_id, t.event.id);
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0].ticket_type_id, t.ticketType.id);
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.items[0].unit_price_cents, price);
  assert.equal(order.total_cents, price);
}

test('R-WP1: cancelling a hold promotes the first in line to a pending order for 1 ticket', async () => {
  const t = await soldOutSetup({ quantity: 1, price_cents: 2500 });
  const [first, second] = await queue(t, 2);
  const c = await cancelOrder(t.holder.token, t.holdOrder.id);
  assert.equal(c.status, 200, c.text);
  const order = await promotedOrder(first, t);
  assertOneTicketOrder(order, t, 2500);
  assert.equal(order.user_id, first.user.id);
  assert.ok(order.expires_at, 'a promoted order holds its ticket until expires_at');
  assert.ok(new Date(order.expires_at) > new Date(), 'expires_at is in the future');
  expectError(await waitlistMe(first.token, t.event.id, t.ticketType.id), 404, 'not_found');
  const pos = await waitlistMe(second.token, t.event.id, t.ticketType.id);
  assert.equal(pos.status, 200, pos.text);
  assert.deepEqual(pos.body, { position: 1 });
  assert.equal(await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id), 0, 'the released unit is held, not on sale');
  assert.equal((await ordersFor(second.token, t.event.id)).length, 0, 'only one person promoted per unit');
});

test('R-WP2: the promoted user can pay the order and gets one ticket', async () => {
  const t = await soldOutSetup({ quantity: 1, price_cents: 1200 });
  const [first] = await queue(t, 1);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  const order = await promotedOrder(first, t);
  const paid = await payOrder(first.token, order.id);
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.order.status, 'paid');
  assert.equal(paid.body.tickets.length, 1);
  const { summary } = await ledgerAll(t.owner.token, t.org.id);
  assert.equal(summary.gross_cents, 1200);
});

test('R-WP3: a refund releases stock to the waitlist first', async () => {
  const t = await setupPublishedEvent({ quantity: 2, price_cents: 3100 });
  const buyer = await registerUser();
  const bought = await buyTickets(buyer.token, t.event.id, t.ticketType.id, 2);
  const [first] = await queue(t, 1);
  const r = await refund(t.owner.token, t.org.id, bought.order.id, [bought.tickets[0].id]);
  assert.equal(r.status, 201, r.text);
  const order = await promotedOrder(first, t);
  assertOneTicketOrder(order, t, 3100);
  assert.equal(await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id), 0);
});

test('R-WP4: each released unit promotes one person', async () => {
  const t = await soldOutSetup({ quantity: 2 });
  const [a, b, c] = await queue(t, 3);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  await promotedOrder(a, t);
  await promotedOrder(b, t);
  assert.equal((await ordersFor(c.token, t.event.id)).length, 0);
  const pos = await waitlistMe(c.token, t.event.id, t.ticketType.id);
  assert.deepEqual(pos.body, { position: 1 });
  assert.equal(await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id), 0);
});

test('R-WP5: released stock goes back on sale only once the waitlist is empty', async () => {
  const t = await soldOutSetup({ quantity: 3 });
  const [a] = await queue(t, 1);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  await promotedOrder(a, t);
  assert.equal(await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id), 2);
});

test('R-WP6 D34: a promoted order is priced at the current price', async () => {
  const t = await soldOutSetup({ quantity: 1, price_cents: 2000 });
  const [a] = await queue(t, 1);
  const p = await patchTicketType(t.owner.token, t.org.id, t.event.id, t.ticketType.id, { price_cents: 2750 });
  assert.equal(p.status, 200, p.text);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  const order = await promotedOrder(a, t);
  assertOneTicketOrder(order, t, 2750);
});

test('R-WP7 D34: raising the quantity serves the waitlist first', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const [a, b] = await queue(t, 2);
  const p = await patchTicketType(t.owner.token, t.org.id, t.event.id, t.ticketType.id, { quantity: 3 });
  assert.equal(p.status, 200, p.text);
  await promotedOrder(a, t);
  await promotedOrder(b, t);
  assert.equal(await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id), 0);
  assert.equal(p.body.ticket_type.quantity, 3);
});

test('R-WP8 D24 D32: a refunded free ticket promotes the first in line to a paid order with its ticket', async () => {
  const t = await setupPublishedEvent({ quantity: 1, price_cents: 0 });
  const guest = await registerUser();
  const free = await buyTickets(guest.token, t.event.id, t.ticketType.id, 1);
  assert.equal(free.order.status, 'paid', 'a free order is created paid');
  const [a, b] = await queue(t, 2);
  const r = await refund(t.owner.token, t.org.id, free.order.id, [free.tickets[0].id]);
  assert.equal(r.status, 201, r.text);
  const order = await promotedOrder(a, t, 'paid');
  assertOneTicketOrder(order, t, 0);
  assert.equal(order.expires_at, null, 'D24: a free order holds nothing');
  const full = await getOrder(a.token, order.id);
  assert.equal(full.body.tickets.length, 1);
  assert.equal(full.body.tickets[0].status, 'valid');
  expectError(await waitlistMe(a.token, t.event.id, t.ticketType.id), 404, 'not_found');
  assert.deepEqual((await waitlistMe(b.token, t.event.id, t.ticketType.id)).body, { position: 1 });
  assert.equal((await ordersFor(b.token, t.event.id)).length, 0, 'one unit promotes one person');
  const { items, summary } = await ledgerAll(t.owner.token, t.org.id);
  assert.equal(items.filter((e) => e.type === 'payment').length, 0, 'free orders write no payment entry');
  assert.deepEqual(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents), [0], 'D32: the refund call writes one entry of 0');
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});

test('R-WP8a: cancelling a paid free order returns 409 invalid_order_state and frees nothing', async () => {
  const t = await setupPublishedEvent({ quantity: 1, price_cents: 0 });
  const guest = await registerUser();
  const free = await buyTickets(guest.token, t.event.id, t.ticketType.id, 1);
  const [a] = await queue(t, 1);
  expectError(await cancelOrder(guest.token, free.order.id), 409, 'invalid_order_state');
  assert.equal((await getOrder(guest.token, free.order.id)).body.order.status, 'paid');
  assert.equal((await ordersFor(a.token, t.event.id)).length, 0);
  assert.deepEqual((await waitlistMe(a.token, t.event.id, t.ticketType.id)).body, { position: 1 });
});

test('R-WP9: when a promoted order is cancelled, the next person is promoted', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const [a, b] = await queue(t, 2);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  const order = await promotedOrder(a, t);
  assert.equal((await cancelOrder(a.token, order.id)).status, 200);
  const next = await promotedOrder(b, t);
  assertOneTicketOrder(next, t, t.ticketType.price_cents);
  expectError(await waitlistMe(a.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WP10 D34: a release after the ticket type\'s sales_end still promotes, while the event has not started', async () => {
  const t = await soldOutSetup({ quantity: 1, price_cents: 1800 });
  const [a, b] = await queue(t, 2);
  const closeAt = new Date(Date.now() - 60_000).toISOString();
  const p = await patchTicketType(t.owner.token, t.org.id, t.event.id, t.ticketType.id, { sales_end: closeAt });
  assert.equal(p.status, 200, p.text);
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  const order = await promotedOrder(a, t);
  assertOneTicketOrder(order, t, 1800);
  expectError(await waitlistMe(a.token, t.event.id, t.ticketType.id), 404, 'not_found');
  assert.deepEqual((await waitlistMe(b.token, t.event.id, t.ticketType.id)).body, { position: 1 });
});

test('R-WP11 D34: once the event has started, a release promotes nobody', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const [a] = await queue(t, 1);
  // Move the event's start into the past (D17 allows editing an event after it starts).
  const ev = await api('PATCH', `/api/orgs/${t.org.id}/events/${t.event.id}`, {
    token: t.owner.token,
    body: { starts_at_local: localTime(-1, 10), ends_at_local: localTime(5, 10) },
  });
  assert.equal(ev.status, 200, ev.text);
  assert.ok(new Date(ev.body.event.starts_at) < new Date(), 'the event has started');
  assert.equal((await cancelOrder(t.holder.token, t.holdOrder.id)).status, 200);
  assert.equal((await ordersFor(a.token, t.event.id)).length, 0);
});
