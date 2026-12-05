// Regression (D34): a unit released while the ticket type's sales window is
// closed still goes to the first person waiting, at release, as long as the
// event has not started. When sales open again, a new buyer cannot take it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

test('after sales reopen, a checkout serves the waitlist before it takes a released unit', async () => {
  const w = await setupPublishedEvent({ quantity: 1 });
  const typePath = `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`;
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const holder = await registerUser();
  const waiting = await registerUser();
  const late = await registerUser();

  const held = await createOrder(holder.token, w.event.id, items);
  assert.equal(held.status, 201, brief(held));
  const joined = await api('POST', `/api/events/${w.event.id}/ticket-types/${w.ticketType.id}/waitlist`, {
    token: waiting.token,
  });
  assert.equal(joined.status, 201, brief(joined));

  // Sales close, the held unit is released, sales open again.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const closed = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: tomorrow } });
  assert.equal(closed.status, 200, brief(closed));
  const cancelled = await api('POST', `/api/orders/${held.body.order.id}/cancel`, { token: holder.token });
  assert.equal(cancelled.status, 200, brief(cancelled));
  const atRelease = await api('GET', '/api/me/orders', { token: waiting.token });
  assert.equal(atRelease.body.items.length, 1, 'the person waiting is promoted at release, with the window closed');
  const reopened = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: null } });
  assert.equal(reopened.status, 200, brief(reopened));

  expectError(await createOrder(late.token, w.event.id, items), 409, 'sold_out');
  // The promotion itself is made within a second or so of sales reopening.
  let promoted;
  for (let tries = 0; tries < 40; tries += 1) {
    promoted = await api('GET', '/api/me/orders', { token: waiting.token });
    assert.equal(promoted.status, 200, brief(promoted));
    if (promoted.body.items.length > 0) break;
    await sleep(100);
  }
  assert.equal(promoted.body.items.length, 1, 'the person waiting has the order');
  assert.equal(promoted.body.items[0].status, 'pending');
  assert.deepEqual(promoted.body.items[0].items.map((i) => i.quantity), [1]);
});

test('a ticket refunded while sales were closed goes to the waitlist, not to the next buyer, once sales reopen', async () => {
  const w = await setupPublishedEvent({ quantity: 1 });
  const typePath = `/api/orgs/${w.org.id}/events/${w.event.id}/ticket-types/${w.ticketType.id}`;
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const first = await registerUser();
  const second = await registerUser();
  const third = await registerUser();

  // The only ticket is sold and someone joins the waitlist.
  const order = await createOrder(first.token, w.event.id, items);
  assert.equal(order.status, 201, brief(order));
  const paid = await payOrder(first.token, order.body.order.id);
  assert.equal(paid.status, 200, brief(paid));
  const joined = await api('POST', `/api/events/${w.event.id}/ticket-types/${w.ticketType.id}/waitlist`, {
    token: second.token,
  });
  assert.equal(joined.status, 201, brief(joined));

  // The sales window closes, the ticket is refunded, the window reopens. The quantity never changes.
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const closed = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: tomorrow } });
  assert.equal(closed.status, 200, brief(closed));
  const refunded = await api('POST', `/api/orgs/${w.org.id}/orders/${order.body.order.id}/refunds`, {
    token: w.owner.token,
    headers: { 'Idempotency-Key': randomUUID() },
    body: { ticket_ids: paid.body.tickets.map((ticket) => ticket.id) },
  });
  assert.equal(refunded.status, 201, brief(refunded));
  const atRelease = await api('GET', '/api/me/orders', { token: second.token });
  assert.equal(atRelease.body.items.length, 1, 'the person waiting is promoted at release, with the window closed');
  const reopened = await api('PATCH', typePath, { token: w.owner.token, body: { sales_start: null } });
  assert.equal(reopened.status, 200, brief(reopened));

  expectError(await createOrder(third.token, w.event.id, items), 409, 'sold_out');
  let promoted;
  for (let tries = 0; tries < 40; tries += 1) {
    promoted = await api('GET', '/api/me/orders', { token: second.token });
    assert.equal(promoted.status, 200, brief(promoted));
    if (promoted.body.items.length > 0) break;
    await sleep(100);
  }
  assert.equal(promoted.body.items.length, 1, 'the person waiting has the order');
  assert.equal(promoted.body.items[0].status, 'pending');
  const still = await api('GET', '/api/me/orders', { token: third.token });
  assert.equal(still.body.items.length, 0, 'the later buyer has no order');
});
