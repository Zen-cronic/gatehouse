// Refunds: full and partial refunds by ticket_ids, amounts, statuses and stock release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser, createTicketType, buyTickets, createOrder, payOrder } from '../helpers/fixtures.mjs';
import {
  refund,
  getOrder,
  remaining,
  patchTicketType,
  ledgerAll,
  paidOrderSetup,
  assertSummary,
} from '../helpers/refunds.mjs';

const ids = (tickets) => tickets.map((t) => t.id);

test('R-RF1: the owner refunds one ticket of three; the order becomes partially_refunded', async () => {
  const s = await paidOrderSetup({ quantity: 3, price_cents: 2500 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(res.status, 201, res.text);
  assert.ok(res.body.refund, 'body has refund');
  assert.ok(res.body.order, 'body has order');
  assert.equal(res.body.refund.order_id, s.order.id);
  assert.equal(res.body.refund.amount_cents, 2500);
  assert.deepEqual(res.body.refund.ticket_ids, [s.tickets[0].id]);
  assert.equal(typeof res.body.refund.id, 'string');
  assert.match(res.body.refund.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, 'D3 timestamp');
  assert.equal(res.body.order.id, s.order.id);
  assert.equal(res.body.order.status, 'partially_refunded');
});

test('R-RF2: refunded tickets become void and the others stay valid', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id]);
  assert.equal(res.status, 201, res.text);
  const o = await getOrder(s.buyer.token, s.order.id);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.order.status, 'partially_refunded');
  const byId = new Map(o.body.tickets.map((t) => [t.id, t.status]));
  assert.equal(byId.get(s.tickets[0].id), 'valid');
  assert.equal(byId.get(s.tickets[1].id), 'void');
  assert.equal(byId.get(s.tickets[2].id), 'valid');
});

test('R-RF3: refunding the rest of a partially refunded order makes it refunded', async () => {
  const s = await paidOrderSetup({ quantity: 3, price_cents: 1999 });
  const first = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(first.status, 201, first.text);
  const rest = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id, s.tickets[2].id]);
  assert.equal(rest.status, 201, rest.text);
  assert.equal(rest.body.refund.amount_cents, 3998);
  assert.equal(rest.body.order.status, 'refunded');
  const o = await getOrder(s.owner.token, s.order.id);
  assert.equal(o.body.order.status, 'refunded');
  for (const t of o.body.tickets) assert.equal(t.status, 'void');
});

test('R-RF4: a full refund in one call makes the order refunded and charges back the order total', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 4321 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, ids(s.tickets));
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.amount_cents, 8642);
  assert.equal(res.body.refund.amount_cents, s.order.total_cents);
  assert.equal(res.body.order.status, 'refunded');
  assert.deepEqual([...res.body.refund.ticket_ids].sort(), ids(s.tickets).sort());
});

test('R-RF5 D27: a refund uses the price the ticket was sold at, not the current price', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 3000 });
  const p = await patchTicketType(s.owner.token, s.org.id, s.event.id, s.ticketType.id, { price_cents: 9000 });
  assert.equal(p.status, 200, p.text);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.amount_cents, 3000);
});

test('R-RF6 D27: a refund across two ticket types sums each ticket\'s own price', async () => {
  const s = await paidOrderSetup({ quantity: 1, price_cents: 1500 });
  const vip = await createTicketType(s.owner.token, s.org.id, s.event.id, { name: 'Balcony', price_cents: 7250, quantity: 5 });
  // The event is already published, so this ticket type is on sale too.
  const buyer = await registerUser();
  const a = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  const b = await buyTickets(buyer.token, s.event.id, vip.id, 2);
  const one = await refund(s.owner.token, s.org.id, a.order.id, ids(a.tickets));
  assert.equal(one.status, 201, one.text);
  assert.equal(one.body.refund.amount_cents, 1500);
  const two = await refund(s.owner.token, s.org.id, b.order.id, [b.tickets[0].id]);
  assert.equal(two.status, 201, two.text);
  assert.equal(two.body.refund.amount_cents, 7250);
});

test('R-RF7: refunded stock goes back on sale when nobody is waiting', async () => {
  const s = await paidOrderSetup({ quantity: 3, stock: 5 });
  assert.equal(await remaining(s.owner.token, s.org.id, s.event.id, s.ticketType.id), 2);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[1].id]);
  assert.equal(res.status, 201, res.text);
  assert.equal(await remaining(s.owner.token, s.org.id, s.event.id, s.ticketType.id), 4);
  const pub = await api('GET', `/api/events/${s.event.id}`);
  assert.equal(pub.status, 200, pub.text);
  assert.equal(pub.body.ticket_types.find((t) => t.id === s.ticketType.id).remaining, 4);
});

test('R-RF8: released stock can be bought again', async () => {
  const s = await paidOrderSetup({ quantity: 1, stock: 1 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, ids(s.tickets));
  assert.equal(res.status, 201, res.text);
  const other = await registerUser();
  const again = await buyTickets(other.token, s.event.id, s.ticketType.id, 1);
  assert.equal(again.order.status, 'paid');
});

test('R-RF9 D32: each refund call writes exactly one refund ledger entry for its amount', async () => {
  const s = await paidOrderSetup({ quantity: 3, price_cents: 1250 });
  const r1 = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[1].id]);
  assert.equal(r1.status, 201, r1.text);
  const r2 = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[2].id]);
  assert.equal(r2.status, 201, r2.text);
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  const refunds = items.filter((e) => e.type === 'refund');
  assert.equal(refunds.length, 2);
  assert.deepEqual(refunds.map((e) => e.amount_cents).sort((a, b) => a - b), [1250, 2500]);
  for (const e of refunds) assert.equal(e.order_id, s.order.id);
  assert.equal(summary.refunded_cents, 3750);
  assert.equal(summary.gross_cents, 3750);
  assert.equal(summary.net_cents, 0);
});

test('R-RF10 D32: refunding a free ticket still writes one refund entry, of 0', async () => {
  const s = await paidOrderSetup({ quantity: 1, price_cents: 0 });
  const res = await refund(s.owner.token, s.org.id, s.order.id, ids(s.tickets));
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.amount_cents, 0);
  assert.equal(res.body.order.status, 'refunded');
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  const refunds = items.filter((e) => e.type === 'refund');
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].amount_cents, 0);
  assertSummary(summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
});

test('R-RF11 D27: one request refunding a ticket of each price in a mixed order sums them, writes one entry, and leaves the order partially_refunded', async () => {
  const s = await paidOrderSetup({ quantity: 1, price_cents: 1500 });
  const balcony = await createTicketType(s.owner.token, s.org.id, s.event.id, { name: 'Balcony', price_cents: 4200, quantity: 5 });
  const buyer = await registerUser();
  const created = await createOrder(buyer.token, s.event.id, [
    { ticket_type_id: s.ticketType.id, quantity: 2 },
    { ticket_type_id: balcony.id, quantity: 1 },
  ]);
  assert.equal(created.status, 201, created.text);
  const paid = await payOrder(buyer.token, created.body.order.id);
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.tickets.length, 3);
  const cheap = paid.body.tickets.find((t) => t.ticket_type_id === s.ticketType.id);
  const dear = paid.body.tickets.find((t) => t.ticket_type_id === balcony.id);
  const before = (await ledgerAll(s.owner.token, s.org.id)).items.filter((e) => e.type === 'refund').length;
  const res = await refund(s.owner.token, s.org.id, paid.body.order.id, [cheap.id, dear.id]);
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.amount_cents, 5700);
  assert.equal(res.body.order.status, 'partially_refunded');
  const refunds = (await ledgerAll(s.owner.token, s.org.id)).items.filter((e) => e.type === 'refund');
  assert.equal(refunds.length, before + 1);
  assert.equal(refunds.at(-1).amount_cents, 5700);
  assert.equal(refunds.at(-1).order_id, paid.body.order.id);
});
