// Regression: one order has an upper bound on its tickets (10,000 over all
// its lines), refused with 400 before anything is reserved. Without it a
// valid order over many ticket types could need a response too large to
// write, and a payment could commit without the buyer getting an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createOrder, createTicketType, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { api, brief, expectError } from '../helpers/api.mjs';

// A published event with `types` ticket types of 1,000 units each, 1,000 per order.
async function wideEvent(types, price_cents) {
  const w = await setupPublishedEvent({ quantity: 1000, price_cents, max_per_order: 1000 });
  const ids = [w.ticketType.id];
  for (let n = 1; n < types; n += 1) {
    const added = await createTicketType(w.owner.token, w.org.id, w.event.id, {
      name: `Section ${n}`,
      price_cents,
      quantity: 1000,
      max_per_order: 1000,
    });
    ids.push(added.id);
  }
  return { ...w, ids };
}

const thousandOfEach = (ids) => ids.map((ticket_type_id) => ({ ticket_type_id, quantity: 1000 }));

test('an order for more than 10,000 tickets is 400 validation_error and reserves nothing', async () => {
  const w = await wideEvent(11, 100);
  const buyer = await registerUser();
  expectError(await createOrder(buyer.token, w.event.id, thousandOfEach(w.ids)), 400, 'validation_error');
  const detail = await api('GET', `/api/events/${w.event.id}`);
  assert.equal(detail.status, 200, brief(detail));
  assert.deepEqual(detail.body.ticket_types.map((t) => t.remaining), w.ids.map(() => 1000));

  // One ticket fewer than the bound allows passes.
  const within = await createOrder(buyer.token, w.event.id, thousandOfEach(w.ids.slice(0, 10)));
  assert.equal(within.status, 201, brief(within));
});

test('an order for exactly 10,000 tickets is created, paid and answered in good time', async () => {
  const w = await wideEvent(10, 100);
  const buyer = await registerUser();
  const started = Date.now();
  const order = await createOrder(buyer.token, w.event.id, thousandOfEach(w.ids));
  assert.equal(order.status, 201, brief(order));
  assert.equal(order.body.order.total_cents, 1_000_000);
  const paid = await payOrder(buyer.token, order.body.order.id);
  assert.equal(paid.status, 200, brief(paid));
  assert.equal(paid.body.tickets.length, 10_000);
  assert.equal(new Set(paid.body.tickets.map((t) => t.code)).size, 10_000, 'every ticket has its own code');
  const read = await api('GET', `/api/orders/${order.body.order.id}`, { token: buyer.token });
  assert.equal(read.status, 200, brief(read));
  assert.equal(read.body.tickets.length, 10_000);
  const took = Date.now() - started;
  assert.ok(took < 15_000, `create, pay and read took ${took} ms`);
});

test('a free order for 10,000 tickets is stored and replayed whole', async () => {
  const w = await wideEvent(10, 0);
  const buyer = await registerUser();
  const key = randomUUID();
  const first = await createOrder(buyer.token, w.event.id, thousandOfEach(w.ids), { key });
  assert.equal(first.status, 201, brief(first));
  assert.equal(first.body.order.status, 'paid');
  assert.equal(first.body.tickets.length, 10_000);
  const again = await createOrder(buyer.token, w.event.id, thousandOfEach(w.ids), { key });
  assert.equal(again.status, 201, brief(again));
  assert.ok(again.text === first.text, `the replay has ${again.text.length} bytes, the first answer ${first.text.length}`);
});
