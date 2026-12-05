// Addendum B part 2: refunds keep the fee, cancellation returns everything,
// and the ledger tracks fees and tax charged and not refunded.
//
// The world: 13% tax, a ticket type at price 2,500 with fee 150.
//   tax per ticket round(2,650 x 0.13 = 344.5) = 345
//   one ticket paid: 2,500 + 150 + 345 = 2,995
//   a refund returns price + tax: 2,845 (the 150 fee is kept)
//   an event cancellation returns price + fee + tax: 2,995
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, buy, cancelEvent, getOrder, ledger, mustOrder, pricedEvent, refund,
} from '../helpers/pricing.mjs';

const PAID = 2995;
const BACK = 2845;

async function world() {
  const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 2500, fee_cents: 150, quantity: 20 }] });
  const tt = w.types[0];
  const bought = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 3 }]);
  assert.equal(bought.order.total_cents, 3 * PAID, 'setup order total');
  return { ...w, tt, order: bought.order, tickets: bought.tickets };
}

describe('refunds', () => {
  test('a refund returns price_paid + tax per ticket and keeps the fee', async () => {
    const w = await world();
    const res = await refund(w.owner.token, w.org.id, w.order.id, [w.tickets[0].id]);
    assert.equal(res.status, 201, brief(res));
    assert.equal(res.body.refund.amount_cents, BACK, brief(res));
  });

  test("a refund's amount_cents is the sum of its tickets' refunded_cents", async () => {
    const w = await world();
    const ids = [w.tickets[0].id, w.tickets[1].id];
    const res = await refund(w.owner.token, w.org.id, w.order.id, ids);
    assert.equal(res.status, 201, brief(res));
    assert.equal(res.body.refund.amount_cents, 2 * BACK, brief(res));
    const read = await getOrder(w.buyer.token, w.order.id);
    assert.equal(read.status, 200, brief(read));
    const voided = read.body.tickets.filter((t) => ids.includes(t.id));
    assert.equal(voided.length, 2, brief(read));
    for (const t of voided) {
      assert.equal(t.status, 'void', brief(read));
      assert.equal(t.refunded_cents, BACK, `a void ticket records what was paid back, ${brief(read)}`);
    }
    assert.equal(voided.reduce((s, t) => s + t.refunded_cents, 0), res.body.refund.amount_cents);
    const kept = read.body.tickets.find((t) => t.id === w.tickets[2].id);
    assert.equal(kept.status, 'valid', brief(read));
    // The order keeps the amounts it was charged.
    assert.equal(read.body.order.total_cents, 3 * PAID, brief(read));
  });

  test('ledger after a refund: refund entry, gross, refunded, net, fees and tax', async () => {
    const w = await world();
    const res = await refund(w.owner.token, w.org.id, w.order.id, [w.tickets[0].id]);
    assert.equal(res.status, 201, brief(res));
    const { items, summary } = await ledger(w.owner.token, w.org.id);
    const pay = items.filter((e) => e.type === 'payment').map((e) => e.amount_cents);
    const back = items.filter((e) => e.type === 'refund').map((e) => e.amount_cents);
    assert.deepEqual(pay, [3 * PAID], 'one payment entry of the order total');
    assert.deepEqual(back, [BACK], 'one refund entry of price + tax');
    assert.deepEqual(summary, {
      gross_cents: 3 * PAID,
      refunded_cents: BACK,
      net_cents: 3 * PAID - BACK,
      fees_cents: 3 * 150, // fees are not refunded
      tax_cents: 2 * 345, // the refunded ticket's tax came back
    });
  });
});

describe('event cancellation', () => {
  test('refunds price_paid + fee + tax per ticket, and void tickets show it', async () => {
    const w = await world();
    const res = await cancelEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(res.status, 200, brief(res));
    const read = await getOrder(w.buyer.token, w.order.id);
    assert.equal(read.status, 200, brief(read));
    for (const t of read.body.tickets) {
      assert.equal(t.status, 'void', brief(read));
      assert.equal(t.refunded_cents, PAID, `cancellation refunds the fee too, ${brief(read)}`);
    }
    const { items, summary } = await ledger(w.owner.token, w.org.id);
    const back = items.filter((e) => e.type === 'refund').map((e) => e.amount_cents);
    assert.deepEqual(back, [3 * PAID], 'D33: one refund entry for the order');
    assert.deepEqual(summary, { gross_cents: 3 * PAID, refunded_cents: 3 * PAID, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });

  // Whether cancelling also pays back the fee an earlier refund kept is not
  // settled (ASSUMED in the trace), so only the tickets still valid at the
  // cancellation and the restated ledger rule are checked.
  test('after a partial refund, cancellation returns price + fee + tax for the tickets still valid', async () => {
    const w = await world();
    const r = await refund(w.owner.token, w.org.id, w.order.id, [w.tickets[0].id]);
    assert.equal(r.status, 201, brief(r));
    const c = await cancelEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(c.status, 200, brief(c));
    const read = await getOrder(w.buyer.token, w.order.id);
    assert.equal(read.status, 200, brief(read));
    const by = Object.fromEntries(read.body.tickets.map((t) => [t.id, t.refunded_cents]));
    assert.equal(by[w.tickets[1].id], PAID, brief(read));
    assert.equal(by[w.tickets[2].id], PAID, brief(read));
    const { summary } = await ledger(w.owner.token, w.org.id);
    const voidSum = read.body.tickets.reduce((s, t) => s + t.refunded_cents, 0);
    assert.equal(summary.gross_cents, 3 * PAID);
    assert.equal(summary.refunded_cents, voidSum, 'refunded_cents is the sum over void tickets');
    assert.equal(summary.net_cents, summary.gross_cents - summary.refunded_cents);
    assert.equal(summary.tax_cents, 0, 'all tax came back');
  });

  test('pending orders are cancelled and charge nothing', async () => {
    const w = await world();
    const other = await registerUser();
    const pend = await mustOrder(other.token, w.event.id, [{ ticket_type_id: w.tt.id, quantity: 1 }]);
    const c = await cancelEvent(w.owner.token, w.org.id, w.event.id);
    assert.equal(c.status, 200, brief(c));
    const read = await getOrder(other.token, pend.body.order.id);
    assert.equal(read.body.order.status, 'cancelled', brief(read));
    const { summary } = await ledger(w.owner.token, w.org.id);
    assert.equal(summary.gross_cents, 3 * PAID, 'only the paid order counts');
  });
});

test('B9: refunding a ticket that cost nothing returns 0 and records refunded_cents 0', async () => {
  // Price 0, fee 100, 0% tax: the order costs 100, the refund returns 0.
  const w = await pricedEvent({ tax_rate_bps: 0, types: [{ price_cents: 0, fee_cents: 100 }] });
  const bought = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }]);
  const res = await refund(w.owner.token, w.org.id, bought.order.id, [bought.tickets[0].id]);
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.refund.amount_cents, 0, brief(res));
  const read = await getOrder(w.buyer.token, bought.order.id);
  assert.equal(read.body.tickets[0].refunded_cents, 0, brief(read));
  const { items, summary } = await ledger(w.owner.token, w.org.id);
  assert.deepEqual(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents), [0], 'D32: one entry, even at 0');
  assert.deepEqual(summary, { gross_cents: 100, refunded_cents: 0, net_cents: 100, fees_cents: 100, tax_cents: 0 });
});
