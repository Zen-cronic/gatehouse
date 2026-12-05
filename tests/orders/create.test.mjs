// Creating an order: the happy path, holds, `remaining`, free orders and
// prices fixed at order time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import {
  shop, addTicketType, postOrder, pay, getOrder, remainingOf, assertOrderShape,
  assertTicketShape, TS_RE, GOOD_CARD,
} from '../helpers/orders.mjs';

test('creates a pending order that returns {order, tickets} with 201', async () => {
  const w = await shop({ quantity: 10, price_cents: 2500 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 2 }],
  });
  assert.equal(res.status, 201, res.text);
  assert.ok(res.body.order, 'has order');
  assert.ok(Array.isArray(res.body.tickets), 'has tickets array');
  const o = res.body.order;
  assertOrderShape(o);
  assert.equal(o.status, 'pending');
  assert.equal(o.event_id, w.event.id);
  assert.equal(o.user_id, w.buyer.user.id);
  assert.equal(o.total_cents, 5000);
  assert.equal(o.card_last4, null);
});

test('D24: a pending order has no tickets yet', async () => {
  const w = await shop();
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 3 }],
  });
  assert.equal(res.status, 201, res.text);
  assert.deepEqual(res.body.tickets, []);
});

test('a successful order returns expires_at in the future, as UTC with Z', async () => {
  const w = await shop();
  const before = Date.now();
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }],
  });
  assert.equal(res.status, 201, res.text);
  const exp = res.body.order.expires_at;
  assert.match(exp, TS_RE);
  assert.ok(Date.parse(exp) > before - 1000, 'expires_at is after the order was made');
  const hold = Number(process.env.ORDER_HOLD_SECONDS || 600);
  const drift = Math.abs(Date.parse(exp) - (before + hold * 1000));
  assert.ok(drift < 5000, `expires_at is about ORDER_HOLD_SECONDS ahead (off by ${drift} ms)`);
});

test('the order total sums lines across ticket types, each item keeps its unit price', async () => {
  const w = await shop({ price_cents: 2500 });
  const cheap = await addTicketType(w, { name: 'Balcony', price_cents: 1000, quantity: 10 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [
      { ticket_type_id: w.ticketType.id, quantity: 2 },
      { ticket_type_id: cheap.id, quantity: 3 },
    ],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.order.total_cents, 2 * 2500 + 3 * 1000);
  const byType = Object.fromEntries(res.body.order.items.map((i) => [i.ticket_type_id, i]));
  assert.equal(byType[w.ticketType.id].unit_price_cents, 2500);
  assert.equal(byType[cheap.id].unit_price_cents, 1000);
});

test('remaining goes down by the quantity held', async () => {
  const w = await shop({ quantity: 10 });
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 10);
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 3 }],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 7);
});

test('lines for the same ticket type are added together', async () => {
  const w = await shop({ quantity: 10 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [
      { ticket_type_id: w.ticketType.id, quantity: 3 },
      { ticket_type_id: w.ticketType.id, quantity: 4 },
    ],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.order.total_cents, 7 * w.ticketType.price_cents);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 3);
});

test('ordering exactly the remaining stock succeeds, one more is sold_out', async () => {
  const w = await shop({ quantity: 3 });
  const ok = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 3 }],
  });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 0);
  const more = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }],
  });
  expectError(more, 409, 'sold_out');
});

test('ordering exactly max_per_order succeeds', async () => {
  const w = await shop({ quantity: 20, max_per_order: 4 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 4 }],
  });
  assert.equal(res.status, 201, res.text);
});

test('D24: a free order is created paid, with its tickets and expires_at null', async () => {
  const w = await shop({ price_cents: 0, quantity: 10 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 2 }],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.order.status, 'paid');
  assert.equal(res.body.order.total_cents, 0);
  assert.equal(res.body.order.expires_at, null);
  assert.equal(res.body.tickets.length, 2);
  for (const t of res.body.tickets) {
    assertTicketShape(t);
    assert.equal(t.status, 'valid');
    assert.equal(t.holder_email, w.buyer.email.toLowerCase());
    assert.equal(t.order_id, res.body.order.id);
  }
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
});

test('a free order cannot be paid again', async () => {
  const w = await shop({ price_cents: 0 });
  const res = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }],
  });
  assert.equal(res.status, 201, res.text);
  const again = await pay(w.buyer.token, res.body.order.id, { card_number: GOOD_CARD });
  expectError(again, 409, 'invalid_order_state');
});

test('D27: a price change after ordering does not change the order or its tickets', async () => {
  const w = await shop({ price_cents: 2500 });
  const created = await postOrder(w.buyer.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 2 }],
  });
  assert.equal(created.status, 201, created.text);
  const orderId = created.body.order.id;
  const patch = await api(
    'PATCH',
    `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`,
    { token: w.owner.token, body: { price_cents: 9900 } },
  );
  assert.equal(patch.status, 200, patch.text);
  const read = await getOrder(w.buyer.token, orderId);
  assert.equal(read.status, 200, read.text);
  assert.equal(read.body.order.total_cents, 5000);
  assert.equal(read.body.order.items[0].unit_price_cents, 2500);
  const paid = await pay(w.buyer.token, orderId, { card_number: GOOD_CARD });
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.order.total_cents, 5000);
  for (const t of paid.body.tickets) assert.equal(t.price_cents, 2500);
});

test('the org owner may buy and pay for tickets to their own event', async () => {
  const w = await shop();
  const res = await postOrder(w.owner.token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }],
  });
  assert.equal(res.status, 201, res.text);
  const paid = await pay(w.owner.token, res.body.order.id, { card_number: GOOD_CARD });
  assert.equal(paid.status, 200, paid.text);
});
