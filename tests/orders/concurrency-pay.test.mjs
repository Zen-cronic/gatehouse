// Parallel pay requests on one order charge once and issue tickets once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { shop, pendingOrder, pay, cancelOrder, getOrder, together, countBy, GOOD_CARD } from '../helpers/orders.mjs';

test('10 parallel pay requests on one order: one 200, the rest 409 invalid_order_state', async () => {
  const w = await shop({ price_cents: 2500 });
  const o = await pendingOrder(w, w.buyer, 2);
  const results = await together(10, () => pay(w.buyer.token, o.id, { card_number: GOOD_CARD }));
  const statuses = countBy(results, (r) => r.status);
  assert.deepEqual(statuses, { 200: 1, 409: 9 }, JSON.stringify(statuses));
  for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'invalid_order_state');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.status, 'paid');
  assert.equal(read.body.tickets.length, 2, 'tickets are issued once');
});

test('10 parallel pay requests on one order write one payment of the order total', async () => {
  const w = await shop({ price_cents: 2500 });
  const o = await pendingOrder(w, w.buyer, 2);
  await together(10, () => pay(w.buyer.token, o.id, { card_number: GOOD_CARD }));
  const ledger = await api('GET', `/api/orgs/${w.org.id}/ledger`, { token: w.owner.token });
  assert.equal(ledger.status, 200, ledger.text);
  const payments = ledger.body.items.filter((e) => e.type === 'payment' && e.order_id === o.id);
  assert.equal(payments.length, 1, 'one payment entry');
  assert.equal(payments[0].amount_cents, 5000);
  assert.equal(ledger.body.summary.gross_cents, 5000);
});

test('pay and cancel racing on one order: exactly one wins', async () => {
  const w = await shop({ quantity: 10 });
  const o = await pendingOrder(w, w.buyer, 1);
  const [p, c] = await Promise.all([
    pay(w.buyer.token, o.id, { card_number: GOOD_CARD }),
    cancelOrder(w.buyer.token, o.id),
  ]);
  const ok = [p.status === 200, c.status === 200].filter(Boolean).length;
  assert.equal(ok, 1, `pay ${p.status}, cancel ${c.status}`);
  const loser = p.status === 200 ? c : p;
  assert.equal(loser.status, 409, loser.text);
  assert.equal(loser.body.error.code, 'invalid_order_state');
  const read = await getOrder(w.buyer.token, o.id);
  assert.equal(read.body.order.status, p.status === 200 ? 'paid' : 'cancelled');
  assert.equal(read.body.tickets.length, p.status === 200 ? 1 : 0);
});
