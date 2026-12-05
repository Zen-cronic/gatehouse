// Ledger under load: parallel orders, payments and refunds on one event.
// The summary must equal what the successful responses add up to, and no
// ticket may be refunded twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, createOrder, payOrder, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { refund, getOrder, ledgerAll, sum } from '../helpers/refunds.mjs';

const PRICE = 1700;

test('R-LC1: after a burst of orders, double payments and overlapping refunds, the ledger balances', async () => {
  const s = await setupPublishedEvent({ quantity: 60, price_cents: PRICE, max_per_order: 5 });
  const buyers = await Promise.all(Array.from({ length: 12 }, () => registerUser()));

  // Orders in parallel: 1, 2 or 3 tickets each.
  const created = await Promise.all(
    buyers.map((b, i) =>
      createOrder(b.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: (i % 3) + 1 }]).then((res) => ({ b, res })),
    ),
  );
  for (const { res } of created) assert.equal(res.status, 201, res.text);

  // Every order paid twice at the same instant.
  const pays = await Promise.all(
    created.flatMap(({ b, res }) => [payOrder(b.token, res.body.order.id), payOrder(b.token, res.body.order.id)]),
  );
  const paid = new Map(); // order id to { order, tickets }
  for (const p of pays) {
    if (p.status === 200) {
      assert.ok(!paid.has(p.body.order.id), `order ${p.body.order.id} paid twice`);
      paid.set(p.body.order.id, p.body);
    } else {
      assert.equal(p.status, 409, `a second payment is a 409, got ${p.status} ${p.text}`);
      assert.equal(p.body.error.code, 'invalid_order_state');
    }
  }
  assert.equal(paid.size, created.length, 'every order was paid exactly once');

  // Overlapping refunds in parallel: the first ticket of every order twice with
  // different keys, the whole order for every other order, and more orders
  // bought by new buyers at the same time.
  const late = await Promise.all(Array.from({ length: 4 }, () => registerUser()));
  const jobs = [];
  let n = 0;
  for (const { order, tickets } of paid.values()) {
    const first = [tickets[0].id];
    jobs.push(refund(s.owner.token, s.org.id, order.id, first).then((r) => ({ kind: 'refund', r })));
    jobs.push(refund(s.owner.token, s.org.id, order.id, first).then((r) => ({ kind: 'refund', r })));
    if (n++ % 2 === 0) {
      jobs.push(refund(s.owner.token, s.org.id, order.id, tickets.map((t) => t.id)).then((r) => ({ kind: 'refund', r })));
    }
  }
  for (const b of late) {
    jobs.push(
      createOrder(b.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 2 }]).then(async (res) => {
        assert.equal(res.status, 201, res.text);
        return { kind: 'pay', r: await payOrder(b.token, res.body.order.id) };
      }),
    );
  }
  const results = await Promise.all(jobs);

  const refunds = [];
  for (const { kind, r } of results) {
    if (kind === 'pay') {
      assert.equal(r.status, 200, r.text);
      paid.set(r.body.order.id, r.body);
    } else if (r.status === 201) {
      refunds.push(r.body.refund);
    } else {
      assert.equal(r.status, 409, `a losing refund is a 409, got ${r.status} ${r.text}`);
      assert.ok(['already_refunded', 'invalid_order_state'].includes(r.body.error.code), r.text);
    }
  }

  // No ticket refunded twice.
  const refundedIds = refunds.flatMap((r) => r.ticket_ids);
  assert.equal(new Set(refundedIds).size, refundedIds.length, 'a ticket appears in two successful refunds');
  for (const r of refunds) assert.equal(r.amount_cents, r.ticket_ids.length * PRICE);

  // The ledger equals what the responses add up to.
  const grossExpected = sum([...paid.values()].map((p) => p.order.total_cents));
  const refundedExpected = sum(refunds.map((r) => r.amount_cents));
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(summary.gross_cents, grossExpected);
  assert.equal(summary.refunded_cents, refundedExpected);
  assert.equal(summary.net_cents, grossExpected - refundedExpected);
  assert.equal(items.filter((e) => e.type === 'payment').length, paid.size);
  assert.equal(items.filter((e) => e.type === 'refund').length, refunds.length);
  assert.equal(new Set(items.map((e) => e.id)).size, items.length);

  // The ticket statuses agree: refunded tickets are void and nothing else is.
  const voidIds = new Set();
  for (const id of paid.keys()) {
    const o = await getOrder(s.owner.token, id);
    assert.equal(o.status, 200, o.text);
    const voids = o.body.tickets.filter((t) => t.status === 'void');
    for (const t of voids) voidIds.add(t.id);
    const expected = voids.length === 0 ? 'paid' : voids.length === o.body.tickets.length ? 'refunded' : 'partially_refunded';
    assert.equal(o.body.order.status, expected, `order ${id}`);
  }
  assert.deepEqual([...voidIds].sort(), [...refundedIds].sort());
  assert.equal(summary.refunded_cents, voidIds.size * PRICE, 'refunded equals the price of every voided ticket');
});
