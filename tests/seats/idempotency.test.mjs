// Reserved seats: idempotency of seat orders (Addendum B, part 3, and the order idempotency rules).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { brief, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { seatedEvent, orderSeats, seatStatus, myOrdersFor, labels } from '../helpers/seats.mjs';

test('S-I1: the same key with the seats in another order replays the original order', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A3', 'A4'], { key });
  assert.equal(first.status, 201, brief(first));
  const again = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A4', 'A1', 'A3'], { key });
  assert.equal(again.status, 201, brief(again));
  assert.equal(again.body.order.id, first.body.order.id, brief(again));
  const orders = await myOrdersFor(buyer.token, w.event.id);
  assert.equal(orders.length, 1, `one order only after ${brief(again)}`);
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.deepEqual(map, { A1: 'held', A2: 'available', A3: 'held', A4: 'held', A5: 'available' }, brief(again));
});

test('S-I2: the same key with the seats split across lines differently replays', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A2', 'A5'], { key });
  assert.equal(first.status, 201, brief(first));
  const again = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A5'], {
    key,
    extraLines: [{ ticket_type_id: w.seated.id, seats: ['A2'] }],
  });
  assert.equal(again.status, 201, brief(again));
  assert.equal(again.body.order.id, first.body.order.id, brief(again));
});

test('S-I3: the same key with different seats is 409 idempotency_conflict and holds nothing new', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2'], { key });
  assert.equal(first.status, 201, brief(first));
  const other = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A3'], { key });
  expectError(other, 409, 'idempotency_conflict');
  const map = await seatStatus(w.event.id, w.seated.id);
  assert.equal(map.A3, 'available', `A3 not held after ${brief(other)}`);
  assert.equal((await myOrdersFor(buyer.token, w.event.id)).length, 1, brief(other));
});

test('S-I4: the same key with one seat more is 409 idempotency_conflict', async () => {
  const w = await seatedEvent({ seats: labels(5) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(first.status, 201, brief(first));
  expectError(await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1', 'A2'], { key }), 409, 'idempotency_conflict');
});

test('S-I5: D25: a replay returns the original order even after the seats were taken by it', async () => {
  const w = await seatedEvent({ seats: labels(1) });
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(first.status, 201, brief(first));
  const again = await orderSeats(buyer.token, w.event.id, w.seated.id, ['A1'], { key });
  assert.equal(again.status, 201, brief(again));
  assert.equal(again.body.order.id, first.body.order.id, brief(again));
});

test('S-I6: concurrent requests with one key and the same seats make exactly one order', async () => {
  const w = await seatedEvent({ seats: labels(3) });
  const buyer = await registerUser();
  const key = randomUUID();
  const all = await Promise.all(
    Array.from({ length: 8 }, (_, i) => orderSeats(buyer.token, w.event.id, w.seated.id, i % 2 ? ['A1', 'A2'] : ['A2', 'A1'], { key })),
  );
  for (const r of all) assert.ok(r.status === 201 || r.status === 409, `no error other than a 409: ${brief(r)}`);
  const ok = all.filter((r) => r.status === 201);
  assert.ok(ok.length >= 1, 'at least one request succeeds');
  assert.equal(new Set(ok.map((r) => r.body.order.id)).size, 1, 'every success names the same order');
  assert.equal((await myOrdersFor(buyer.token, w.event.id)).length, 1, 'exactly one order exists');
});
