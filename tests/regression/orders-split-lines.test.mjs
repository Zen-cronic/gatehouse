// Regression: an order is the same order however it is split into lines, and
// a well-formed quantity above a ticket type's limit is named as such.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { expectError } from '../helpers/api.mjs';

const ones = (ticketTypeId, lines) => Array.from({ length: lines }, () => ({ ticket_type_id: ticketTypeId, quantity: 1 }));

test('101 units as one line and as 101 lines are the same request for an Idempotency-Key', async () => {
  const w = await setupPublishedEvent({ quantity: 300, price_cents: 100, max_per_order: 150 });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 101 }], { key });
  assert.equal(first.status, 201, first.text);
  const again = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 101), { key });
  assert.equal(again.status, 201, again.text);
  assert.deepEqual(again.body, first.body);
});

test('many one-unit lines are checked as their sum against max_per_order', async () => {
  const w = await setupPublishedEvent({ quantity: 300, price_cents: 100, max_per_order: 150 });
  const buyer = await registerUser();
  const ok = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 150));
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.order.total_cents, 15000);
  assert.deepEqual(ok.body.order.items.map((i) => i.quantity), [150]);
  const over = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 151));
  expectError(over, 400, 'max_per_order_exceeded');
});

test('a whole-number quantity far above the limit is 400 max_per_order_exceeded', async () => {
  const w = await setupPublishedEvent({ quantity: 50, price_cents: 100, max_per_order: 10 });
  const buyer = await registerUser();
  for (const quantity of [11, 1_000_001, 2_147_483_648, Number.MAX_SAFE_INTEGER]) {
    const res = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity }]);
    expectError(res, 400, 'max_per_order_exceeded');
  }
  const twice = await createOrder(buyer.token, w.event.id, [
    { ticket_type_id: w.ticketType.id, quantity: Number.MAX_SAFE_INTEGER },
    { ticket_type_id: w.ticketType.id, quantity: Number.MAX_SAFE_INTEGER },
  ]);
  expectError(twice, 400, 'max_per_order_exceeded');
});
