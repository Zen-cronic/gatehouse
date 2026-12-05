// Regression: a replayed order response is the first response byte for byte,
// not only equal once parsed (the stored body must keep its key order).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';

test('a replay has the same response text as the first answer, also after the order is paid', async () => {
  const w = await setupPublishedEvent({ quantity: 10 });
  const second = await setupPublishedEvent({ quantity: 10, price_cents: 0 });
  const buyer = await registerUser();
  for (const world of [w, second]) {
    const key = randomUUID();
    const items = [{ ticket_type_id: world.ticketType.id, quantity: 2 }];
    const first = await createOrder(buyer.token, world.event.id, items, { key });
    assert.equal(first.status, 201, first.text);
    const again = await createOrder(buyer.token, world.event.id, items, { key });
    assert.equal(again.status, 201, again.text);
    assert.equal(again.text, first.text);
    if (first.body.order.status === 'pending') {
      const paid = await payOrder(buyer.token, first.body.order.id);
      assert.equal(paid.status, 200, paid.text);
    }
    const later = await createOrder(buyer.token, world.event.id, items, { key });
    assert.equal(later.status, 201, later.text);
    assert.equal(later.text, first.text);
  }
});

test('identical requests at the same instant all answer with the same text', async () => {
  const w = await setupPublishedEvent({ quantity: 10 });
  const buyer = await registerUser();
  const key = randomUUID();
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const all = await Promise.all(Array.from({ length: 12 }, () => createOrder(buyer.token, w.event.id, items, { key })));
  assert.deepEqual(all.map((r) => r.status), all.map(() => 201));
  assert.equal(new Set(all.map((r) => r.text)).size, 1, 'one response text for every request');
});
