// Refunds: error codes, the order of the checks (D31) and no side effect on failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser, createOrder, buyTickets } from '../helpers/fixtures.mjs';
import {
  refund,
  getOrder,
  checkIn,
  ledgerAll,
  paidOrderSetup,
} from '../helpers/refunds.mjs';

async function ticketStatuses(token, orderId) {
  const o = await getOrder(token, orderId);
  assert.equal(o.status, 200, o.text);
  return { order: o.body.order, byId: new Map(o.body.tickets.map((t) => [t.id, t.status])) };
}

test('R-RE1 D1 D31: a pending order has no tickets, so any ticket id is a 400 before invalid_order_state', async () => {
  const s = await paidOrderSetup({ quantity: 1 });
  const buyer = await registerUser();
  const pending = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  assert.equal(pending.status, 201, pending.text);
  const res = await refund(s.owner.token, s.org.id, pending.body.order.id, [s.tickets[0].id]);
  expectError(res, 400, 'validation_error');
});

test('R-RE2 D31: an unknown ticket id returns 400', async () => {
  const s = await paidOrderSetup({ quantity: 1 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, ['00000000-0000-4000-8000-000000000000']);
  expectError(res, 400, 'validation_error');
});

test('R-RE3: a fully refunded order returns 409 invalid_order_state, checked before the tickets (D31)', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const all = s.tickets.map((t) => t.id);
  const first = await refund(s.owner.token, s.org.id, s.order.id, all);
  assert.equal(first.status, 201, first.text);
  const again = await refund(s.owner.token, s.org.id, s.order.id, all);
  expectError(again, 409, 'invalid_order_state');
});

test('R-RE4: a ticket that is already void returns 409 already_refunded', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const first = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(first.status, 201, first.text);
  const again = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  expectError(again, 409, 'already_refunded');
});

test('R-RE5: a checked-in ticket returns 409 ticket_checked_in', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const ci = await checkIn(s.owner.token, s.org.id, s.event.id, s.tickets[0].code);
  assert.equal(ci.status, 200, ci.text);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  expectError(res, 409, 'ticket_checked_in');
});

test('R-RE6: if any ticket fails, nothing is refunded and no ledger entry is written', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  const ci = await checkIn(s.owner.token, s.org.id, s.event.id, s.tickets[2].code);
  assert.equal(ci.status, 200, ci.text);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[1].id, s.tickets[2].id]);
  expectError(res, 409, 'ticket_checked_in');
  const { order, byId } = await ticketStatuses(s.owner.token, s.order.id);
  assert.equal(order.status, 'paid');
  assert.equal(byId.get(s.tickets[0].id), 'valid');
  assert.equal(byId.get(s.tickets[1].id), 'valid');
  assert.equal(byId.get(s.tickets[2].id), 'checked_in');
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'refund').length, 0);
  assert.equal(summary.refunded_cents, 0);
});

test('R-RE7 D31: the first failing ticket in the list decides the code (void first)', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  assert.equal((await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id])).status, 201);
  assert.equal((await checkIn(s.owner.token, s.org.id, s.event.id, s.tickets[1].code)).status, 200);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[1].id]);
  expectError(res, 409, 'already_refunded');
});

test('R-RE8 D31: the first failing ticket in the list decides the code (checked in first)', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  assert.equal((await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id])).status, 201);
  assert.equal((await checkIn(s.owner.token, s.org.id, s.event.id, s.tickets[1].code)).status, 200);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id, s.tickets[0].id]);
  expectError(res, 409, 'ticket_checked_in');
});

test('R-RE9: a ticket from another order returns 400 and refunds nothing', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const other = await registerUser();
  const second = await buyTickets(other.token, s.event.id, s.ticketType.id, 1);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, second.tickets[0].id]);
  assert.equal(res.status, 400, res.text);
  assert.equal(res.body.error.code, 'validation_error');
  const { order, byId } = await ticketStatuses(s.owner.token, s.order.id);
  assert.equal(order.status, 'paid');
  assert.equal(byId.get(s.tickets[0].id), 'valid');
  const otherState = await ticketStatuses(s.owner.token, second.order.id);
  assert.equal(otherState.byId.get(second.tickets[0].id), 'valid');
});

test('R-RE10 D1: a foreign ticket (400) wins over a void ticket (409)', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  assert.equal((await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id])).status, 201);
  const other = await registerUser();
  const second = await buyTickets(other.token, s.event.id, s.ticketType.id, 1);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, second.tickets[0].id]);
  expectError(res, 400, 'validation_error');
});

test('R-RE11 D31: body validation returns 400 validation_error', async (t) => {
  const s = await paidOrderSetup({ quantity: 2 });
  const tid = s.tickets[0].id;
  const cases = [
    ['missing ticket_ids', {}],
    ['empty ticket_ids', { ticket_ids: [] }],
    ['duplicate ticket ids', { ticket_ids: [tid, tid] }],
    ['ticket_ids not a list', { ticket_ids: tid }],
    ['ticket id not a string', { ticket_ids: [42] }],
    ['D2 unknown field', { ticket_ids: [tid], amount_cents: 1 }],
  ];
  for (const [name, body] of cases) {
    await t.test(name, async () => {
      const res = await refund(s.owner.token, s.org.id, s.order.id, null, { body });
      expectError(res, 400, 'validation_error');
    });
  }
  const { order } = await ticketStatuses(s.owner.token, s.order.id);
  assert.equal(order.status, 'paid', 'no failed request refunded anything');
});

test('R-RE12 D26: a missing or bad Idempotency-Key returns 400 validation_error', async (t) => {
  const s = await paidOrderSetup({ quantity: 1 });
  const ticketIds = [s.tickets[0].id];
  await t.test('missing key', async () => {
    expectError(await refund(s.owner.token, s.org.id, s.order.id, ticketIds, { key: null }), 400, 'validation_error');
  });
  await t.test('empty key', async () => {
    expectError(await refund(s.owner.token, s.org.id, s.order.id, ticketIds, { key: '' }), 400, 'validation_error');
  });
  await t.test('key over 255 characters', async () => {
    expectError(await refund(s.owner.token, s.org.id, s.order.id, ticketIds, { key: 'k'.repeat(256) }), 400, 'validation_error');
  });
  const { order } = await ticketStatuses(s.owner.token, s.order.id);
  assert.equal(order.status, 'paid');
});

test('R-RE13 D1: a missing key (400) wins over a void ticket (409)', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  assert.equal((await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id])).status, 201);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key: null });
  expectError(res, 400, 'validation_error');
});
