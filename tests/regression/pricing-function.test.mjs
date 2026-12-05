// Unit tests for the pricing function (Addendum B, parts 1 and 2; B1, B2):
// what one ticket of each order line costs and the order's five totals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  discountForTicket,
  priceOrder,
  taxForTicket,
  totalsOfLines,
} from '../../src/modules/orders/pricing.ts';

const GA = 'ticket-type-general';
const VIP = 'ticket-type-vip';

function line(ticketTypeId, quantity, unitPriceCents, unitFeeCents = 0) {
  return { ticketTypeId, quantity, unitPriceCents, unitFeeCents };
}

function totals(priced) {
  const { subtotalCents, discountCents, feesCents, taxCents, totalCents } = priced;
  return { subtotalCents, discountCents, feesCents, taxCents, totalCents };
}

test('pricing: no fee, no tax and no code leaves the total as the sum of the prices', () => {
  const priced = priceOrder([line(GA, 3, 2500), line(VIP, 1, 10000)], 0);
  assert.deepEqual(totals(priced), {
    subtotalCents: 17500,
    discountCents: 0,
    feesCents: 0,
    taxCents: 0,
    totalCents: 17500,
  });
  assert.equal(priced.discountApplied, false);
  for (const l of priced.lines) {
    assert.equal(l.unitPricePaidCents, l.unitPriceCents);
    assert.equal(l.unitDiscountCents, 0);
    assert.equal(l.unitTaxCents, 0);
    assert.equal(l.discountEligible, false);
  }
});

test('pricing B2: tax is per ticket, rounded to the nearest cent with halves up', () => {
  // 13% of 2500 + 250 = 357.5, which rounds up to 358.
  assert.equal(taxForTicket(2500, 250, 1300), 358);
  // Just under a half rounds down, exactly a half rounds up, just over rounds up.
  assert.equal(taxForTicket(49, 0, 100), 0); // 0.49
  assert.equal(taxForTicket(50, 0, 100), 1); // 0.50
  assert.equal(taxForTicket(51, 0, 100), 1); // 0.51
  assert.equal(taxForTicket(149, 0, 100), 1); // 1.49
  assert.equal(taxForTicket(150, 0, 100), 2); // 1.50
  assert.equal(taxForTicket(0, 0, 2500), 0);
  assert.equal(taxForTicket(1, 0, 2500), 0); // 0.25
  assert.equal(taxForTicket(2, 0, 2500), 1); // 0.50
  assert.equal(taxForTicket(999, 1, 0), 0);
});

test('pricing B2: tax is rounded per ticket, not on the line or the order', () => {
  // One ticket: 13% of 105 = 13.65, which is 14. Three tickets are 42, not round(40.95) = 41.
  const priced = priceOrder([line(GA, 3, 100, 5)], 1300);
  assert.equal(priced.lines[0].unitTaxCents, 14);
  assert.deepEqual(totals(priced), {
    subtotalCents: 300,
    discountCents: 0,
    feesCents: 15,
    taxCents: 42,
    totalCents: 357,
  });
});

test('pricing: the fee is taxed and a ticket with price 0 and a fee is not free', () => {
  const priced = priceOrder([line(GA, 2, 0, 300)], 1000);
  assert.equal(priced.lines[0].unitTaxCents, 30);
  assert.deepEqual(totals(priced), {
    subtotalCents: 0,
    discountCents: 0,
    feesCents: 600,
    taxCents: 60,
    totalCents: 660,
  });
});

test('pricing: a percent discount is floor(price x value / 100) per ticket and never touches the fee', () => {
  assert.equal(discountForTicket(999, { type: 'percent', value: 15 }), 149); // 149.85
  assert.equal(discountForTicket(1, { type: 'percent', value: 99 }), 0);
  assert.equal(discountForTicket(2500, { type: 'percent', value: 100 }), 2500);
  const priced = priceOrder([line(GA, 2, 999, 100)], 1300, { type: 'percent', value: 15 });
  const [l] = priced.lines;
  assert.equal(l.unitDiscountCents, 149);
  assert.equal(l.unitPricePaidCents, 850);
  assert.equal(l.unitFeeCents, 100);
  // Tax is on the price paid plus the fee: 13% of 950 = 123.5, which is 124.
  assert.equal(l.unitTaxCents, 124);
  assert.deepEqual(totals(priced), {
    subtotalCents: 1998,
    discountCents: 298,
    feesCents: 200,
    taxCents: 248,
    totalCents: 2148,
  });
  assert.equal(priced.discountApplied, true);
});

test('pricing: an amount discount is min(value, price) per ticket', () => {
  assert.equal(discountForTicket(2500, { type: 'amount', value: 500 }), 500);
  assert.equal(discountForTicket(300, { type: 'amount', value: 500 }), 300);
  assert.equal(discountForTicket(0, { type: 'amount', value: 500 }), 0);
  const priced = priceOrder([line(GA, 3, 300, 50)], 0, { type: 'amount', value: 500 });
  assert.deepEqual(totals(priced), {
    subtotalCents: 900,
    discountCents: 900,
    feesCents: 150,
    taxCents: 0,
    totalCents: 150,
  });
});

test('pricing: a 100 percent code with no fee makes the order free', () => {
  const priced = priceOrder([line(GA, 2, 2500)], 1300, { type: 'percent', value: 100 });
  assert.equal(priced.totalCents, 0);
  assert.equal(priced.discountCents, 5000);
  assert.equal(priced.subtotalCents, 5000);
});

test('pricing: a rule limited to some ticket types discounts only those', () => {
  const rule = { type: 'percent', value: 50, ticketTypeIds: [VIP] };
  const priced = priceOrder([line(GA, 1, 1000), line(VIP, 2, 4000)], 0, rule);
  assert.equal(priced.lines[0].unitDiscountCents, 0);
  assert.equal(priced.lines[0].discountEligible, false);
  assert.equal(priced.lines[1].unitDiscountCents, 2000);
  assert.equal(priced.lines[1].discountEligible, true);
  assert.equal(priced.discountCents, 4000);
  assert.equal(priced.totalCents, 5000);
  assert.equal(priced.discountApplied, true);
});

test('pricing: a rule that covers no line of the order is reported as not applied', () => {
  const priced = priceOrder([line(GA, 1, 1000)], 0, { type: 'percent', value: 50, ticketTypeIds: [VIP] });
  assert.equal(priced.discountApplied, false);
  assert.equal(priced.discountCents, 0);
});

test('pricing: an empty or missing list of ticket types means every ticket type', () => {
  for (const ticketTypeIds of [undefined, null, []]) {
    const priced = priceOrder([line(GA, 1, 1000), line(VIP, 1, 4000)], 0, { type: 'amount', value: 100, ticketTypeIds });
    assert.equal(priced.discountCents, 200);
    assert.equal(priced.discountApplied, true);
  }
});

test('pricing: a covered line with price 0 counts as applied even though nothing is taken off', () => {
  const priced = priceOrder([line(GA, 1, 0, 100)], 0, { type: 'percent', value: 50 });
  assert.equal(priced.discountApplied, true);
  assert.equal(priced.discountCents, 0);
  assert.equal(priced.totalCents, 100);
});

test('pricing: every total is the sum over the tickets and total = subtotal - discount + fees + tax', () => {
  const rule = { type: 'percent', value: 33, ticketTypeIds: [GA] };
  const priced = priceOrder([line(GA, 7, 1999, 123), line(VIP, 4, 12345, 678)], 1475, rule);
  let subtotal = 0;
  let discount = 0;
  let fees = 0;
  let tax = 0;
  for (const l of priced.lines) {
    for (let i = 0; i < l.quantity; i += 1) {
      subtotal += l.unitPriceCents;
      discount += l.unitDiscountCents;
      fees += l.unitFeeCents;
      tax += Math.floor(((l.unitPricePaidCents + l.unitFeeCents) * 1475 + 5000) / 10000);
    }
  }
  assert.deepEqual(totals(priced), {
    subtotalCents: subtotal,
    discountCents: discount,
    feesCents: fees,
    taxCents: tax,
    totalCents: subtotal - discount + fees + tax,
  });
  assert.deepEqual(totalsOfLines(priced.lines), totals(priced));
});

test('pricing: the worst case the limits allow stays an exact whole number', () => {
  // 20,000 lines of 1,000 tickets, each at the highest price, fee and tax rate.
  const lines = [];
  for (let i = 0; i < 20_000; i += 1) lines.push(line(`type-${i}`, 1_000, 100_000_000, 100_000_000));
  const priced = priceOrder(lines, 2_500);
  assert.equal(priced.lines[0].unitTaxCents, 50_000_000);
  assert.equal(priced.totalCents, 20_000 * 1_000 * 250_000_000);
  assert.ok(Number.isSafeInteger(priced.totalCents));
});

test('pricing: values that are not whole, non-negative cents are refused', () => {
  assert.throws(() => priceOrder([line(GA, 1, 10.5)], 0));
  assert.throws(() => priceOrder([line(GA, 1, -1)], 0));
  assert.throws(() => priceOrder([line(GA, 1, 100, -1)], 0));
  assert.throws(() => priceOrder([line(GA, 0, 100)], 0));
  assert.throws(() => priceOrder([line(GA, 1.5, 100)], 0));
  assert.throws(() => priceOrder([line(GA, 1, 100)], -1));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 2501));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 12.5));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 0, { type: 'percent', value: 101 }));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 0, { type: 'percent', value: 0 }));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 0, { type: 'amount', value: 0 }));
  assert.throws(() => priceOrder([line(GA, 1, 100)], 0, { type: 'half', value: 1 }));
  assert.throws(() => totalsOfLines([{ quantity: 1, unitPriceCents: 100, unitDiscountCents: 101, unitFeeCents: 0, unitTaxCents: 0 }]));
});
