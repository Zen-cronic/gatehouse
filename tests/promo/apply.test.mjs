// Addendum B parts 1 and 2: what a code takes off. Hand-worked numbers:
//   percent: discount per ticket = floor(price x value / 100)
//   amount:  discount per ticket = min(value, price)
// only on eligible ticket types, never on fees, and tax after the discount.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  assertOrderMoney, assertTicketMoney, brief, expectErr, mustOrder, order, mustPay, mustPromo, pricedEvent, readPromo,
} from '../helpers/pricing.mjs';

async function priced(c) {
  const w = await pricedEvent({ tax_rate_bps: c.rate, types: [{ price_cents: c.price, fee_cents: c.fee, quantity: 20 }] });
  const p = await mustPromo(w.owner.token, w, { discount_type: c.type, discount_value: c.value });
  return { w, tt: w.types[0], p };
}

const CASES = [
  // 25% of 2,500 = 625 off, 1,875 paid. Tax round((1,875 + 150) x 13%) = round(263.25) = 263.
  { name: 'percent 25 with fee and tax; tax is on the discounted price', type: 'percent', value: 25, price: 2500, fee: 150, rate: 1300, qty: 2, off: 625, tax: 263 },
  // 15% of 999 = 149.85, floored to 149. 850 paid.
  { name: 'percent rounds the discount down: 15% of 999 is 149', type: 'percent', value: 15, price: 999, fee: 0, rate: 0, qty: 1, off: 149, tax: 0 },
  // 33% of 101 = 33.33, floored to 33. 68 paid. Tax round(68 x 10%) = round(6.8) = 7.
  { name: 'percent 33 of 101 is 33, tax on 68', type: 'percent', value: 33, price: 101, fee: 0, rate: 1000, qty: 3, off: 33, tax: 7 },
  // 500 off 2,000. Tax round(1,500 x 13%) = 195.
  { name: 'amount 500 off a 2,000 ticket', type: 'amount', value: 500, price: 2000, fee: 0, rate: 1300, qty: 2, off: 500, tax: 195 },
  // min(5,000, 2,000) = 2,000. Price paid 0, fee 100 kept, tax round(100 x 10%) = 10.
  { name: 'amount larger than the price stops at the price; the fee is never discounted', type: 'amount', value: 5000, price: 2000, fee: 100, rate: 1000, qty: 1, off: 2000, tax: 10 },
  // 100% of 1,200 = 1,200 off. Fee 300 kept. Tax round(300 x 25%) = 75.
  { name: 'percent 100 leaves the fee and its tax', type: 'percent', value: 100, price: 1200, fee: 300, rate: 2500, qty: 2, off: 1200, tax: 75 },
];

describe('discount per ticket', () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const { w, tt, p } = await priced(c);
      const created = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: tt.id, quantity: c.qty }], { promo: p.code });
      const paidPrice = c.price - c.off;
      const want = {
        subtotal: c.price * c.qty,
        discount: c.off * c.qty,
        fees: c.fee * c.qty,
        tax: c.tax * c.qty,
        total: (paidPrice + c.fee + c.tax) * c.qty,
      };
      assertOrderMoney(created, created.body.order, want);
      assert.equal(created.body.order.status, 'pending', brief(created));
      const paid = await mustPay(w.buyer.token, created.body.order.id);
      assertOrderMoney(paid, paid.body.order, want);
      assertTicketMoney(paid, paid.body.tickets, { [tt.id]: { price: paidPrice, fee: c.fee, tax: c.tax } });
    });
  }
});

test('only eligible ticket types are discounted', async () => {
  // 10% tax. A: 2,000 x2, eligible, 10% off = 200 each, 1,800 paid, tax 180.
  // B: 1,000 x1, not eligible, tax 100.
  // subtotal 5,000, discount 400, fees 0, tax 460, total 5,060.
  const w = await pricedEvent({ tax_rate_bps: 1000, types: [{ price_cents: 2000 }, { price_cents: 1000 }] });
  const [a, b] = w.types;
  const p = await mustPromo(w.owner.token, w, { discount_type: 'percent', discount_value: 10, ticket_type_ids: [a.id] });
  const created = await mustOrder(w.buyer.token, w.event.id, [
    { ticket_type_id: a.id, quantity: 2 },
    { ticket_type_id: b.id, quantity: 1 },
  ], { promo: p.code });
  const want = { subtotal: 5000, discount: 400, fees: 0, tax: 460, total: 5060 };
  assertOrderMoney(created, created.body.order, want);
  const paid = await mustPay(w.buyer.token, created.body.order.id);
  assertTicketMoney(paid, paid.body.tickets, {
    [a.id]: { price: 1800, fee: 0, tax: 180 },
    [b.id]: { price: 1000, fee: 0, tax: 100 },
  });
});

test('omitted ticket_type_ids discounts every ticket type of the event', async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }, { price_cents: 1000 }] });
  const [a, b] = w.types;
  const p = await mustPromo(w.owner.token, w, { discount_type: 'amount', discount_value: 300 });
  const res = await mustOrder(w.buyer.token, w.event.id, [
    { ticket_type_id: a.id, quantity: 1 },
    { ticket_type_id: b.id, quantity: 1 },
  ], { promo: p.code });
  assertOrderMoney(res, res.body.order, { subtotal: 3000, discount: 600, total: 2400 });
});

test('B10: a code is matched without regard to case', async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }] });
  const p = await mustPromo(w.owner.token, w, { discount_type: 'amount', discount_value: 250 });
  const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code.toLowerCase() });
  assertOrderMoney(res, res.body.order, { subtotal: 2000, discount: 250, total: 1750 });
  assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1);
});

test('B5: a 100 percent code on a ticket with no fee makes a paid free order that counts', async () => {
  const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 1500, fee_cents: 0 }] });
  const p = await mustPromo(w.owner.token, w, { discount_type: 'percent', discount_value: 100, max_redemptions: 1 });
  const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 2 }], { promo: p.code });
  assert.equal(res.body.order.status, 'paid', brief(res));
  assert.equal(res.body.order.expires_at, null, brief(res));
  assertOrderMoney(res, res.body.order, { subtotal: 3000, discount: 3000, total: 0 });
  assert.equal(res.body.tickets.length, 2, brief(res));
  assertTicketMoney(res, res.body.tickets, { [w.types[0].id]: { price: 0, fee: 0, tax: 0 } });
  assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 1, 'the free order counts');
  const other = await registerUser();
  const again = await order(other.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }], { promo: p.code });
  expectErr(again, 409, 'promo_code_exhausted');
});

test('an order without a code is not discounted while a code exists', async () => {
  const w = await pricedEvent({ types: [{ price_cents: 2000 }] });
  const p = await mustPromo(w.owner.token, w, { discount_type: 'percent', discount_value: 50 });
  const res = await mustOrder(w.buyer.token, w.event.id, [{ ticket_type_id: w.types[0].id, quantity: 1 }]);
  assertOrderMoney(res, res.body.order, { subtotal: 2000, total: 2000 });
  assert.equal((await readPromo(w.owner.token, w, p.id)).redemptions, 0);
});
