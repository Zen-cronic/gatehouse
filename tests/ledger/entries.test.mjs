// Ledger: entries for payments and refunds, the summary and its invariants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser, createOrder, payOrder, buyTickets, setupPublishedEvent, createTicketType } from '../helpers/fixtures.mjs';
import { api } from '../helpers/api.mjs';
import { refund, getLedger, ledgerAll, sum, paidOrderSetup, assertSummary } from '../helpers/refunds.mjs';

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const ENTRY_KEYS = ['amount_cents', 'created_at', 'id', 'order_id', 'org_id', 'type'];

test('R-LE1: a new org has an empty ledger and a zero summary', async () => {
  const s = await setupPublishedEvent({ quantity: 2 });
  const res = await getLedger(s.owner.token, s.org.id);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.items, []);
  assert.equal(res.body.next_cursor, null);
  assertSummary(res.body.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});

test('R-LE2: a payment writes one payment entry for the order total', async () => {
  const s = await paidOrderSetup({ quantity: 3, price_cents: 2499 });
  const res = await getLedger(s.owner.token, s.org.id);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, 1);
  const e = res.body.items[0];
  assert.deepEqual(Object.keys(e).sort(), ENTRY_KEYS, 'D10 ledger entry shape');
  assert.equal(e.type, 'payment');
  assert.equal(e.amount_cents, 7497);
  assert.equal(e.amount_cents, s.order.total_cents);
  assert.equal(e.order_id, s.order.id);
  assert.equal(e.org_id, s.org.id);
  assert.match(e.created_at, TS, 'D3 timestamp');
  assert.ok(Number.isInteger(e.amount_cents));
  assertSummary(res.body.summary, { gross_cents: 7497, refunded_cents: 0, net_cents: 7497 });
});

test('R-LE3: a pending order and a declined payment write nothing', async () => {
  const s = await setupPublishedEvent({ quantity: 5, price_cents: 1000 });
  const buyer = await registerUser();
  const o = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
  assert.equal(o.status, 201, o.text);
  const declined = await payOrder(buyer.token, o.body.order.id, '4000000000000002');
  assert.equal(declined.status, 402, declined.text);
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.length, 0);
  assert.equal(summary.gross_cents, 0);
});

test('R-LE4 D24: a free order writes no ledger entry', async () => {
  const s = await setupPublishedEvent({ quantity: 5, price_cents: 0 });
  const buyer = await registerUser();
  const o = await createOrder(buyer.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 2 }]);
  assert.equal(o.status, 201, o.text);
  assert.equal(o.body.order.status, 'paid');
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.length, 0);
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});

test('R-LE5: a refund writes one refund entry with a positive amount (D32)', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 3333 });
  const r = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(r.status, 201, r.text);
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.length, 2);
  const [pay, ref] = items;
  assert.equal(pay.type, 'payment', 'oldest first');
  assert.equal(ref.type, 'refund');
  assert.equal(ref.amount_cents, 3333);
  assert.equal(ref.order_id, s.order.id);
  assert.equal(ref.org_id, s.org.id);
  assertSummary(summary, { gross_cents: 6666, refunded_cents: 3333, net_cents: 3333 });
});

test('R-LE6: the payment entry is unchanged after its order is refunded (append-only)', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 1200 });
  const beforeRefund = (await ledgerAll(s.owner.token, s.org.id)).items[0];
  const r = await refund(s.owner.token, s.org.id, s.order.id, s.tickets.map((t) => t.id));
  assert.equal(r.status, 201, r.text);
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.deepEqual(items[0], beforeRefund);
  assert.equal(summary.gross_cents, 2400, 'gross keeps every order ever paid, whatever its status now');
  assert.equal(summary.refunded_cents, 2400);
  assert.equal(summary.net_cents, 0);
});

test('R-LE7: the summary equals the sums of the entries across several orders and types', async () => {
  const s = await setupPublishedEvent({ quantity: 50, price_cents: 1999 });
  const balcony = await createTicketType(s.owner.token, s.org.id, s.event.id, { name: 'Balcony', price_cents: 4550, quantity: 20 });
  const buyers = await Promise.all([registerUser(), registerUser(), registerUser()]);
  const o1 = await buyTickets(buyers[0].token, s.event.id, s.ticketType.id, 3);
  const o2 = await buyTickets(buyers[1].token, s.event.id, balcony.id, 2);
  const o3 = await buyTickets(buyers[2].token, s.event.id, s.ticketType.id, 1);
  assert.equal((await refund(s.owner.token, s.org.id, o1.order.id, [o1.tickets[0].id, o1.tickets[2].id])).status, 201);
  assert.equal((await refund(s.owner.token, s.org.id, o2.order.id, [o2.tickets[1].id])).status, 201);
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  const gross = o1.order.total_cents + o2.order.total_cents + o3.order.total_cents;
  assert.equal(gross, 3 * 1999 + 2 * 4550 + 1999);
  assert.equal(summary.gross_cents, gross);
  assert.equal(summary.refunded_cents, 2 * 1999 + 4550);
  assert.equal(summary.net_cents, summary.gross_cents - summary.refunded_cents);
  assert.equal(sum(items.filter((e) => e.type === 'payment').map((e) => e.amount_cents)), summary.gross_cents);
  assert.equal(sum(items.filter((e) => e.type === 'refund').map((e) => e.amount_cents)), summary.refunded_cents);
  assert.equal(items.filter((e) => e.type === 'payment').length, 3);
  assert.equal(items.filter((e) => e.type === 'refund').length, 2);
  for (const e of items) {
    assert.ok(Number.isInteger(e.amount_cents) && e.amount_cents >= 0, 'integer cents, positive');
    assert.ok(['payment', 'refund'].includes(e.type));
  }
});

test('R-LE8: one org\'s ledger never shows another org\'s entries', async () => {
  const a = await paidOrderSetup({ quantity: 1, price_cents: 1111 });
  const b = await paidOrderSetup({ quantity: 2, price_cents: 2222 });
  const la = await ledgerAll(a.owner.token, a.org.id);
  const lb = await ledgerAll(b.owner.token, b.org.id);
  assert.deepEqual(la.items.map((e) => e.order_id), [a.order.id]);
  assert.deepEqual(lb.items.map((e) => e.order_id), [b.order.id]);
  assert.equal(la.summary.gross_cents, 1111);
  assert.equal(lb.summary.gross_cents, 4444);
});

test('R-LE9: a ticket type price change after payment does not change the entries', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 500 });
  const p = await api('PATCH', `/api/orgs/${s.org.id}/events/${s.event.id}/ticket-types/${s.ticketType.id}`, {
    token: s.owner.token,
    body: { price_cents: 800 },
  });
  assert.equal(p.status, 200, p.text);
  const { summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(summary.gross_cents, 1000);
});
