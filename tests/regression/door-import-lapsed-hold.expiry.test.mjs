// Regression (D29): a unit whose hold has lapsed is free at expires_at, so an
// import right after it may take the unit even before the sweeper runs.
// Waits for real time: runs only when ORDER_HOLD_SECONDS is 1..5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOrder, registerUser } from '../helpers/fixtures.mjs';
import { guestRow, HEADER, importCsv, setupDoor, toCsv } from '../helpers/door.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';

test('D29: an import right after a hold lapses can use the released unit', { skip }, async () => {
  const ctx = await setupDoor({ quantity: 1 });
  const buyer = await registerUser();
  const order = await createOrder(buyer.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }]);
  assert.equal(order.status, 201, brief(order));
  const wait = Date.parse(order.body.order.expires_at) - Date.now();
  if (wait > 0) await sleep(wait);
  const res = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, guestRow('Lucan Abernethy')]));
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1);
});
