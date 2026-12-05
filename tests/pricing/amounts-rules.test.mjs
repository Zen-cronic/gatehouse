// Addendum B part 2: the rules around the amounts. No fee, tax or code gives
// the old numbers; free means a total of 0; later edits never reprice an
// order; CSV imports cost nothing; a waitlist promotion is priced now (B3).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import { allAttendees, HEADER, importCsv, toCsv } from '../helpers/door.mjs';
import { eventually, joinWaitlist, ordersFor } from '../helpers/refunds.mjs';
import {
  assertOrderMoney, assertTicketMoney, brief, buy, cancelOrder, getOrder, ledger, mustOrder, mustPay,
  patchEvent, patchTicketType, pricedEvent,
} from '../helpers/pricing.mjs';

describe('no fee, no tax, no code', () => {
  test('the new amounts are 0 and the total is the original spec total', async () => {
    const w = await pricedEvent({ types: [{ price_cents: 2500, quantity: 10 }, { price_cents: 1200, quantity: 10 }] });
    const [a, b] = w.types;
    const created = await mustOrder(w.buyer.token, w.event.id, [
      { ticket_type_id: a.id, quantity: 2 },
      { ticket_type_id: b.id, quantity: 1 },
    ]);
    assertOrderMoney(created, created.body.order, { subtotal: 6200, total: 6200 });
    for (const it of created.body.order.items) {
      const tt = it.ticket_type_id === a.id ? a : b;
      assert.equal(it.unit_price_cents, tt.price_cents, `unit price unchanged, ${brief(created)}`);
    }
    const paid = await mustPay(w.buyer.token, created.body.order.id);
    assertTicketMoney(paid, paid.body.tickets, {
      [a.id]: { price: 2500, fee: 0, tax: 0 },
      [b.id]: { price: 1200, fee: 0, tax: 0 },
    });
    for (const t of paid.body.tickets) {
      assert.equal(t.price_cents, t.ticket_type_id === a.id ? 2500 : 1200, `D27 ticket price unchanged, ${brief(paid)}`);
    }
    const { summary } = await ledger(w.owner.token, w.org.id);
    assert.equal(summary.gross_cents, 6200);
    assert.equal(summary.fees_cents, 0);
    assert.equal(summary.tax_cents, 0);
  });
});

describe('B5: an order is free only when total_cents is 0', () => {
  test('price 0, fee 0, any tax rate: paid at once with tickets', async () => {
    const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 0, fee_cents: 0, quantity: 5 }] });
    const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 2 }]);
    assert.equal(res.body.order.status, 'paid', brief(res));
    assert.equal(res.body.order.expires_at, null, brief(res));
    assertOrderMoney(res, res.body.order, { subtotal: 0, total: 0 });
    assert.equal(res.body.tickets.length, 2, brief(res));
    assertTicketMoney(res, res.body.tickets, { [w.types[0].id]: { price: 0, fee: 0, tax: 0 } });
  });

  test('price 0 with a fee is pending and needs payment', async () => {
    // 250 fee, 13% tax: 32.5 rounds to 33. Total 283.
    const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 0, fee_cents: 250, quantity: 5 }] });
    const tt = w.types[0];
    const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
    assert.equal(res.body.order.status, 'pending', brief(res));
    assert.equal(typeof res.body.order.expires_at, 'string', brief(res));
    assert.deepEqual(res.body.tickets, [], `D24 a pending order has no tickets, ${brief(res)}`);
    assertOrderMoney(res, res.body.order, { subtotal: 0, fees: 250, tax: 33, total: 283 });

    const paid = await mustPay(w.buyer.token, res.body.order.id);
    assert.equal(paid.body.order.status, 'paid', brief(paid));
    assertTicketMoney(paid, paid.body.tickets, { [tt.id]: { price: 0, fee: 250, tax: 33 } });
    const { items } = await ledger(w.owner.token, w.org.id);
    const pay = items.filter((e) => e.type === 'payment' && e.order_id === res.body.order.id);
    assert.deepEqual(pay.map((e) => e.amount_cents), [283], 'one payment entry of the total');
  });

  test('price 0 and fee 0 with tax 0 writes no ledger entry', async () => {
    const w = await pricedEvent({ tax_rate_bps: 0, types: [{ price_cents: 0, fee_cents: 0 }] });
    const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }]);
    assert.equal(res.body.order.status, 'paid', brief(res));
    const { items } = await ledger(w.owner.token, w.org.id);
    assert.deepEqual(items, [], 'a free order writes no ledger entry');
  });
});

describe('B1: later edits never change an existing order', () => {
  // Price 2,000, fee 100, 13%: tax round(273) = 273. Per ticket 2,373.
  const BEFORE = { price: 2000, fee: 100, tax: 273 };
  const WANT = { subtotal: 4000, fees: 200, tax: 546, total: 4746 };

  async function edit(w, tt) {
    const p = await patchTicketType(w.owner.token, w, tt.id, { price_cents: 9000, fee_cents: 700 });
    assert.equal(p.status, 200, brief(p));
    const e = await patchEvent(w.owner.token, w, { tax_rate_bps: 2500 });
    assert.equal(e.status, 200, brief(e));
  }

  test('a pending order keeps its amounts and pays the old total', async () => {
    const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 2000, fee_cents: 100 }] });
    const tt = w.types[0];
    const created = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
    await edit(w, tt);

    const read = await getOrder(w.buyer.token, created.body.order.id);
    assert.equal(read.status, 200, brief(read));
    assertOrderMoney(read, read.body.order, WANT);

    const paid = await mustPay(w.buyer.token, created.body.order.id);
    assertOrderMoney(paid, paid.body.order, WANT);
    assertTicketMoney(paid, paid.body.tickets, { [tt.id]: BEFORE });
    const { items } = await ledger(w.owner.token, w.org.id);
    const pay = items.find((e) => e.type === 'payment' && e.order_id === created.body.order.id);
    assert.equal(pay?.amount_cents, WANT.total, 'charged the amount fixed at creation');
  });

  test('a paid order and its tickets keep their amounts; a new order uses the new values', async () => {
    const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 2000, fee_cents: 100 }] });
    const tt = w.types[0];
    const first = await buy(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
    await edit(w, tt);

    const read = await getOrder(w.buyer.token, first.order.id);
    assertOrderMoney(read, read.body.order, WANT);
    assertTicketMoney(read, read.body.tickets, { [tt.id]: BEFORE });

    // New values: 9,000 + 700 at 25% = 2,425 tax. Per ticket 12,125.
    const other = await registerUser();
    const fresh = await mustOrder(other.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
    assertOrderMoney(fresh, fresh.body.order, { subtotal: 9000, fees: 700, tax: 2425, total: 12125 });
  });
});

test('B3: a waitlist promotion is priced at the current price, fee and tax rate', async () => {
  const w = await pricedEvent({ tax_rate_bps: 1000, types: [{ price_cents: 1000, fee_cents: 50, quantity: 1 }] });
  const tt = w.types[0];
  const hold = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: 1 }]);
  const waiter = await registerUser();
  const joined = await joinWaitlist(waiter.token, w.event.id, tt.id);
  assert.equal(joined.status, 201, brief(joined));

  // Now price 3,000, fee 200, 20%: tax 640. Total 3,840.
  assert.equal((await patchTicketType(w.owner.token, w, tt.id, { price_cents: 3000, fee_cents: 200 })).status, 200);
  assert.equal((await patchEvent(w.owner.token, w, { tax_rate_bps: 2000 })).status, 200);
  const c = await cancelOrder(w.buyer.token, hold.body.order.id);
  assert.equal(c.status, 200, brief(c));

  const promoted = await eventually(async () => (await ordersFor(waiter.token, w.event.id, 'pending'))[0]);
  assert.ok(promoted, 'the first in line has a pending order');
  const read = await getOrder(waiter.token, promoted.id);
  assertOrderMoney(read, read.body.order, { subtotal: 3000, fees: 200, tax: 640, total: 3840 });
  const paid = await mustPay(waiter.token, promoted.id);
  assertTicketMoney(paid, paid.body.tickets, { [tt.id]: { price: 3000, fee: 200, tax: 640 } });
});

test('CSV-imported tickets cost 0 in price, fee and tax', async () => {
  const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ name: 'Floor', price_cents: 4000, fee_cents: 300, quantity: 10 }] });
  const res = await importCsv(w.owner.token, w.org.id, w.event.id, toCsv([HEADER, ['guest.one@example.org', 'Ines Sorensen', 'Floor']]));
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.imported, 1, brief(res));
  const items = await allAttendees(w.owner.token, w.org.id, w.event.id);
  assert.equal(items.length, 1);
  assert.deepEqual(
    { p: items[0].price_paid_cents, f: items[0].fee_cents, t: items[0].tax_cents },
    { p: 0, f: 0, t: 0 },
    'imported ticket amounts',
  );
  const { summary } = await ledger(w.owner.token, w.org.id);
  assert.equal(summary.gross_cents, 0, 'an import charges nothing');
  assert.equal(summary.fees_cents, 0, 'an import charges no fee');
  assert.equal(summary.tax_cents, 0, 'an import charges no tax');
});
