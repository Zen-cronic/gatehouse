// Regression: an order is the same order however it is split into lines, and
// a well-formed quantity above a ticket type's limit is named as such.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { brief, expectError } from '../helpers/api.mjs';

// Compares two response texts without ever printing them: a response can
// hold ticket codes, so a failure reports lengths and a short hash only.
function sameText(actual, expected, what) {
  const mark = (text) => `${text.length} bytes, sha256 ${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
  assert.ok(actual === expected, `${what}: got ${mark(actual)}, expected ${mark(expected)}`);
}

const ones = (ticketTypeId, lines) => Array.from({ length: lines }, () => ({ ticket_type_id: ticketTypeId, quantity: 1 }));

test('101 units as one line and as 101 lines are the same request for an Idempotency-Key', async () => {
  const w = await setupPublishedEvent({ quantity: 300, price_cents: 100, max_per_order: 150 });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity: 101 }], { key });
  assert.equal(first.status, 201, brief(first));
  const again = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 101), { key });
  assert.equal(again.status, 201, brief(again));
  sameText(again.text, first.text, 'the replay');
});

test('many one-unit lines are checked as their sum against max_per_order', async () => {
  const w = await setupPublishedEvent({ quantity: 300, price_cents: 100, max_per_order: 150 });
  const buyer = await registerUser();
  const ok = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 150));
  assert.equal(ok.status, 201, brief(ok));
  assert.equal(ok.body.order.total_cents, 15000);
  assert.deepEqual(ok.body.order.items.map((i) => i.quantity), [150]);
  const over = await createOrder(buyer.token, w.event.id, ones(w.ticketType.id, 151));
  expectError(over, 400, 'max_per_order_exceeded');
});

test('a whole-number quantity far above the limit is 400 max_per_order_exceeded', async () => {
  const w = await setupPublishedEvent({ quantity: 50, price_cents: 100, max_per_order: 10 });
  const buyer = await registerUser();
  for (const quantity of [11, 1_000_001, 2_147_483_648, Number.MAX_SAFE_INTEGER, 2 ** 53, 2 ** 60]) {
    const res = await createOrder(buyer.token, w.event.id, [{ ticket_type_id: w.ticketType.id, quantity }]);
    expectError(res, 400, 'max_per_order_exceeded');
  }
  const twice = await createOrder(buyer.token, w.event.id, [
    { ticket_type_id: w.ticketType.id, quantity: Number.MAX_SAFE_INTEGER },
    { ticket_type_id: w.ticketType.id, quantity: Number.MAX_SAFE_INTEGER },
  ]);
  expectError(twice, 400, 'max_per_order_exceeded');
});
