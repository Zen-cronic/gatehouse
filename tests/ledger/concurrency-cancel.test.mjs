// Ledger under load: an event cancel racing with refunds. Every paid ticket
// must be refunded exactly once, either by a refund or by the cancel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';
import { refund, getOrder, cancelEvent, ledgerAll, sum } from '../helpers/refunds.mjs';

const PRICE = 2150;

test('R-LC2: refunds racing an event cancel never refund a ticket twice, and the ledger balances', async () => {
  const s = await setupPublishedEvent({ quantity: 40, price_cents: PRICE, max_per_order: 4 });
  const buyers = await Promise.all(Array.from({ length: 8 }, () => registerUser()));
  const bought = await Promise.all(buyers.map((b) => buyTickets(b.token, s.event.id, s.ticketType.id, 3)));
  const totalTickets = bought.length * 3;

  const jobs = [];
  for (const { order, tickets } of bought) {
    jobs.push(refund(s.owner.token, s.org.id, order.id, [tickets[0].id]));
    jobs.push(refund(s.owner.token, s.org.id, order.id, [tickets[0].id, tickets[1].id]));
  }
  jobs.splice(jobs.length / 2, 0, cancelEvent(s.owner.token, s.org.id, s.event.id));
  const results = await Promise.all(jobs);

  const cancelRes = results.find((r) => r.body && r.body.event);
  assert.ok(cancelRes, 'the cancel answered with an event');
  assert.equal(cancelRes.status, 200, cancelRes.text);

  const refunds = [];
  for (const r of results) {
    if (r === cancelRes) continue;
    if (r.status === 201) refunds.push(r.body.refund);
    else {
      assert.equal(r.status, 409, `a losing refund is a 409, got ${r.status} ${r.text}`);
      assert.ok(['already_refunded', 'invalid_order_state'].includes(r.body.error.code), r.text);
    }
  }
  const viaRefund = refunds.flatMap((r) => r.ticket_ids);
  assert.equal(new Set(viaRefund).size, viaRefund.length, 'no ticket in two successful refunds');

  for (const { order } of bought) {
    const o = await getOrder(s.owner.token, order.id);
    assert.equal(o.body.order.status, 'refunded', `order ${order.id}`);
    for (const t of o.body.tickets) assert.equal(t.status, 'void');
  }

  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(summary.gross_cents, totalTickets * PRICE);
  assert.equal(summary.refunded_cents, totalTickets * PRICE, 'every paid ticket refunded exactly once');
  assert.equal(summary.net_cents, 0);
  assert.equal(sum(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents)), totalTickets * PRICE);
  // D33: the cancel writes at most one refund entry per order on top of the refund calls.
  const refundEntries = items.filter((e) => e.type === 'refund');
  assert.ok(refundEntries.length <= refunds.length + bought.length);
  assert.ok(refundEntries.length >= refunds.length);
});
