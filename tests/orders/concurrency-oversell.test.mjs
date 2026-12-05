// Many buyers racing for the last tickets: never oversell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import { shop, postOrder, remainingOf, together, countBy } from '../helpers/orders.mjs';

test('10 tickets and 15 buyers at once: exactly 10 orders succeed and remaining ends at 0', async () => {
  const w = await shop({ quantity: 10 });
  const buyers = await together(15, () => registerUser());
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] };
  const results = await together(15, (i) => postOrder(buyers[i].token, w.event.id, body));
  const statuses = countBy(results, (r) => r.status);
  assert.deepEqual(statuses, { 201: 10, 409: 5 }, JSON.stringify(statuses));
  for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'sold_out');
  assert.equal(new Set(results.filter((r) => r.status === 201).map((r) => r.body.order.id)).size, 10);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 0);
});

test('mixed quantities at once never hold more than the stock', async () => {
  const w = await shop({ quantity: 10 });
  const buyers = await together(12, () => registerUser());
  const qty = (i) => (i % 3) + 1;
  const results = await together(12, (i) => postOrder(buyers[i].token, w.event.id, {
    items: [{ ticket_type_id: w.ticketType.id, quantity: qty(i) }],
  }));
  let held = 0;
  results.forEach((r, i) => {
    assert.ok(r.status === 201 || r.status === 409, `status ${r.status}: ${r.text}`);
    if (r.status === 201) held += qty(i);
    else assert.equal(r.body.error.code, 'sold_out');
  });
  assert.ok(held <= 10, `held ${held} of 10`);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 10 - held);
});

test('one buyer firing 15 orders with different keys at once still cannot oversell', async () => {
  const w = await shop({ quantity: 10 });
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] };
  const results = await together(15, () => postOrder(w.buyer.token, w.event.id, body));
  const statuses = countBy(results, (r) => r.status);
  assert.deepEqual(statuses, { 201: 10, 409: 5 }, JSON.stringify(statuses));
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 0);
});
