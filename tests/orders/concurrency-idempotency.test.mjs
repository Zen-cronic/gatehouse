// Identical requests with the same key fired at the same instant make one order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq, expectError } from '../helpers/api.mjs';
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

test('one key, different bodies at the same instant: one 201, one 409 idempotency_conflict, only the winner held (10 rounds)', async () => {
  const w = await shop({ quantity: 100 });
  let held = 0;
  for (let round = 0; round < 10; round += 1) {
    const key = uniq('clash');
    const [one, two] = await Promise.all([1, 2].map((q) => postOrder(w.buyer.token, w.event.id, {
      items: [{ ticket_type_id: w.ticketType.id, quantity: q }],
    }, key)));
    const winners = [one, two].filter((r) => r.status === 201);
    assert.equal(winners.length, 1, `round ${round}: ${one.status} ${one.text} / ${two.status} ${two.text}`);
    const loser = one.status === 201 ? two : one;
    expectError(loser, 409, 'idempotency_conflict');
    held += winners[0] === one ? 1 : 2;
    assert.equal(winners[0].body.order.items.reduce((n, i) => n + i.quantity, 0), winners[0] === one ? 1 : 2);
    assert.equal(await remainingOf(w.event.id, w.ticketType.id), 100 - held, `round ${round}`);
  }
  const mine = await api('GET', '/api/me/orders?limit=100', { token: w.buyer.token });
  assert.equal(mine.body.items.length, 10);
});
