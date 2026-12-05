// Journey 5, lapsed seat hold: Addendum B 3, "Waitlist: works as before. A freed seat goes to the first person in line, as a pending order for that seat."
// and "Seats freed by a refund, expiry or cancellation are available again, unless the waitlist takes them first."
// Runs only with ORDER_HOLD_SECONDS between 1 and 5, and only when seats are on the build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, order, pay, getOrder, joinWaitlist, walk, seatMapPath, eventually, expectErr, expectOk,
  seatsMissing, taxOf, expiryGate, HOLD_SECONDS,
} from '../helpers/combined.mjs';

const SKIP = expiryGate || (await seatsMissing());

test('J5: a lapsed seat hold gives the seat to the first person waiting, at the current price with fee and tax', { skip: SKIP || false }, async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Gallowgate Playhouse');
  const { event, tt: [box] } = await newEvent(owner.token, org.id, { tax_rate_bps: 1300, types: [{ name: 'Royal Box', price_cents: 9000, fee_cents: 700, seats: ['RB-1'] }] });
  const [holder, first, second] = [await person('holder'), await person('first'), await person('second')];

  const held = expectOk(await order(holder.token, event.id, [{ ticket_type_id: box.id, seats: ['rb-1'] }]), 201, 'hold RB-1');
  expectOk(await joinWaitlist(first.token, event.id, box.id), 201, 'first joins');
  expectOk(await joinWaitlist(second.token, event.id, box.id), 201, 'second joins');

  const expired = await eventually(async () => (await getOrder(holder.token, held.order.id)).body?.order?.status === 'expired', (HOLD_SECONDS + 15) * 1000);
  assert.ok(expired, 'the hold lapses');
  expectErr(await pay(holder.token, held.order.id), 409, 'invalid_order_state', 'pay after the lapse');
  const promoted = await eventually(async () => (await walk(first.token, '/api/me/orders')).items.find((o) => o.event_id === event.id) ?? null, 15000);
  assert.ok(promoted, 'the first person waiting is promoted');
  const tax = taxOf(9000, 700, 1300);
  assert.deepEqual([promoted.status, promoted.subtotal_cents, promoted.fees_cents, promoted.tax_cents, promoted.total_cents], ['pending', 9000, 700, tax, 9700 + tax]);
  // The promoted order has its own short hold, so it is paid before any other check.
  const paid = expectOk(await pay(first.token, promoted.id), 200, 'first pays');
  assert.equal(paid.tickets[0].seat, 'RB-1');
  const map = (await walk(undefined, seatMapPath(event.id, box.id))).items;
  assert.deepEqual(map.map((s) => [s.label, s.status]), [['RB-1', 'sold']], 'the waitlist took the seat, it never went back on sale');
  expectErr(await order(holder.token, event.id, [{ ticket_type_id: box.id, seats: ['RB-1'] }]), 409, 'seat_unavailable', 'the old holder tries again');
});
