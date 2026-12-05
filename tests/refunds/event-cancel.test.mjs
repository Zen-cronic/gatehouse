// Cancelling an event: voids, refunds, cancelled holds, cleared waitlist, ledger balance (D33).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrder, buyTickets, createEvent, setupPublishedEvent } from '../helpers/fixtures.mjs';
import {
  refund,
  getOrder,
  checkIn,
  cancelEvent,
  ledgerAll,
  joinWaitlist,
  waitlistMe,
  ordersFor,
  sum,
  cast,
  assertSummary,
} from '../helpers/refunds.mjs';

// One event, set up once: a fully paid order, a partly refunded order, an
// order with a checked-in ticket, a pending order that holds the last stock,
// and one person on the waitlist. Then the owner cancels the event.
let s;
let a; // paid, 2 tickets
let b; // paid, 3 tickets, 1 refunded before the cancel
let c; // paid, 1 ticket, checked in
let pending;
let waiter;
let cancelRes;
let ledgerBefore;

before(async () => {
  s = await setupPublishedEvent({ quantity: 8, price_cents: 1500, max_per_order: 10 });
  const alice = await registerUser();
  const bruno = await registerUser();
  const chen = await registerUser();
  const dana = await registerUser();
  waiter = await registerUser();
  a = await buyTickets(alice.token, s.event.id, s.ticketType.id, 2);
  b = await buyTickets(bruno.token, s.event.id, s.ticketType.id, 3);
  c = await buyTickets(chen.token, s.event.id, s.ticketType.id, 1);
  const pre = await refund(s.owner.token, s.org.id, b.order.id, [b.tickets[0].id]);
  assert.equal(pre.status, 201, pre.text);
  assert.equal((await checkIn(s.owner.token, s.org.id, s.event.id, c.tickets[0].code)).status, 200);
  // Stock: 8 - 2 - 2 - 1 = 3 left; dana holds all 3, so the waiter can join.
  const hold = await createOrder(dana.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 3 }]);
  assert.equal(hold.status, 201, hold.text);
  pending = { user: dana, order: hold.body.order };
  const joined = await joinWaitlist(waiter.token, s.event.id, s.ticketType.id);
  assert.equal(joined.status, 201, joined.text);
  ledgerBefore = await ledgerAll(s.owner.token, s.org.id);
  cancelRes = await cancelEvent(s.owner.token, s.org.id, s.event.id);
});

test('R-EC1: the owner cancels the event (200, status cancelled)', () => {
  assert.equal(cancelRes.status, 200, cancelRes.text);
  assert.equal(cancelRes.body.event.status, 'cancelled');
});

test('R-EC2: every ticket becomes void, checked-in ones included', async () => {
  for (const o of [a, b, c]) {
    const res = await getOrder(s.owner.token, o.order.id);
    assert.equal(res.status, 200, res.text);
    for (const t of res.body.tickets) assert.equal(t.status, 'void', `ticket ${t.id}`);
  }
});

test('R-EC3 D33: paid orders whose tickets are all void become refunded', async () => {
  for (const o of [a, b, c]) {
    const res = await getOrder(s.owner.token, o.order.id);
    assert.equal(res.body.order.status, 'refunded', `order ${o.order.id}`);
  }
});

test('R-EC4 D33: one refund ledger entry per order, for the tickets that were still paid for', async () => {
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  const fresh = items.filter((e) => e.type === 'refund' && !ledgerBefore.items.some((x) => x.id === e.id));
  const byOrder = new Map();
  for (const e of fresh) byOrder.set(e.order_id, [...(byOrder.get(e.order_id) ?? []), e.amount_cents]);
  assert.deepEqual(byOrder.get(a.order.id), [3000]);
  assert.deepEqual(byOrder.get(b.order.id), [3000], 'only the two tickets not refunded earlier');
  assert.deepEqual(byOrder.get(c.order.id), [1500], 'the checked-in ticket is refunded too');
  assert.equal(fresh.length, 3);
});

test('R-EC5: the ledger summary still balances after the cancel', async () => {
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(summary.gross_cents, 9000, 'three paid orders: 3000 + 4500 + 1500');
  assert.equal(summary.refunded_cents, 9000, 'every paid ticket ends up refunded');
  assert.equal(summary.net_cents, 0);
  assert.equal(sum(items.filter((e) => e.type === 'payment').map((e) => e.amount_cents)), summary.gross_cents);
  assert.equal(sum(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents)), summary.refunded_cents);
});

test('R-EC6: the earlier payment entries are unchanged (append-only)', async () => {
  const { items } = await ledgerAll(s.owner.token, s.org.id);
  for (const old of ledgerBefore.items) {
    const now = items.find((e) => e.id === old.id);
    assert.deepEqual(now, old, `entry ${old.id} unchanged`);
  }
});

test('R-EC7: pending orders become cancelled', async () => {
  const res = await getOrder(pending.user.token, pending.order.id);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.order.status, 'cancelled');
});

test('R-EC8 D33: the waitlist is cleared and nobody is promoted', async () => {
  const orders = await ordersFor(waiter.token, s.event.id);
  assert.equal(orders.length, 0, 'the person waiting got no order');
  expectError(await waitlistMe(waiter.token, s.event.id, s.ticketType.id), 404, 'not_found');
});

test('R-EC9: new orders are refused with 404', async () => {
  const late = await registerUser();
  const res = await createOrder(late.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  expectError(res, 404, 'not_found');
});

test('R-EC10: cancelling again returns 409 event_cancelled', async () => {
  expectError(await cancelEvent(s.owner.token, s.org.id, s.event.id), 409, 'event_cancelled');
});

test('R-EC11: refunding an order of the cancelled event returns 409 invalid_order_state', async () => {
  const res = await refund(s.owner.token, s.org.id, a.order.id, [a.tickets[0].id]);
  expectError(res, 409, 'invalid_order_state');
});

test('R-EC12: the public event route returns 404 once cancelled', async () => {
  expectError(await api('GET', `/api/events/${s.event.id}`), 404, 'not_found');
});

test('R-EC13: who may cancel: no token 401, outsider 404, other org owner 404, staff 403', async () => {
  const t = await setupPublishedEvent({ quantity: 2 });
  const p = await cast(t.owner.token, t.org.id);
  expectError(await cancelEvent(undefined, t.org.id, t.event.id), 401, 'unauthenticated');
  expectError(await cancelEvent(p.outsider.token, t.org.id, t.event.id), 404, 'not_found');
  expectError(await cancelEvent(p.otherOwner.token, t.org.id, t.event.id), 404, 'not_found');
  expectError(await cancelEvent(p.staff.token, t.org.id, t.event.id), 403, 'forbidden');
  const draft = await createEvent(p.otherOwner.token, p.otherOrg.id);
  expectError(await cancelEvent(t.owner.token, p.otherOrg.id, draft.id), 404, 'not_found');
  expectError(await cancelEvent(t.owner.token, t.org.id, draft.id), 404, 'not_found');
  const res = await cancelEvent(t.owner.token, t.org.id, t.event.id);
  assert.equal(res.status, 200, res.text);
});

test('R-EC14: a draft event can be cancelled and writes no ledger entry', async () => {
  const t = await setupPublishedEvent({ quantity: 2 });
  const draft = await createEvent(t.owner.token, t.org.id);
  const res = await cancelEvent(t.owner.token, t.org.id, draft.id);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.event.status, 'cancelled');
  const { items, summary } = await ledgerAll(t.owner.token, t.org.id);
  assert.equal(items.length, 0);
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});

test('R-EC15 D32 D33: cancelling an event with a free order adds nothing to refunded_cents', async () => {
  const t = await setupPublishedEvent({ quantity: 5, price_cents: 0 });
  const guest = await registerUser();
  const free = await buyTickets(guest.token, t.event.id, t.ticketType.id, 2);
  assert.equal(free.order.status, 'paid');
  const res = await cancelEvent(t.owner.token, t.org.id, t.event.id);
  assert.equal(res.status, 200, res.text);
  const o = await getOrder(t.owner.token, free.order.id);
  for (const tk of o.body.tickets) assert.equal(tk.status, 'void');
  const { items, summary } = await ledgerAll(t.owner.token, t.org.id);
  assert.equal(sum(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents)), 0);
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});
