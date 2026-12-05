// Refunds: the order of checks on non-refundable orders (D31). A faulty body
// is 400 first. An order with no tickets at all (pending, cancelled, expired)
// then answers 409 invalid_order_state for any well-formed list, whatever ids
// it names. A refunded order answers it after the ticket checks (R-RS6).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrder } from '../helpers/fixtures.mjs';
import { refund, getOrder, ledgerAll, paidOrderSetup } from '../helpers/refunds.mjs';

const UNKNOWN_TICKET = '00000000-0000-4000-8000-000000000000';
let s; // a published event with a paid order (s.order, s.tickets)
let pending;
let cancelled;

before(async () => {
  s = await paidOrderSetup({ quantity: 2, stock: 10 });
  const buyer = await registerUser();
  const p = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  assert.equal(p.status, 201, p.text);
  pending = p.body.order;
  const c = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  assert.equal(c.status, 201, c.text);
  const done = await api('POST', `/api/orders/${c.body.order.id}/cancel`, { token: buyer.token });
  assert.equal(done.status, 200, done.text);
  cancelled = done.body.order;
});

const states = () => [
  ['pending', pending],
  ['cancelled', cancelled],
];

const ticketLists = () => [
  ['an unknown ticket id', [UNKNOWN_TICKET]],
  ['a ticket from another paid order', [s.tickets[0].id]],
];

test('R-RS1 D31: a pending or cancelled order with an unknown ticket or another order\'s ticket returns 409 invalid_order_state', async (t) => {
  for (const [stateName, order] of states()) {
    for (const [listName, ids] of ticketLists()) {
      await t.test(`${stateName} order, ${listName}`, async () => {
        const res = await refund(s.owner.token, s.org.id, order.id, ids);
        expectError(res, 409, 'invalid_order_state');
      });
    }
  }
});

test('R-RS2 D31: a faulty body on a pending or cancelled order is 400 validation_error', async (t) => {
  const cases = [
    ['missing ticket_ids', {}],
    ['an empty list', { ticket_ids: [] }],
    ['a repeated id', { ticket_ids: [UNKNOWN_TICKET, UNKNOWN_TICKET] }],
    ['ticket_ids not a list', { ticket_ids: UNKNOWN_TICKET }],
    ['a list of numbers', { ticket_ids: [1, 2] }],
  ];
  for (const [stateName, order] of states()) {
    for (const [name, body] of cases) {
      await t.test(`${stateName} order, ${name}`, async () => {
        const res = await refund(s.owner.token, s.org.id, order.id, null, { body });
        expectError(res, 400, 'validation_error');
      });
    }
  }
});

test('R-RS3 D31: on a paid order an empty list is 400 validation_error', async () => {
  const res = await refund(s.owner.token, s.org.id, s.order.id, []);
  expectError(res, 400, 'validation_error');
});

test('R-RS3a D31: on a paid order a repeated id is 400 validation_error', async () => {
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[0].id]);
  expectError(res, 400, 'validation_error');
});

test('R-RS4: the failed calls changed nothing', async () => {
  const paid = await getOrder(s.owner.token, s.order.id);
  assert.equal(paid.body.order.status, 'paid');
  for (const t of paid.body.tickets) assert.equal(t.status, 'valid');
  assert.equal((await getOrder(s.owner.token, pending.id)).body.order.status, 'pending');
  assert.equal((await getOrder(s.owner.token, cancelled.id)).body.order.status, 'cancelled');
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'refund').length, 0);
});

test('R-RS6 D31: a second refund of an order whose only ticket is void, with a new key, is 409 invalid_order_state', async () => {
  const o = await paidOrderSetup({ quantity: 1 });
  const first = await refund(o.owner.token, o.org.id, o.order.id, [o.tickets[0].id]);
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.order.status, 'refunded');
  const again = await refund(o.owner.token, o.org.id, o.order.id, [o.tickets[0].id]);
  expectError(again, 409, 'invalid_order_state');
});

test('R-RS7 D31: a void ticket of a partially refunded order is 409 already_refunded', async () => {
  const o = await paidOrderSetup({ quantity: 2 });
  const first = await refund(o.owner.token, o.org.id, o.order.id, [o.tickets[0].id]);
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.order.status, 'partially_refunded');
  const again = await refund(o.owner.token, o.org.id, o.order.id, [o.tickets[0].id]);
  expectError(again, 409, 'already_refunded');
});
