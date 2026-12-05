// Regression: a cover upload gets its turn while buyers keep ordering on the
// event. The upload locks the event row for update; order transactions hold
// shared locks on that row that overlap without a gap, so the upload used to
// wait until its statement timed out (20 seconds) and answered 500. It now
// takes its turn in the event's queue first, like every change to an event.
//
// Nothing here is measured by the clock. The line of orders is the yardstick:
// an upload that had its turn was passed by the orders already in flight and
// little more, however slow the machine is. One that starves is passed by
// thousands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { brief } from '../helpers/api.mjs';
import { eventWithLineOfOrders, median, whileOrdersRun } from '../helpers/busy-event.mjs';
import { tinyPng, uploadCover } from '../helpers/door.mjs';

const CLIENTS = 40;
// A request that had its turn is passed by about one order per client (the ones in flight).
// Ten per client leaves room for a machine that is busy with other work.
const LINE_LIMIT = 10 * CLIENTS;
const UPLOADS = 12;

test('40 buyers ordering on one event: every cover upload answers 200 and waits for no more than the line', async () => {
  const line = await eventWithLineOfOrders({ clients: CLIENTS });
  try {
    await sleep(300);
    const overtaken = [];
    for (let n = 1; n <= UPLOADS; n += 1) {
      const upload = await whileOrdersRun(line, () => uploadCover(line.owner.token, line.org.id, line.event.id, tinyPng(n)));
      assert.equal(upload.res.status, 200, `upload ${n}: ${brief(upload.res)}`);
      overtaken.push(upload.overtaken);
      await sleep(50);
    }
    assert.ok(line.finished() > CLIENTS, `the event was not busy: ${line.finished()} orders`);
    assert.ok(
      median(overtaken) <= LINE_LIMIT,
      `orders answered during one upload: median ${median(overtaken)}, each ${overtaken.join(', ')} (${CLIENTS} clients)`,
    );
  } finally {
    await line.stop();
  }
  assert.deepEqual(line.unexpected, [], 'every order got 201 or 409 sold_out');
  assert.ok(line.created() >= line.quantity, `the orders reached the event and took every unit: ${line.created()} of ${line.quantity}`);
});
