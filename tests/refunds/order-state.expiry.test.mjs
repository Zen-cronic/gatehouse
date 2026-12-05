// Refunds: an expired order has no tickets, so a faulty body is 400 and any
// well-formed list is 409 invalid_order_state (D31). Runs only
// when ORDER_HOLD_SECONDS is between 1 and 5 and the stack uses the same value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { registerUser, createOrder } from '../helpers/fixtures.mjs';
import { refund, paidOrderSetup } from '../helpers/refunds.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(HOLD >= 1 && HOLD <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';

test('R-RS5 D31: an expired order returns 409 invalid_order_state for any well-formed list', { skip }, async (t) => {
  const s = await paidOrderSetup({ quantity: 1, stock: 10 });
  const buyer = await registerUser();
  const o = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  assert.equal(o.status, 201, o.text);
  // Wait past expires_at; the spec says the order counts as expired from then on.
  const waitMs = Math.max(0, new Date(o.body.order.expires_at).getTime() - Date.now()) + 1500;
  await new Promise((r) => setTimeout(r, waitMs));
  await t.test('an empty list is a faulty body: 400', async () => {
    expectError(await refund(s.owner.token, s.org.id, o.body.order.id, []), 400, 'validation_error');
  });
  const lists = [
    ['an unknown ticket id', ['00000000-0000-4000-8000-000000000000']],
    ['a ticket from another paid order', [s.tickets[0].id]],
  ];
  for (const [name, ids] of lists) {
    await t.test(name, async () => {
      expectError(await refund(s.owner.token, s.org.id, o.body.order.id, ids), 409, 'invalid_order_state');
    });
  }
});
