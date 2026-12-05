// Journey 2, part 2: a hold with a promo code lapses (base expiry, waitlist,
// Addendum B 1 and 2). The lapse releases the redemption and the stock; the
// freed ticket goes to the first person waiting, at the current price, with no
// code. Runs only against a stack with ORDER_HOLD_SECONDS between 1 and 5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, order, pay, getOrder, mustPromo, api, promosPath, evPath, joinWaitlist, waitlistMe, walk,
  eventually, expectErr, expectOk, taxOf, uniq, expiryGate, HOLD_SECONDS,
} from '../helpers/combined.mjs';

const BPS = 1300;

test('J2: a lapsed hold releases its redemption and its unit, and the first person waiting gets it at the current price with no code', { skip: expiryGate }, async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Orchard Lane Cinema Club');
  const { event, tt: [late, matinee] } = await newEvent(owner.token, org.id, {
    tax_rate_bps: BPS,
    types: [{ name: 'Late Show', price_cents: 2000, fee_cents: 300, quantity: 1 }, { name: 'Matinee', price_cents: 1500, fee_cents: 100, quantity: 5 }],
  });
  const code = await mustPromo(owner.token, org.id, event.id, { code: `late-${uniq('l').slice(-6)}`, discount_type: 'percent', discount_value: 25, max_redemptions: 1 });
  const [xavier, yara, zeno] = [await person('x'), await person('y'), await person('z')];

  // Setup is done; from here the hold's clock runs, so the next calls are only the ones the journey needs.
  const held = expectOk(await order(xavier.token, event.id, [{ ticket_type_id: late.id, quantity: 1 }], { promo: code.code }), 201, 'order with code');
  // Base "Waitlist": joining needs remaining 0; positions are first come, first served.
  assert.equal(expectOk(await joinWaitlist(yara.token, event.id, late.id), 201, 'yara joins').position, 1);
  assert.equal(expectOk(await joinWaitlist(zeno.token, event.id, late.id), 201, 'zeno joins').position, 2);
  const patched = await api('PATCH', `${evPath(org.id, event.id)}/ticket-types/${late.id}`, { token: owner.token, body: { price_cents: 2400 } });
  expectOk(patched, 200, 'raise the price');
  const patchedBeforeLapse = Date.parse(patched.headers.get('date')) < Date.parse(held.order.expires_at);

  // Addendum B 2, "Changing a ticket type's price or fee ... never changes orders that already exist."
  const pct = Math.floor((2000 * 25) / 100);
  const xTax = taxOf(1500, 300, BPS);
  const xTotals = [2000, pct, 300, xTax, 1500 + 300 + xTax];
  const before = expectOk(await getOrder(xavier.token, held.order.id), 200).order;
  assert.deepEqual([before.subtotal_cents, before.discount_cents, before.fees_cents, before.tax_cents, before.total_cents], xTotals);

  // Base "Unpaid orders past expires_at become expired, and their inventory is released."
  const expired = await eventually(async () => {
    const r = await getOrder(xavier.token, held.order.id);
    return r.body?.order?.status === 'expired' ? r.body.order : null;
  }, (HOLD_SECONDS + 15) * 1000);
  assert.ok(expired, 'the order expires');
  assert.deepEqual([expired.subtotal_cents, expired.discount_cents, expired.total_cents], [xTotals[0], xTotals[1], xTotals[4]]);
  // Base "Paying ... after expires_at returns 409 invalid_order_state"
  expectErr(await pay(xavier.token, held.order.id), 409, 'invalid_order_state', 'pay after lapse');

  // Base "the first person in line automatically gets a pending order for 1 ticket"; B3 and
  // Addendum B 1, "Waitlist promotions never use promo codes."
  const promoted = await eventually(async () => {
    const { items } = await walk(yara.token, '/api/me/orders');
    return items.find((o) => o.event_id === event.id) ?? null;
  }, 15000);
  assert.ok(promoted, 'yara is promoted');
  assert.equal(promoted.status, 'pending');
  // The promoted order has its own short hold, so it is paid before any other check.
  const paid = expectOk(await pay(yara.token, promoted.id), 200, 'yara pays');
  const price = patchedBeforeLapse ? 2400 : promoted.subtotal_cents;
  const tax = taxOf(price, 300, BPS);
  assert.deepEqual(
    [promoted.subtotal_cents, promoted.discount_cents, promoted.fees_cents, promoted.tax_cents, promoted.total_cents],
    [price, 0, 300, tax, price + 300 + tax],
    'current price and fee, current tax rate, no discount',
  );
  expectErr(await waitlistMe(yara.token, event.id, late.id), 404, 'not_found', 'yara left the list');
  assert.equal(expectOk(await waitlistMe(zeno.token, event.id, late.id), 200).position, 1, 'zeno moves up');

  // Addendum B 1, "If the order expires ... the redemption is released: the count goes down by one, and the user can use the code again."
  const list = expectOk(await api('GET', `${promosPath(org.id, event.id)}?limit=100`, { token: owner.token }), 200);
  assert.equal(list.items.find((p) => p.id === code.id).redemptions, 0);
  // The unit is yara's, so the code is fine but the stock is not: sold_out, not a promo error (B4).
  expectErr(await order(xavier.token, event.id, [{ ticket_type_id: late.id, quantity: 1 }], { promo: code.code }), 409, 'sold_out', 'late show is sold to yara');
  const reuse = expectOk(await order(xavier.token, event.id, [{ ticket_type_id: matinee.id, quantity: 1 }], { promo: code.code }), 201, 'reuse on matinee');
  assert.equal(reuse.order.discount_cents, Math.floor((1500 * 25) / 100));

  assert.equal(paid.tickets.length, 1);
  assert.deepEqual([paid.tickets[0].price_paid_cents, paid.tickets[0].fee_cents, paid.tickets[0].tax_cents], [price, 300, tax]);
});
