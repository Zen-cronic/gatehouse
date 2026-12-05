// Journey 7: defaults leave the base contract unchanged.
// An org with no teams, fee 0, tax 0, no code, no seats and no transfers gets
// the responses the base spec describes. The only differences are the added
// fields the addenda name, which appear with their default values:
//   event: team_id null (Addendum A), tax_rate_bps 0 (B 2)
//   ticket type: fee_cents 0 (B 2), seated false (B 3)
//   order: subtotal_cents, discount_cents 0, fees_cents 0, tax_cents 0 (B 2)
//   ticket: price_paid_cents, fee_cents 0, tax_cents 0 (B 2), seat null (B 3),
//           transfer_count 0 (B13); refunded_cents once void (B 2)
//   ledger summary: fees_cents, tax_cents (B 2, always present per B14)
//   CSV export: a seat column after ticket_type (B 3, always present per B14)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  person, newOrg, newEvent, order, pay, getOrder, refund, checkIn, ledger, assertBalanced, exportCsv, api, walk,
  expectErr, expectOk, seatsMissing,
} from '../helpers/combined.mjs';

// Fields from Addendum B 3 (seated, seat, the export's seat column) exist only once seats are on the build.
const SEATS = (await seatsMissing()) === null;

test('J7: with every new setting at its default, amounts, statuses and the ledger are the base spec\'s', async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Hollybrook Community Stage');
  const { event, tt: [ga, free] } = await newEvent(owner.token, org.id, {
    types: [{ name: 'General Admission', price_cents: 2500, quantity: 3 }, { name: 'Free Preview', price_cents: 0, quantity: 5 }],
  });
  assert.equal(event.team_id, null);
  assert.equal(event.tax_rate_bps, 0);
  const pub = expectOk(await api('GET', `/api/events/${event.id}`), 200, 'public event');
  assert.equal(pub.event.tax_rate_bps, 0);
  for (const t of pub.ticket_types) {
    assert.equal(t.fee_cents, 0);
    if (SEATS) assert.equal(t.seated, false);
  }
  assert.equal(pub.ticket_types.find((t) => t.id === ga.id).remaining, 3);

  const buyer = await person('buyer');
  // Base "Creating an order"; total = price x quantity, as before.
  const made = expectOk(await order(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 2 }]), 201, 'order');
  assert.equal(made.order.status, 'pending');
  assert.deepEqual(made.tickets, [], 'D24: a pending order has no tickets');
  assert.deepEqual(
    [made.order.total_cents, made.order.subtotal_cents, made.order.discount_cents, made.order.fees_cents, made.order.tax_cents],
    [5000, 5000, 0, 0, 0],
  );
  const paid = expectOk(await pay(buyer.token, made.order.id), 200, 'pay');
  for (const t of paid.tickets) {
    assert.deepEqual(
      [t.status, t.price_paid_cents, t.fee_cents, t.tax_cents, t.transfer_count, t.holder_email],
      ['valid', 2500, 0, 0, 0, buyer.email],
    );
    if (SEATS) assert.equal(t.seat, null);
  }
  // Base "Orders are all-or-nothing ... 409 sold_out"; nothing new in the way.
  expectErr(await order(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 2 }]), 409, 'sold_out', 'oversell');

  // Base "If the order total is 0, it is created directly as paid ... no ledger entry is written."
  const gift = expectOk(await order(buyer.token, event.id, [{ ticket_type_id: free.id, quantity: 1 }]), 201, 'free order');
  assert.deepEqual([gift.order.status, gift.order.total_cents, gift.order.expires_at, gift.tickets.length], ['paid', 0, null, 1]);

  // Check-in shows the seat, which is null here (B 3).
  const inside = expectOk(await checkIn(owner.token, org.id, event.id, paid.tickets[0].code), 200, 'check in');
  assert.equal(inside.ticket.status, 'checked_in');
  if (SEATS) assert.equal(inside.ticket.seat, null);

  // Base refund: "The amount is the sum of those tickets' prices" (B: price paid + tax 0).
  const r = expectOk(await refund(owner.token, org.id, made.order.id, [paid.tickets[1].id]), 201, 'refund');
  assert.equal(r.refund.amount_cents, 2500);
  assert.equal(r.order.status, 'partially_refunded');
  const read = expectOk(await getOrder(buyer.token, made.order.id), 200);
  assert.equal(read.tickets.find((t) => t.id === paid.tickets[1].id).refunded_cents, 2500);

  const l = await ledger(owner.token, org.id);
  assert.deepEqual(l.items.map((e) => [e.type, e.amount_cents]).sort(), [['payment', 5000], ['refund', 2500]].sort(), 'no entry for the free order');
  assert.deepEqual(
    [l.summary.gross_cents, l.summary.refunded_cents, l.summary.net_cents, l.summary.fees_cents, l.summary.tax_cents],
    [5000, 2500, 2500, 0, 0],
  );
  assertBalanced(l);

  // Base CSV export columns; B14: once seats exist the export always has the seat column, after ticket_type.
  const csv = await exportCsv(owner.token, org.id, event.id);
  expectOk(csv.res, 200, 'export');
  const base = ['ticket_id', 'email', 'name', 'ticket_type', 'status', 'checked_in_at'];
  assert.deepEqual(csv.header, SEATS ? ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at'] : base);
  assert.equal(csv.records.length, 3);
  if (SEATS) for (const rec of csv.records) assert.equal(rec.seat, '');

  // Attendee items keep the base shape plus the seat (null).
  const { items } = await walk(owner.token, `/api/orgs/${org.id}/events/${event.id}/attendees`);
  assert.equal(items.length, 3);
  if (SEATS) for (const a of items) assert.equal(a.seat, null);
});

test('J7: the base error codes still come first where no new feature is used', async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Hollybrook Community Stage');
  const { event, tt: [ga] } = await newEvent(owner.token, org.id, { types: [{ name: 'General Admission', price_cents: 1000, quantity: 5, max_per_order: 2 }] });
  const buyer = await person('buyer');
  expectErr(await order(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 3 }]), 400, 'max_per_order_exceeded');
  const made = expectOk(await order(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 1 }]), 201);
  expectErr(await pay(buyer.token, made.order.id, '4000000000000002'), 402, 'payment_declined');
  assert.equal(expectOk(await getOrder(buyer.token, made.order.id), 200).order.status, 'pending');
  expectErr(await pay(buyer.token, made.order.id, '1234'), 400, 'invalid_card');
});

test('J7: D31 a refund of an unpaid order is 409 invalid_order_state', async () => {
  const owner = await person('owner');
  const org = await newOrg(owner, 'Hollybrook Community Stage');
  const { event, tt: [ga] } = await newEvent(owner.token, org.id);
  const buyer = await person('buyer');
  const made = expectOk(await order(buyer.token, event.id, [{ ticket_type_id: ga.id, quantity: 1 }]), 201);
  // SPEC Refunds, "Only orders that are paid or partially_refunded can be refunded. Others return 409 invalid_order_state."
  // D31, "for an order that has no tickets at all (pending, cancelled, expired), 409 invalid_order_state"
  expectErr(await refund(owner.token, org.id, made.order.id, ['00000000-0000-4000-8000-000000000000']), 409, 'invalid_order_state');
});
