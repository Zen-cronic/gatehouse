// A guard, not a fix: creating or editing a ticket type takes a shared lock
// on the event row without a turn in the event's queue (V12). This checks
// that a line of orders, edits of the event and a cancellation do not stall
// it, and that it answers correctly around the cancellation. A shared lock
// joins the ones already held, so it never waits for a gap; it waits only
// for a change to the event that is running, and an edit of a ticket type
// also waits its turn for that ticket type's row with the orders ahead of it.
//
// Nothing here is measured by the clock: the yardstick is how many orders of
// the line were answered while the request was in flight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { eventWithLineOfOrders, median, whileOrdersRun } from '../helpers/busy-event.mjs';

const CLIENTS = 40;
// A request that had its turn is passed by about one order per client (the ones in flight).
// Ten per client leaves room for a machine that is busy with other work.
const LINE_LIMIT = 10 * CLIENTS;
const WRITES = 12;

test('40 buyers ordering on one event, with edits of the event: ticket type writes answer and wait for no more than the line', async () => {
  const line = await eventWithLineOfOrders({ clients: CLIENTS });
  const { token } = line.owner;
  const eventPath = `/api/orgs/${line.org.id}/events/${line.event.id}`;
  const typePath = `${eventPath}/ticket-types/${line.ticketType.id}`;
  let editing = true;
  const eventEdits = [];
  const editor = (async () => {
    for (let n = 1; editing; n += 1) {
      eventEdits.push(await api('PATCH', eventPath, { token, body: { description: `Running order ${n}` } }));
      await sleep(40);
    }
  })();
  try {
    await sleep(300);
    const edits = [];
    const creates = [];
    for (let n = 1; n <= WRITES; n += 1) {
      const edit = await whileOrdersRun(line, () => api('PATCH', typePath, { token, body: { name: `General Admission ${n}` } }));
      assert.equal(edit.res.status, 200, `edit ${n}: ${brief(edit.res)}`);
      edits.push(edit.overtaken);
      const made = await whileOrdersRun(line, () =>
        api('POST', `${eventPath}/ticket-types`, { token, body: { name: `Balcony ${n}`, price_cents: 1500, quantity: 1 } }),
      );
      assert.equal(made.res.status, 201, `create ${n}: ${brief(made.res)}`);
      creates.push(made.overtaken);
    }
    editing = false;
    await editor;
    for (const res of eventEdits) assert.equal(res.status, 200, brief(res));
    assert.ok(eventEdits.length > 0, 'the event was edited meanwhile');
    assert.ok(line.finished() > CLIENTS, `the event was not busy: ${line.finished()} orders`);
    assert.ok(median(edits) <= LINE_LIMIT, `orders answered during one ticket type edit: median ${median(edits)}, each ${edits.join(', ')}`);
    assert.ok(median(creates) <= LINE_LIMIT, `orders answered during one ticket type create: median ${median(creates)}, each ${creates.join(', ')}`);

    assert.ok(line.created() >= line.quantity, `the orders reached the event and took every unit: ${line.created()} of ${line.quantity}`);

    // A cancellation at the same moment: the edit is either before it (200) or refused by it (409).
    line.expectCancellation();
    const [cancel, lastEdit, lastCreate] = await Promise.all([
      api('POST', `${eventPath}/cancel`, { token }),
      api('PATCH', typePath, { token, body: { name: 'Last call' } }),
      api('POST', `${eventPath}/ticket-types`, { token, body: { name: 'Last row', price_cents: 1500, quantity: 1 } }),
    ]);
    assert.equal(cancel.status, 200, brief(cancel));
    for (const [res, done] of [[lastEdit, 200], [lastCreate, 201]]) {
      const refused = res.status === 409 && res.body?.error?.code === 'event_cancelled';
      assert.ok(res.status === done || refused, brief(res));
    }
  } finally {
    editing = false;
    await line.stop();
  }
  assert.deepEqual(line.unexpected, [], 'every order got 201, 409 sold_out or, after the cancellation, 404');
});
