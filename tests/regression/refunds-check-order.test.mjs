// Regression (D31): for an order that has tickets, the refund checks run in
// the spec's order, every 400 before any 409: a ticket that is not part of
// the order is 400, a used key with a different list is 409
// idempotency_conflict before the order's state is looked at, and
// invalid_order_state is still what a fully refunded order answers to a
// new request. An order that has no tickets at all (pending, cancelled)
// answers 409 invalid_order_state for any well-formed list (changed
// 2026-12-05: it used to be 400 for a ticket that is not part of the order).
// Identical requests with one key sent at the same instant all get the one 201.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrder } from '../helpers/fixtures.mjs';
import { refund, getOrder, ledgerAll, paidOrderSetup } from '../helpers/refunds.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

test('a ticket that is not part of the order is 409 invalid_order_state on a pending and a cancelled order', async () => {
  const s = await paidOrderSetup({ quantity: 1, stock: 10 });
  const buyer = await registerUser();
  const line = [{ ticket_type_id: s.ticketType.id, quantity: 1 }];
  const pending = await createOrder(buyer.token, s.event.id, line);
  assert.equal(pending.status, 201, brief(pending));
  const other = await createOrder(buyer.token, s.event.id, line);
  assert.equal(other.status, 201, brief(other));
  const cancelled = await api('POST', `/api/orders/${other.body.order.id}/cancel`, { token: buyer.token });
  assert.equal(cancelled.status, 200, brief(cancelled));

  for (const order of [pending.body.order, cancelled.body.order]) {
    expectError(await refund(s.owner.token, s.org.id, order.id, [UNKNOWN]), 409, 'invalid_order_state');
    // A ticket of another order of the same event.
    expectError(await refund(s.owner.token, s.org.id, order.id, [s.tickets[0].id]), 409, 'invalid_order_state');
  }
});

test('a used key with a different list is idempotency_conflict before the order state', async () => {
  const s = await paidOrderSetup({ quantity: 2, stock: 10 });
  const [first, second] = s.tickets.map((ticket) => ticket.id);
  const key = `refund-${uniq('order')}`;
  const one = await refund(s.owner.token, s.org.id, s.order.id, [first], { key });
  assert.equal(one.status, 201, brief(one));
  const two = await refund(s.owner.token, s.org.id, s.order.id, [second]);
  assert.equal(two.status, 201, brief(two));
  assert.equal((await getOrder(s.owner.token, s.order.id)).body.order.status, 'refunded');

  // The order is fully refunded now. The same key with another list is the key's fault first.
  expectError(await refund(s.owner.token, s.org.id, s.order.id, [second], { key }), 409, 'idempotency_conflict');
  // A ticket that is not in the order is a 400 before that.
  expectError(await refund(s.owner.token, s.org.id, s.order.id, [UNKNOWN], { key }), 400, 'validation_error');
  // The stored request still replays.
  const again = await refund(s.owner.token, s.org.id, s.order.id, [first], { key });
  assert.equal(again.status, 201, brief(again));
  assert.equal(again.text, one.text);
  // A new request for a fully refunded order: the state.
  expectError(await refund(s.owner.token, s.org.id, s.order.id, [first]), 409, 'invalid_order_state');
});

test('six identical refunds with one key at the same instant all answer the same 201', async () => {
  const s = await paidOrderSetup({ quantity: 3, stock: 10 });
  const ids = s.tickets.slice(0, 2).map((ticket) => ticket.id);
  const key = `refund-${uniq('six')}`;
  const answers = await Promise.all(
    Array.from({ length: 6 }, () => refund(s.owner.token, s.org.id, s.order.id, ids, { key })),
  );
  for (const answer of answers) {
    assert.equal(answer.status, 201, brief(answer));
    assert.equal(answer.text, answers[0].text, 'every answer has the same body');
  }
  const order = await getOrder(s.owner.token, s.order.id);
  assert.equal(order.body.order.status, 'partially_refunded');
  assert.equal(order.body.tickets.filter((ticket) => ticket.status === 'void').length, 2);
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((entry) => entry.type === 'refund').length, 1, 'one refund entry in the ledger');
});
