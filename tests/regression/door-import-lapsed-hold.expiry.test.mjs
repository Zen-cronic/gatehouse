// Regression (D29): a unit whose hold has lapsed is free at once, so an import
// made as soon as the server shows the order expired may take the unit even
// before the sweeper has released it.
// The test waits by the server's own account, never by the host clock: it
// polls the order until the API answers `expired`, then imports.
// Waits for real time: runs only when ORDER_HOLD_SECONDS is 1..5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { createOrder, registerUser } from '../helpers/fixtures.mjs';
import { guestRow, HEADER, importCsv, setupDoor, toCsv } from '../helpers/door.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

async function untilServerSaysExpired(token, orderId) {
  const deadline = Date.now() + (HOLD + 10) * 1000;
  for (;;) {
    const res = await api('GET', `/api/orders/${orderId}`, { token });
    assert.equal(res.status, 200, brief(res));
    if (res.body.order.status === 'expired') return;
    if (Date.now() > deadline) assert.fail(`the order never showed expired; last status ${res.body.order.status}`);
    await sleep(50);
  }
}

test('D29: an import made as soon as the server shows a hold expired can use its unit', { skip }, async () => {
  const ctx = await setupDoor({ quantity: 1 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }]);
  assert.equal(order.status, 201, brief(order));
  await untilServerSaysExpired(buyer.token, order.body.order.id);
  const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, guestRow('Lucan Abernethy')]));
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1);
});
