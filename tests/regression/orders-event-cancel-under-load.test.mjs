// Regression: an event cancellation gets its turn while buyers keep ordering
// on the event. Order transactions used to hold shared locks on the event row
// that overlapped without a gap, so the cancellation waited until its
// statement timed out and answered 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief } from '../helpers/api.mjs';
import { ledgerAll } from '../helpers/refunds.mjs';

const LOOPS = 40;

test('an event is cancelled within seconds while 40 buyers keep ordering on it', async () => {
  const w = await setupPublishedEvent({ quantity: 5 });
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const buyers = [];
  for (let n = 0; n < 8; n += 1) buyers.push(await registerUser());

  // One ticket is paid for before the rush, so the cancellation has a refund to make.
  const first = await createOrder(buyers[0].token, w.event.id, items);
  assert.equal(first.status, 201, brief(first));
  const paid = await payOrder(buyers[0].token, first.body.order.id);
  assert.equal(paid.status, 200, brief(paid));

  let stop = false;
  let cancelledAt = null;
  const late = [];
  const unexpected = [];
  const loops = Array.from({ length: LOOPS }, async (_, n) => {
    const buyer = buyers[n % buyers.length];
    while (!stop) {
      const sentAfterCancel = cancelledAt !== null;
      const res = await createOrder(buyer.token, w.event.id, items);
      if (sentAfterCancel) late.push(res.status);
      const expected = res.status === 201 || res.status === 404 || (res.status === 409 && res.body?.error?.code === 'sold_out');
      if (!expected) unexpected.push(brief(res));
    }
  });

  await sleep(1500);
  const started = Date.now();
  const cancel = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  const took = Date.now() - started;
  cancelledAt = Date.now();
  await sleep(300);
  stop = true;
  await Promise.all(loops);

  assert.equal(cancel.status, 200, brief(cancel));
  assert.equal(cancel.body.event.status, 'cancelled');
  assert.ok(took < 5000, `the cancellation took ${took} ms`);
  assert.deepEqual(unexpected, [], 'every order request got 201, 404 or 409 sold_out');
  assert.ok(late.length > 0, 'orders were still being sent after the cancellation');
  assert.ok(late.every((status) => status === 404), 'an order sent after the cancellation is a 404');

  // Nothing is left pending or paid, no unit is held or sold, and the money nets to zero.
  const statuses = new Map();
  let cursor = null;
  do {
    const page = await api('GET', `/api/orgs/${w.org.id}/orders?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {
      token: w.owner.token,
    });
    assert.equal(page.status, 200, brief(page));
    for (const order of page.body.items) statuses.set(order.status, (statuses.get(order.status) ?? 0) + 1);
    cursor = page.body.next_cursor;
  } while (cursor);
  for (const status of statuses.keys()) {
    assert.ok(['cancelled', 'expired', 'refunded'].includes(status), `no order is left ${status}`);
  }
  assert.equal(statuses.get('refunded'), 1);

  const detail = await api('GET', `/api/orgs/${w.org.id}/events/${w.event.id}`, { token: w.owner.token });
  assert.equal(detail.status, 200, brief(detail));
  assert.equal(detail.body.ticket_types[0].remaining, 5, 'every unit is free again');

  const ledger = await ledgerAll(w.owner.token, w.org.id);
  const total = (type) => ledger.items.filter((entry) => entry.type === type).reduce((sum, entry) => sum + entry.amount_cents, 0);
  assert.equal(ledger.items.length, 2, 'one payment and one refund');
  assert.equal(total('payment'), 2500);
  assert.equal(Math.abs(total('refund')), 2500);
});
