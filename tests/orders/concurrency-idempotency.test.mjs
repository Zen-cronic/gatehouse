// Identical requests with the same key fired at the same instant make one order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { shop, postOrder, remainingOf, together } from '../helpers/orders.mjs';

test('5 identical requests with one key at once create exactly one order', async () => {
  const w = await shop({ quantity: 10 });
  const key = uniq('burst');
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 2 }] };
  const results = await together(5, () => postOrder(w.buyer.token, w.event.id, body, key));
  for (const r of results) assert.equal(r.status, 201, `every same-key request is 201: ${r.status} ${r.text}`);
  for (const r of results) assert.deepEqual(r.body, results[0].body, 'every response has the same full body');
  const mine = await api('GET', '/api/me/orders', { token: w.buyer.token });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.body.items.length, 1);
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 8);
});

test('a replay after the burst returns the one order', async () => {
  const w = await shop({ quantity: 10 });
  const key = uniq('burst');
  const body = { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] };
  const results = await together(5, () => postOrder(w.buyer.token, w.event.id, body, key));
  for (const r of results) assert.equal(r.status, 201, `every same-key request is 201: ${r.status} ${r.text}`);
  const winner = results[0];
  const replay = await postOrder(w.buyer.token, w.event.id, body, key);
  assert.equal(replay.status, 201, replay.text);
  assert.deepEqual(replay.body, winner.body);
});
