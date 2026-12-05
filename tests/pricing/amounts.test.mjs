// Addendum B part 2: what a ticket costs. Every expected number below was
// worked out by hand from the addendum's formulas (B1, B2):
//   tax per ticket = (price_paid + fee) x rate / 10,000, nearest cent, halves up
//   total = subtotal - discount + fees + tax, each the sum over the tickets
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import {
  assertOrderMoney, assertTicketMoney, brief, ledger, mustOrder, mustPay, pricedEvent,
} from '../helpers/pricing.mjs';

// One ticket type per case. price, fee, rate, quantity; then the hand-worked
// tax per ticket.
const CASES = [
  { name: 'exactly half a cent rounds up: 150 x 13% = 19.5', price: 100, fee: 50, rate: 1300, qty: 1, tax: 20 },
  { name: 'just below half: 73 x 13% = 9.49', price: 73, fee: 0, rate: 1300, qty: 1, tax: 9 },
  { name: 'just above half: 127 x 13% = 16.51', price: 127, fee: 0, rate: 1300, qty: 1, tax: 17 },
  { name: 'half a cent on a small amount: 15 x 10% = 1.5', price: 15, fee: 0, rate: 1000, qty: 1, tax: 2 },
  { name: 'below half on a small amount: 14 x 10% = 1.4', price: 14, fee: 0, rate: 1000, qty: 1, tax: 1 },
  { name: 'rate 0 means no tax', price: 2500, fee: 300, rate: 0, qty: 2, tax: 0 },
  { name: 'rate 2,500 (25%): 2,100 x 25% = 525', price: 1999, fee: 101, rate: 2500, qty: 3, tax: 525 },
  { name: 'fee with price 0: 250 x 13% = 32.5', price: 0, fee: 250, rate: 1300, qty: 2, tax: 33 },
  { name: 'per ticket, not per order: 3 x round(2,650 x 13%) = 3 x 345', price: 2500, fee: 150, rate: 1300, qty: 3, tax: 345 },
];

describe('B1, B2: one ticket type, amounts on the order and its tickets', () => {
  for (const c of CASES) {
    test(`B2: ${c.name}`, async () => {
      const w = await pricedEvent({ tax_rate_bps: c.rate, types: [{ price_cents: c.price, fee_cents: c.fee, quantity: 10 }] });
      const tt = w.types[0];
      const created = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: c.qty }]);
      const want = {
        subtotal: c.price * c.qty,
        fees: c.fee * c.qty,
        tax: c.tax * c.qty,
        total: (c.price + c.fee + c.tax) * c.qty,
      };
      // B1: the amounts are on the order from creation.
      assertOrderMoney(created, created.body.order, want);
      assert.equal(created.body.order.total_cents > 0, true, brief(created));
      assert.equal(created.body.order.status, 'pending', `a total above 0 is not free, ${brief(created)}`);

      const paid = await mustPay(w.buyer.token, created.body.order.id);
      assertOrderMoney(paid, paid.body.order, want);
      assert.equal(paid.body.tickets.length, c.qty, brief(paid));
      assertTicketMoney(paid, paid.body.tickets, { [tt.id]: { price: c.price, fee: c.fee, tax: c.tax } });
    });
  }
});

describe('several ticket types in one order', () => {
  // Rate 13%.
  //   A: price 2,500, fee 150, x3. Tax (2,650 x 0.13 = 344.5) 345 each.
  //   B: price 1,999, fee 0,   x2. Tax (1,999 x 0.13 = 259.87) 260 each.
  //   C: price 0,     fee 99,  x1. Tax (99 x 0.13 = 12.87) 13.
  // subtotal 7,500 + 3,998 + 0 = 11,498; fees 450 + 0 + 99 = 549;
  // tax 1,035 + 520 + 13 = 1,568; total 13,615.
  const WANT = { subtotal: 11498, discount: 0, fees: 549, tax: 1568, total: 13615 };

  async function world() {
    return pricedEvent({
      tax_rate_bps: 1300,
      types: [
        { price_cents: 2500, fee_cents: 150, quantity: 20 },
        { price_cents: 1999, fee_cents: 0, quantity: 20 },
        { price_cents: 0, fee_cents: 99, quantity: 20 },
      ],
    });
  }

  test('B1: each amount is the sum over the tickets, total = subtotal - discount + fees + tax', async () => {
    const w = await world();
    const [a, b, c] = w.types;
    const items = [
      { ticket_type_id: a.id, quantity: 3 },
      { ticket_type_id: b.id, quantity: 2 },
      { ticket_type_id: c.id, quantity: 1 },
    ];
    const created = await mustOrder(w.buyer.token, w.event.id, items);
    assertOrderMoney(created, created.body.order, WANT);

    const paid = await mustPay(w.buyer.token, created.body.order.id);
    assertOrderMoney(paid, paid.body.order, WANT);
    assert.equal(paid.body.tickets.length, 6, brief(paid));
    assertTicketMoney(paid, paid.body.tickets, {
      [a.id]: { price: 2500, fee: 150, tax: 345 },
      [b.id]: { price: 1999, fee: 0, tax: 260 },
      [c.id]: { price: 0, fee: 99, tax: 13 },
    });
    const sum = (k) => paid.body.tickets.reduce((s, t) => s + t[k], 0);
    assert.equal(sum('price_paid_cents'), WANT.subtotal, 'tickets add up to the subtotal');
    assert.equal(sum('fee_cents'), WANT.fees, 'tickets add up to the fees');
    assert.equal(sum('tax_cents'), WANT.tax, 'tickets add up to the tax');
  });

  test('split lines for the same ticket type price the same', async () => {
    const w = await world();
    const [a, b, c] = w.types;
    const items = [
      { ticket_type_id: a.id, quantity: 1 },
      { ticket_type_id: b.id, quantity: 2 },
      { ticket_type_id: a.id, quantity: 2 },
      { ticket_type_id: c.id, quantity: 1 },
    ];
    const created = await mustOrder(w.buyer.token, w.event.id, items);
    assertOrderMoney(created, created.body.order, WANT);
  });

  test('GET /api/orders/{id} and the payment ledger entry show the same total', async () => {
    const w = await world();
    const [a, b, c] = w.types;
    const created = await mustOrder(w.buyer.token, w.event.id, [
      { ticket_type_id: a.id, quantity: 3 },
      { ticket_type_id: b.id, quantity: 2 },
      { ticket_type_id: c.id, quantity: 1 },
    ]);
    const orderId = created.body.order.id;
    await mustPay(w.buyer.token, orderId);

    const read = await api('GET', `/api/orders/${orderId}`, { token: w.buyer.token });
    assert.equal(read.status, 200, brief(read));
    assertOrderMoney(read, read.body.order, WANT);

    const asOwner = await api('GET', `/api/orders/${orderId}`, { token: w.owner.token });
    assert.equal(asOwner.status, 200, brief(asOwner));
    assertOrderMoney(asOwner, asOwner.body.order, WANT);

    const { items, summary } = await ledger(w.owner.token, w.org.id);
    const payments = items.filter((e) => e.order_id === orderId && e.type === 'payment');
    assert.equal(payments.length, 1, 'one payment entry');
    assert.equal(payments[0].amount_cents, WANT.total, 'a payment entry is the order total_cents');
    assert.equal(summary.gross_cents, WANT.total, 'gross is the total of paid orders');
    assert.equal(summary.fees_cents, WANT.fees, 'fees charged and not refunded');
    assert.equal(summary.tax_cents, WANT.tax, 'tax charged and not refunded');
  });
});
