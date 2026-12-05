// Waitlist under load: a cancellation that frees the only unit races public
// orders. The unit must go to the first person waiting, never to a buyer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrder } from '../helpers/fixtures.mjs';
import { joinWaitlist, waitlistMe, ordersFor, eventually, soldOutSetup } from '../helpers/refunds.mjs';

const ROUNDS = 10;

test('R-WR1: a cancel racing five public orders: every buyer gets sold_out, the first waiting gets one order (10 rounds)', async (t) => {
  for (let round = 1; round <= ROUNDS; round++) {
    await t.test(`round ${round}`, async () => {
      const s = await soldOutSetup({ quantity: 1 });
      const first = await registerUser();
      const second = await registerUser();
      assert.deepEqual((await joinWaitlist(first.token, s.event.id, s.ticketType.id)).body, { position: 1 });
      assert.deepEqual((await joinWaitlist(second.token, s.event.id, s.ticketType.id)).body, { position: 2 });
      const buyers = await Promise.all(Array.from({ length: 5 }, () => registerUser()));
      const line = [{ ticket_type_id: s.ticketType.id, quantity: 1 }];

      const [cancel, ...orders] = await Promise.all([
        api('POST', `/api/orders/${s.holdOrder.id}/cancel`, { token: s.holder.token }),
        ...buyers.map((b) => createOrder(b.token, s.event.id, line)),
      ]);
      assert.equal(cancel.status, 200, cancel.text);
      for (const o of orders) expectError(o, 409, 'sold_out');

      const promoted = await eventually(async () => {
        const mine = await ordersFor(first.token, s.event.id);
        return mine.length ? mine : null;
      });
      assert.ok(promoted, 'the first person waiting got an order');
      assert.equal(promoted.length, 1, 'exactly one order');
      assert.equal(promoted[0].status, 'pending');
      assert.equal(promoted[0].items[0].quantity, 1);
      expectError(await waitlistMe(first.token, s.event.id, s.ticketType.id), 404, 'not_found');
      assert.deepEqual((await waitlistMe(second.token, s.event.id, s.ticketType.id)).body, { position: 1 });
      assert.equal((await ordersFor(second.token, s.event.id)).length, 0);
    });
  }
});
