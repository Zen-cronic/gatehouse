// Regression: a unit released while sales were closed still belongs to the
// waitlist. When sales open again, a new buyer cannot take it ahead of the
// person waiting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, expectError } from '../helpers/api.mjs';

test('after sales reopen, a checkout serves the waitlist before it takes a released unit', async (t) => {
  const w = await setupPublishedEvent({ quantity: 1 });
  const typePath = `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`;
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const holder = await registerUser();
  const waiting = await registerUser();
  const late = await registerUser();

  const held = await createOrder(holder.token, w.event.id, items);
  assert.equal(held.status, 201, held.text);
  const joined = await api('POST', `/api/events/${w.event.id}/ticket-types/${w.ticketType.id}/waitlist`, {
    token: waiting.token,
  });
  if (joined.status === 404) {
    t.skip('the waitlist routes are not part of this build yet');
    return;
  }
  assert.equal(joined.status, 201, joined.text);

  // Sales close, the held unit is released, sales open again.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const closed = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: tomorrow } });
  assert.equal(closed.status, 200, closed.text);
  const cancelled = await api('POST', `/api/orders/${held.body.order.id}/cancel`, { token: holder.token });
  assert.equal(cancelled.status, 200, cancelled.text);
  const reopened = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: null } });
  assert.equal(reopened.status, 200, reopened.text);

  expectError(await createOrder(late.token, w.event.id, items), 409, 'sold_out');
  // The promotion itself is made within a second or so of sales reopening.
  let promoted;
  for (let tries = 0; tries < 40; tries += 1) {
    promoted = await api('GET', '/api/me/orders', { token: waiting.token });
    assert.equal(promoted.status, 200, promoted.text);
    if (promoted.body.items.length > 0) break;
    await sleep(100);
  }
  assert.equal(promoted.body.items.length, 1, 'the person waiting has the order');
  assert.equal(promoted.body.items[0].status, 'pending');
  assert.deepEqual(promoted.body.items[0].items.map((i) => i.quantity), [1]);
});
