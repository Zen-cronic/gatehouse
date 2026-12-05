// Regression (D31): an empty ticket_ids list and a repeated id are faults of
// the body's shape, so they are 400 validation_error whatever state the
// order is in. On an order that has tickets, a ticket that is not part of
// the order is 400 before the order's state too, and the state's 409 is
// reached only with the order's own tickets. An order that has no tickets at
// all (pending, cancelled) answers 409 invalid_order_state for any
// well-formed list (changed 2026-12-05, twice: first every 400 came before
// the state, then the order with no tickets was split off).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrder } from '../helpers/fixtures.mjs';
import { refund, getOrder, ledgerAll, paidOrderSetup } from '../helpers/refunds.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
let s;
const orders = {};

before(async () => {
  s = await paidOrderSetup({ quantity: 2, stock: 10 });
  const buyer = await registerUser();
  const line = [{ ticket_type_id: s.ticketType.id, quantity: 1 }];
  const pending = await createOrder(buyer.token, s.event.id, line);
  assert.equal(pending.status, 201, pending.text);
  orders.pending = pending.body.order;
  const other = await createOrder(buyer.token, s.event.id, line);
  assert.equal(other.status, 201, other.text);
  const cancelled = await api('POST', `/api/orders/${other.body.order.id}/cancel`, { token: buyer.token });
  assert.equal(cancelled.status, 200, cancelled.text);
  orders.cancelled = cancelled.body.order;
  orders.paid = s.order;
});

test('an empty list is 400 validation_error on a pending, a cancelled and a paid order', async () => {
  for (const [state, order] of Object.entries(orders)) {
    expectError(await refund(s.owner.token, s.org.id, order.id, []), 400, 'validation_error');
    assert.equal((await getOrder(s.owner.token, order.id)).body.order.status, state);
  }
});

test('an id named twice is 400 validation_error on a pending, a cancelled and a paid order', async () => {
  const tid = s.tickets[0].id;
  for (const order of Object.values(orders)) {
    expectError(await refund(s.owner.token, s.org.id, order.id, [tid, tid]), 400, 'validation_error');
    expectError(await refund(s.owner.token, s.org.id, order.id, [UNKNOWN, UNKNOWN]), 400, 'validation_error');
    expectError(await refund(s.owner.token, s.org.id, order.id, [tid, tid.toUpperCase()]), 400, 'validation_error');
  }
});

test('a ticket that is not part of the order is 409 invalid_order_state on a pending and a cancelled order, and 400 on a paid order', async () => {
  for (const order of [orders.pending, orders.cancelled]) {
    expectError(await refund(s.owner.token, s.org.id, order.id, [UNKNOWN]), 409, 'invalid_order_state');
    // A ticket of another order of the same event.
    expectError(await refund(s.owner.token, s.org.id, order.id, [s.tickets[0].id]), 409, 'invalid_order_state');
  }
  expectError(await refund(s.owner.token, s.org.id, orders.paid.id, [UNKNOWN]), 400, 'validation_error');
});

test('none of those requests refunded anything', async () => {
  const paid = await getOrder(s.owner.token, s.order.id);
  assert.equal(paid.body.order.status, 'paid');
  for (const t of paid.body.tickets) assert.equal(t.status, 'valid');
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'refund').length, 0);
});

test("the state's 409 is reached with the order's own tickets: a second refund of an order whose tickets are all void", async () => {
  const done = await paidOrderSetup({ quantity: 2, stock: 10 });
  const ids = done.tickets.map((ticket) => ticket.id);
  const first = await refund(done.owner.token, done.org.id, done.order.id, ids);
  assert.equal(first.status, 201, first.text);
  assert.equal((await getOrder(done.owner.token, done.order.id)).body.order.status, 'refunded');
  expectError(await refund(done.owner.token, done.org.id, done.order.id, ids), 409, 'invalid_order_state');
  expectError(await refund(done.owner.token, done.org.id, done.order.id, [ids[0]]), 409, 'invalid_order_state');
  // A ticket that is not the order's is still the 400 first.
  expectError(await refund(done.owner.token, done.org.id, done.order.id, [UNKNOWN]), 400, 'validation_error');
});
