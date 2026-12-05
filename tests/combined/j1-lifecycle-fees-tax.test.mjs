// Journey 1: the base lifecycle with fees and tax (base spec + Addendum B 2).
// An org sells a ticket type with a fee on an event with a tax rate; two buyers
// order and pay, one ticket is checked in, another refunded, then the event is
// cancelled. Every amount is checked to the cent at each step, against the
// order totals, the tickets, the ledger entries and the ledger summary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, order, pay, getOrder, refund, cancelEvent, checkIn, ledger, assertBalanced,
  expectErr, expectOk, taxOf,
} from '../helpers/combined.mjs';

const PRICE = 4000;
const FEE = 350;
const BPS = 1300;
// Addendum B 2, "tax_cents: (price_paid_cents + fee_cents) x tax_rate_bps / 10,000, rounded to the nearest cent, with halves rounded up"
const TAX = taxOf(PRICE, FEE, BPS); // 4350 x 0.13 = 565.5, so 566
const EACH = PRICE + FEE + TAX; // 4916

test('J1: price, fee and tax flow through payment, check-in, refund and event cancellation to the cent', async () => {
  assert.equal(TAX, 566, 'a half cent rounds up');
  const owner = await person('owner');
  const org = await newOrg(owner, 'Cedar Wharf Music Hall');
  const { event, tt: [ga] } = await newEvent(owner.token, org.id, { tax_rate_bps: BPS, types: [{ name: 'Floor', price_cents: PRICE, fee_cents: FEE, quantity: 10 }] });
  // Addendum B 2, "Public ticket type responses include fee_cents, and public event responses include tax_rate_bps"
  assert.equal(event.tax_rate_bps, BPS);
  assert.equal(ga.fee_cents, FEE);

  const alice = await person('buyer');
  const bruno = await person('buyer');
  const lena = await person('buyer');

  // Base "Creating an order" + Addendum B 2 "Orders return subtotal_cents, discount_cents, fees_cents, tax_cents and total_cents"
  const made = expectOk(await order(alice.token, event.id, [{ ticket_type_id: ga.id, quantity: 3 }]), 201, 'order of 3');
  const o = made.order;
  assert.equal(o.status, 'pending');
  assert.deepEqual(
    [o.subtotal_cents, o.discount_cents, o.fees_cents, o.tax_cents, o.total_cents],
    [3 * PRICE, 0, 3 * FEE, 3 * TAX, 3 * EACH],
    'the five totals at creation',
  );

  // Base "A successful payment writes one payment ledger entry for the order total and issues one ticket per unit bought"
  const paid = expectOk(await pay(alice.token, o.id), 200, 'pay');
  assert.equal(paid.order.status, 'paid');
  assert.equal(paid.order.total_cents, 3 * EACH);
  assert.equal(paid.tickets.length, 3);
  for (const t of paid.tickets) {
    // Addendum B 2, "Each ticket ... stores these values, which never change afterwards"
    assert.deepEqual([t.price_paid_cents, t.fee_cents, t.tax_cents, t.status], [PRICE, FEE, TAX, 'valid']);
  }
  const [ta, tb, tc] = paid.tickets;
  // Base "Paying an order that is not pending returns 409 invalid_order_state"
  expectErr(await pay(alice.token, o.id), 409, 'invalid_order_state', 'second payment');

  const second = expectOk(await order(bruno.token, event.id, [{ ticket_type_id: ga.id, quantity: 1 }]), 201, 'order of 1');
  expectOk(await pay(bruno.token, second.order.id), 200, 'pay second');
  // A third order stays pending; cancelling the event must cancel it and write nothing.
  const pendingOrder = expectOk(await order(lena.token, event.id, [{ ticket_type_id: ga.id, quantity: 2 }]), 201, 'pending order').order;

  let l = await ledger(owner.token, org.id);
  assert.deepEqual(l.items.map((e) => [e.type, e.order_id, e.amount_cents]).sort(), [
    ['payment', o.id, 3 * EACH], ['payment', second.order.id, EACH],
  ].sort(), 'Addendum B 2, "A payment entry is the order\'s total_cents"');
  assert.deepEqual(
    [l.summary.gross_cents, l.summary.refunded_cents, l.summary.net_cents, l.summary.fees_cents, l.summary.tax_cents],
    [4 * EACH, 0, 4 * EACH, 4 * FEE, 4 * TAX],
  );
  assertBalanced(l, 'after two payments');

  // Base "Check-in": a valid ticket becomes checked_in
  const inA = expectOk(await checkIn(owner.token, org.id, event.id, ta.code), 200, 'check in A');
  assert.equal(inA.ticket.status, 'checked_in');
  // Base "A checked-in ticket returns 409 ticket_checked_in. If any ticket fails, nothing is refunded."
  expectErr(await refund(owner.token, org.id, o.id, [tb.id, ta.id]), 409, 'ticket_checked_in', 'refund with a checked-in ticket');

  // Addendum B 2 Refunds, "A refund returns each ticket's price_paid_cents + tax_cents. Fees are not refunded."
  const r1 = expectOk(await refund(owner.token, org.id, o.id, [tb.id]), 201, 'refund B');
  assert.equal(r1.refund.amount_cents, PRICE + TAX, 'refund amount is price paid plus tax');
  assert.equal(r1.order.status, 'partially_refunded');
  // Base "A ticket that is already void returns 409 already_refunded"
  expectErr(await refund(owner.token, org.id, o.id, [tb.id]), 409, 'already_refunded', 'refund B again');

  l = await ledger(owner.token, org.id);
  // Addendum B 2 Ledger, "summary gains fees_cents and tax_cents: the fees and tax that have been charged and not refunded"
  assert.deepEqual(
    [l.summary.gross_cents, l.summary.refunded_cents, l.summary.net_cents, l.summary.fees_cents, l.summary.tax_cents],
    [4 * EACH, PRICE + TAX, 4 * EACH - PRICE - TAX, 4 * FEE, 3 * TAX],
  );
  assertBalanced(l, 'after one refund');

  // Base "Cancelling an event voids every ticket ... refunds every one of them that was paid for"
  // Addendum B 2, "Cancelling an event refunds everything paid, fees included"
  const cancelled = expectOk(await cancelEvent(owner.token, org.id, event.id), 200, 'cancel event');
  assert.equal(cancelled.event.status, 'cancelled');

  const after = expectOk(await getOrder(alice.token, o.id), 200, 'read order');
  assert.equal(after.order.status, 'refunded', 'D33: an order whose tickets are all void becomes refunded');
  // The five totals never change after creation (Addendum B 2).
  assert.deepEqual(
    [after.order.subtotal_cents, after.order.discount_cents, after.order.fees_cents, after.order.tax_cents, after.order.total_cents],
    [3 * PRICE, 0, 3 * FEE, 3 * TAX, 3 * EACH],
  );
  const byId = Object.fromEntries(after.tickets.map((t) => [t.id, t]));
  // Addendum B 2, "Each void ticket records refunded_cents, the amount paid back for it"
  assert.deepEqual([byId[ta.id].status, byId[ta.id].refunded_cents], ['void', EACH], 'checked-in ticket voided and refunded in full');
  assert.deepEqual([byId[tb.id].status, byId[tb.id].refunded_cents], ['void', PRICE + TAX], 'earlier refund keeps its amount');
  assert.deepEqual([byId[tc.id].status, byId[tc.id].refunded_cents], ['void', EACH]);
  for (const t of after.tickets) assert.deepEqual([t.price_paid_cents, t.fee_cents, t.tax_cents], [PRICE, FEE, TAX]);

  const b2 = expectOk(await getOrder(bruno.token, second.order.id), 200, 'read second');
  assert.equal(b2.order.status, 'refunded');
  assert.equal(b2.tickets[0].refunded_cents, EACH);
  // Base "cancels pending orders"
  assert.equal(expectOk(await getOrder(lena.token, pendingOrder.id), 200).order.status, 'cancelled');

  l = await ledger(owner.token, org.id);
  const refunds = l.items.filter((e) => e.type === 'refund').map((e) => [e.order_id, e.amount_cents]).sort();
  // D33: one refund entry per order with paid-for tickets; nothing for the pending order.
  assert.deepEqual(refunds, [[o.id, PRICE + TAX], [o.id, 2 * EACH], [second.order.id, EACH]].sort());
  assert.ok(!l.items.some((e) => e.order_id === pendingOrder.id), 'no ledger entry for a pending order');
  // Addendum B 2 Ledger, "refunded_cents equals the sum of refunded_cents over every void ticket"
  const voidSum = [...after.tickets, ...b2.tickets].reduce((s, t) => s + t.refunded_cents, 0);
  assert.equal(l.summary.refunded_cents, voidSum);
  assert.deepEqual(
    [l.summary.gross_cents, l.summary.refunded_cents, l.summary.net_cents, l.summary.fees_cents, l.summary.tax_cents],
    [4 * EACH, 4 * EACH - FEE, FEE, FEE, 0],
    'only the fee of the separately refunded ticket stays charged',
  );
  assertBalanced(l, 'after cancellation');

  // After cancellation: D23 check-in of a void ticket is 409 ticket_void; D31 a refunded order is 409 invalid_order_state.
  expectErr(await checkIn(owner.token, org.id, event.id, tc.code), 409, 'ticket_void', 'check in after cancel');
  expectErr(await refund(owner.token, org.id, o.id, [tc.id]), 409, 'invalid_order_state', 'refund after cancel');
  expectErr(await pay(lena.token, pendingOrder.id), 409, 'invalid_order_state', 'pay a cancelled order');
});
