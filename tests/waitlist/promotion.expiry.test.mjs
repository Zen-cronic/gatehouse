// Waitlist: promotion when a hold expires. Runs only when ORDER_HOLD_SECONDS
// is between 1 and 5 and the stack was started with the same value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { joinWaitlist, waitlistMe, ordersFor, eventually, remaining, soldOutSetup } from '../helpers/refunds.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(HOLD >= 1 && HOLD <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';
const WAIT_MS = (HOLD + 4) * 1000;

async function queue(t, n) {
  const people = [];
  for (let i = 0; i < n; i++) {
    const u = await registerUser();
    const r = await joinWaitlist(u.token, t.event.id, t.ticketType.id);
    assert.equal(r.status, 201, r.text);
    people.push(u);
  }
  return people;
}

const pendingFor = (u, t) => eventually(async () => (await ordersFor(u.token, t.event.id, 'pending'))[0], WAIT_MS, 200);

test('R-WX1: an expired hold promotes the first in line', { skip }, async () => {
  const t = await soldOutSetup({ quantity: 1, price_cents: 1400 });
  const [a, b] = await queue(t, 2);
  const order = await pendingFor(a, t);
  assert.ok(order, 'the first in line was promoted after the hold expired');
  assert.equal(order.items[0].quantity, 1);
  assert.equal(order.total_cents, 1400);
  const held = await api('GET', `/api/orders/${t.holdOrder.id}`, { token: t.holder.token });
  assert.equal(held.body.order.status, 'expired');
  const pos = await waitlistMe(b.token, t.event.id, t.ticketType.id);
  assert.deepEqual(pos.body, { position: 1 });
});

test('R-WX2: an expired promoted order promotes the next in line', { skip }, async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const [a, b] = await queue(t, 2);
  const first = await pendingFor(a, t);
  assert.ok(first, 'a was promoted');
  const next = await pendingFor(b, t);
  assert.ok(next, 'b was promoted after a\'s order expired');
  const aOrders = await ordersFor(a.token, t.event.id);
  assert.equal(aOrders.find((o) => o.id === first.id).status, 'expired');
  expectError(await waitlistMe(b.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WX3: once the queue is empty, an expired promoted order puts the unit back on sale', { skip }, async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const [a] = await queue(t, 1);
  assert.ok(await pendingFor(a, t), 'a was promoted');
  const back = await eventually(
    async () => (await remaining(t.owner.token, t.org.id, t.event.id, t.ticketType.id)) === 1,
    WAIT_MS,
    200,
  );
  assert.ok(back, 'the unit is on sale again');
});
