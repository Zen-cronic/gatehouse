// Journey 2, part 1: promo codes with fees and tax (Addendum B 1 and 2).
// A percent code limited to one ticket type and an amount code for every type;
// the discount comes off the price before fee and tax; once per user; and the
// maximum holds under 20 buyers at once. The lapsing hold and the waitlist are
// in j2-promo-waitlist.expiry.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, people, newOrg, newEvent, order, pay, cancelOrder, getOrder, refund, mustPromo, api, promosPath, ledger,
  assertBalanced, expectErr, expectOk, taxOf, together, uniq,
} from '../helpers/combined.mjs';

const BPS = 1300;

async function world() {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Bellwether Street Theatre');
  const { event, tt: [stalls, balcony, standing] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS,
    types: [
      { name: 'Stalls', price_cents: 2999, fee_cents: 250, quantity: 200, max_per_order: 10 },
      { name: 'Balcony', price_cents: 5000, fee_cents: 0, quantity: 200 },
      { name: 'Standing', price_cents: 800, fee_cents: 100, quantity: 200 },
    ],
  });
  return { owner, org, event, stalls, balcony, standing };
}

const totals = (o) => [o.subtotal_cents, o.discount_cents, o.fees_cents, o.tax_cents, o.total_cents];

test('J2: a percent code limited to one type and an amount code discount the price before fee and tax', async () => {
  const w = await world();
  const pct = await mustPromo(w.owner.token, w.org.id, w.event.id, {
    code: `stalls-${uniq('p').slice(-6)}`, discount_type: 'percent', discount_value: 15, ticket_type_ids: [w.stalls.id],
  });
  // Addendum B 1, "Matched without regard to case, and returned in upper case"
  assert.equal(pct.code, pct.code.toUpperCase());
  assert.equal(pct.redemptions, 0);
  const amt = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: `flat-${uniq('a').slice(-6)}`, discount_type: 'amount', discount_value: 1000 });

  // Addendum B 2, "A promo discount per ticket is floor(price_cents x discount_value / 100) for percent ... It only applies to tickets of eligible ticket types."
  const buyer = await person('buyer');
  const items = [{ ticket_type_id: w.stalls.id, quantity: 2 }, { ticket_type_id: w.balcony.id, quantity: 1 }];
  const made = expectOk(await order(buyer.token, w.event.id, items, { promo: pct.code.toLowerCase() }), 201, 'percent order');
  const stallsPaid = 2999 - Math.floor((2999 * 15) / 100); // 2550
  const stallsTax = taxOf(stallsPaid, 250, BPS); // 364
  const balconyTax = taxOf(5000, 0, BPS); // 650
  assert.deepEqual([stallsPaid, stallsTax, balconyTax], [2550, 364, 650]);
  assert.deepEqual(totals(made.order), [2 * 2999 + 5000, 2 * 449, 2 * 250, 2 * stallsTax + balconyTax, 11978]);
  const paid = expectOk(await pay(buyer.token, made.order.id), 200, 'pay percent order');
  const money = paid.tickets.map((t) => [t.ticket_type_id === w.stalls.id ? 'stalls' : 'balcony', t.price_paid_cents, t.fee_cents, t.tax_cents]).sort();
  // "Promo codes never discount fees."
  assert.deepEqual(money, [['balcony', 5000, 0, 650], ['stalls', 2550, 250, 364], ['stalls', 2550, 250, 364]]);

  // Addendum B 1, "doesn't apply to any ticket type in the order returns 400 invalid_promo_code"
  const other = await person('buyer');
  const notCovered = await order(other.token, w.event.id, [{ ticket_type_id: w.balcony.id, quantity: 1 }], { promo: pct.code });
  expectErr(notCovered, 400, 'invalid_promo_code', 'code limited to another type');
  const unknown = await order(other.token, w.event.id, [{ ticket_type_id: w.balcony.id, quantity: 1 }], { promo: 'NO-SUCH-CODE' });
  expectErr(unknown, 400, 'invalid_promo_code');
  assert.equal(notCovered.body.error.message, unknown.body.error.message, '"All four cases use the same message"');

  // Amount code: min(discount_value, price_cents); a ticket made price 0 by a code still pays fee and tax.
  const a = expectOk(await order(other.token, w.event.id, [
    { ticket_type_id: w.stalls.id, quantity: 1 }, { ticket_type_id: w.standing.id, quantity: 1 },
  ], { promo: amt.code }), 201, 'amount order');
  const sTax = taxOf(1999, 250, BPS); // 2249 x 0.13 = 292.37, so 292
  const standingTax = taxOf(0, 100, BPS); // 13
  assert.deepEqual(totals(a.order), [2999 + 800, 1000 + 800, 250 + 100, sTax + standingTax, 1999 + 250 + sTax + 0 + 100 + standingTax]);
  // Addendum B 2, "An order is free only when its total_cents is 0. A ticket with price 0 but a fee is not free."
  assert.equal(a.order.status, 'pending');
  const ap = expectOk(await pay(other.token, a.order.id), 200, 'pay amount order');
  const standingTicket = ap.tickets.find((t) => t.ticket_type_id === w.standing.id);
  assert.deepEqual([standingTicket.price_paid_cents, standingTicket.fee_cents, standingTicket.tax_cents], [0, 100, 13]);

  // A refund of a discounted ticket returns price paid plus tax, never the list price or the fee.
  const stallsTicket = ap.tickets.find((t) => t.ticket_type_id === w.stalls.id);
  const r = expectOk(await refund(w.owner.token, w.org.id, a.order.id, [stallsTicket.id]), 201, 'refund discounted ticket');
  assert.equal(r.refund.amount_cents, 1999 + sTax);
  const rs = expectOk(await refund(w.owner.token, w.org.id, a.order.id, [standingTicket.id]), 201, 'refund price-0 ticket');
  assert.equal(rs.refund.amount_cents, 13, 'price 0 plus tax 13; the fee stays');

  // "Refunds never release a redemption."
  const list = expectOk(await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=100`, { token: w.owner.token }), 200, 'list promos');
  const counts = Object.fromEntries(list.items.map((p) => [p.id, p.redemptions]));
  assert.deepEqual([counts[pct.id], counts[amt.id]], [1, 1]);
  const l = await ledger(w.owner.token, w.org.id);
  assert.equal(l.summary.gross_cents, 11978 + a.order.total_cents);
  assert.equal(l.summary.fees_cents, 500 + 350, 'fees stay charged after refunds');
  assert.equal(l.summary.tax_cents, 2 * stallsTax + balconyTax + sTax + standingTax - sTax - standingTax);
  assertBalanced(l);
});

test('J2: each user redeems a code once while their order is pending or paid; a cancel releases it', async () => {
  const w = await world();
  const code = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: `once-${uniq('o').slice(-6)}`, discount_type: 'percent', discount_value: 10 });
  const buyer = await person('buyer');
  const line = [{ ticket_type_id: w.balcony.id, quantity: 1 }];
  const first = expectOk(await order(buyer.token, w.event.id, line, { promo: code.code }), 201, 'first');
  // "A second order by the same user with the same code returns 409 promo_code_already_used, as long as their first order is pending"
  expectErr(await order(buyer.token, w.event.id, line, { promo: code.code }), 409, 'promo_code_already_used', 'while pending');
  // "If the order ... is cancelled before it is paid, the redemption is released"
  expectOk(await cancelOrder(buyer.token, first.order.id), 200, 'cancel');
  const again = expectOk(await order(buyer.token, w.event.id, line, { promo: code.code }), 201, 'after cancel');
  assert.equal(again.order.discount_cents, 500);
  expectOk(await pay(buyer.token, again.order.id), 200, 'pay');
  expectErr(await order(buyer.token, w.event.id, line, { promo: code.code }), 409, 'promo_code_already_used', 'after paying');
  // Without the code the same user can still buy at full price.
  const plain = expectOk(await order(buyer.token, w.event.id, line), 201, 'no code');
  assert.deepEqual(totals(plain.order), [5000, 0, 0, 650, 5650]);
  assert.equal((await getOrder(buyer.token, first.order.id)).body.order.status, 'cancelled');
});

test('J2: under 20 buyers at once exactly max_redemptions orders get the code, and one user never redeems twice', async () => {
  const w = await world();
  const limited = await mustPromo(w.owner.token, w.org.id, w.event.id, {
    code: `max5-${uniq('m').slice(-6)}`, discount_type: 'amount', discount_value: 300, max_redemptions: 5, ticket_type_ids: [w.stalls.id],
  });
  const buyers = await people(20, 'rush');
  // Addendum B 1, "max_redemptions must never be exceeded ... even when many orders with the same code arrive at once"
  const res = await together(20, (i) => order(buyers[i].token, w.event.id, [{ ticket_type_id: w.stalls.id, quantity: 2 }], { promo: limited.code }));
  const won = res.filter((r) => r.status === 201);
  assert.equal(won.length, 5, `exactly 5 orders redeem, got ${res.map((r) => r.status).join(',')}`);
  for (const r of res.filter((x) => x.status !== 201)) expectErr(r, 409, 'promo_code_exhausted');
  // "Each order with a code counts as one redemption, however many tickets it has."
  const tax = taxOf(2699, 250, BPS);
  for (const r of won) assert.deepEqual(totals(r.body.order), [5998, 600, 500, 2 * tax, 5998 - 600 + 500 + 2 * tax]);
  const read = expectOk(await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=100`, { token: w.owner.token }), 200);
  assert.equal(read.items.find((p) => p.id === limited.id).redemptions, 5);
  // Lowering the maximum below the count is refused (Addendum B 1 Editing).
  expectErr(await api('PATCH', `${promosPath(w.org.id, w.event.id)}/${limited.id}`, { token: w.owner.token, body: { max_redemptions: 4 } }), 409, 'max_redemptions_below_used');

  // One user, 10 orders at once with an unlimited code: one redemption.
  const open = await mustPromo(w.owner.token, w.org.id, w.event.id, { code: `solo-${uniq('s').slice(-6)}`, discount_type: 'percent', discount_value: 50 });
  const solo = await person('solo');
  const burst = await together(10, () => order(solo.token, w.event.id, [{ ticket_type_id: w.balcony.id, quantity: 1 }], { promo: open.code }));
  assert.equal(burst.filter((r) => r.status === 201).length, 1, `one order wins, got ${burst.map((r) => r.status).join(',')}`);
  for (const r of burst.filter((x) => x.status !== 201)) expectErr(r, 409, 'promo_code_already_used');
  const read2 = expectOk(await api('GET', `${promosPath(w.org.id, w.event.id)}?limit=100`, { token: w.owner.token }), 200);
  assert.equal(read2.items.find((p) => p.id === open.id).redemptions, 1);
});
