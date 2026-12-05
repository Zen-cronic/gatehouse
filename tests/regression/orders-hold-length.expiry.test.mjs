// Regression (D29): a hold lasts at least ORDER_HOLD_SECONDS. expires_at is a
// whole second, so it is rounded up, never down: a payment sent just before
// the configured time is up always finds the hold alive.
// Waits for real time: runs only when ORDER_HOLD_SECONDS is 1..5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

test('D29: a payment 250 ms before the hold is up succeeds, whenever in the second the order was made', { skip }, async () => {
  const w = await setupPublishedEvent({ quantity: 20 });
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const buyers = await Promise.all(Array.from({ length: 10 }, () => registerUser()));
  const results = await Promise.all(
    buyers.map(async (buyer, n) => {
      // Spread the orders over a second so they start at different fractions of it.
      await sleep(n * 100);
      const sent = Date.now();
      const order = await createOrder(buyer.token, w.event.id, items);
      assert.equal(order.status, 201, brief(order));
      await sleep(sent + HOLD * 1000 - 250 - Date.now());
      return payOrder(buyer.token, order.body.order.id);
    }),
  );
  assert.deepEqual(results.map((r) => r.status), buyers.map(() => 200));
});
