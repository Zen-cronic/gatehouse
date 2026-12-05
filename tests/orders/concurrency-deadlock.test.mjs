// Orders across two ticket types in opposite line order must not deadlock
// into errors, and must not oversell either type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import { shop, addTicketType, postOrder, remainingOf, together, countBy } from '../helpers/orders.mjs';

test('20 buyers ordering A+B and B+A at once: no 500s, exactly 10 succeed', async () => {
  const w = await shop({ quantity: 10 });
  const b = await addTicketType(w, { name: 'Upper tier', quantity: 10 });
  const a = w.ticketType;
  const buyers = await together(20, () => registerUser());
  const results = await together(20, (i) => postOrder(buyers[i].token, w.event.id, {
    items: i % 2
      ? [{ ticket_type_id: a.id, quantity: 1 }, { ticket_type_id: b.id, quantity: 1 }]
      : [{ ticket_type_id: b.id, quantity: 1 }, { ticket_type_id: a.id, quantity: 1 }],
  }));
  for (const r of results) assert.ok(r.status < 500, `no server error: ${r.status} ${r.text}`);
  const statuses = countBy(results, (r) => r.status);
  assert.deepEqual(statuses, { 201: 10, 409: 10 }, JSON.stringify(statuses));
  for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'sold_out');
  assert.equal(await remainingOf(w.event.id, a.id), 0);
  assert.equal(await remainingOf(w.event.id, b.id), 0);
});

test('plenty of stock, opposite line order, 30 at once: all succeed', async () => {
  const w = await shop({ quantity: 100 });
  const b = await addTicketType(w, { name: 'Lawn', quantity: 100 });
  const a = w.ticketType;
  const buyers = await together(30, () => registerUser());
  const results = await together(30, (i) => postOrder(buyers[i].token, w.event.id, {
    items: i % 2
      ? [{ ticket_type_id: a.id, quantity: 2 }, { ticket_type_id: b.id, quantity: 1 }]
      : [{ ticket_type_id: b.id, quantity: 1 }, { ticket_type_id: a.id, quantity: 2 }],
  }));
  const statuses = countBy(results, (r) => r.status);
  assert.deepEqual(statuses, { 201: 30 }, JSON.stringify(statuses));
  assert.equal(await remainingOf(w.event.id, a.id), 40);
  assert.equal(await remainingOf(w.event.id, b.id), 70);
});
