// Refunds: idempotency (D26) and two identical requests at the same instant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq, expectError } from '../helpers/api.mjs';
import { createOrder } from '../helpers/fixtures.mjs';
import { refund, checkIn, ledgerAll, getOrder, paidOrderSetup } from '../helpers/refunds.mjs';

const refundEntries = async (s) => (await ledgerAll(s.owner.token, s.org.id)).items.filter((e) => e.type === 'refund');

test('R-RI1: the same key and body returns the original 201 response and refunds once', async () => {
  const s = await paidOrderSetup({ quantity: 3, price_cents: 1800 });
  const key = uniq('refund');
  const body = [s.tickets[0].id];
  const first = await refund(s.owner.token, s.org.id, s.order.id, body, { key });
  assert.equal(first.status, 201, first.text);
  const replay = await refund(s.owner.token, s.org.id, s.order.id, body, { key });
  assert.equal(replay.status, 201, replay.text);
  assert.deepEqual(replay.body, first.body);
  assert.equal(replay.body.refund.amount_cents, 1800);
  assert.equal(replay.body.order.status, 'partially_refunded');
  const entries = await refundEntries(s);
  assert.equal(entries.length, 1);
});

test('R-RI2 D26: ticket ids in a different order are the same body', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  const key = uniq('refund');
  const first = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id, s.tickets[1].id], { key });
  assert.equal(first.status, 201, first.text);
  const replay = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id, s.tickets[0].id], { key });
  assert.equal(replay.status, 201, replay.text);
  assert.equal(replay.body.refund.id, first.body.refund.id);
  assert.equal((await refundEntries(s)).length, 1);
});

test('R-RI3: the same key with a different body returns 409 idempotency_conflict', async () => {
  const s = await paidOrderSetup({ quantity: 3 });
  const key = uniq('refund');
  const first = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  assert.equal(first.status, 201, first.text);
  const other = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id], { key });
  expectError(other, 409, 'idempotency_conflict');
  const o = await getOrder(s.owner.token, s.order.id);
  const t1 = o.body.tickets.find((t) => t.id === s.tickets[1].id);
  assert.equal(t1.status, 'valid', 'the conflicting request refunded nothing');
  assert.equal((await refundEntries(s)).length, 1);
});

test('R-RI4 D26 D31: the replay returns the whole original 201 body after the order is fully refunded', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const key = uniq('refund');
  const first = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  assert.equal(first.status, 201, first.text);
  const rest = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id]);
  assert.equal(rest.status, 201, rest.text);
  const replay = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  assert.equal(replay.status, 201, replay.text);
  assert.deepEqual(replay.body, first.body, 'D26: the stored original response, unchanged');
  assert.equal((await refundEntries(s)).length, 2);
});

test('R-RI5: a request that failed does not use up its key', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  assert.equal((await checkIn(s.owner.token, s.org.id, s.event.id, s.tickets[0].code)).status, 200);
  const key = uniq('refund');
  const failed = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  expectError(failed, 409, 'ticket_checked_in');
  const ok = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id], { key });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.body.refund.ticket_ids[0], s.tickets[1].id);
});

test('R-RI6 D26: a key the same user used for an order does not block a refund', async () => {
  const s = await paidOrderSetup({ quantity: 1, stock: 10 });
  const key = uniq('shared');
  const own = await createOrder(s.owner.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }], { key });
  assert.equal(own.status, 201, own.text);
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.body.refund.order_id, s.order.id);
});

test('R-RI7: identical requests with one key at the same instant all get the same 201 and refund once', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 2200 });
  const key = uniq('refund');
  const body = [s.tickets[0].id];
  const results = await Promise.all(
    Array.from({ length: 6 }, () => refund(s.owner.token, s.org.id, s.order.id, body, { key })),
  );
  for (const r of results) assert.equal(r.status, 201, `every answer is 201, got ${r.status} ${r.text}`);
  for (const r of results.slice(1)) assert.deepEqual(r.body, results[0].body, 'every answer is the same body');
  const entries = await refundEntries(s);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].amount_cents, 2200);
});

test('R-RI8: two refunds of the same ticket with different keys at the same instant refund it once', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 2600 });
  const body = [s.tickets[0].id];
  const results = await Promise.all(
    Array.from({ length: 6 }, () => refund(s.owner.token, s.org.id, s.order.id, body)),
  );
  const ok = results.filter((r) => r.status === 201);
  assert.equal(ok.length, 1, `exactly one 201, got ${results.map((r) => r.status)}`);
  for (const r of results.filter((x) => x.status !== 201)) expectError(r, 409, 'already_refunded');
  const { items, summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(items.filter((e) => e.type === 'refund').length, 1);
  assert.equal(summary.refunded_cents, 2600);
});

test('R-RI9: two refunds that together cover the whole order at the same instant both succeed once', async () => {
  const s = await paidOrderSetup({ quantity: 2, price_cents: 1000 });
  const [a, b] = await Promise.all([
    refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]),
    refund(s.owner.token, s.org.id, s.order.id, [s.tickets[1].id]),
  ]);
  assert.equal(a.status, 201, a.text);
  assert.equal(b.status, 201, b.text);
  const o = await getOrder(s.owner.token, s.order.id);
  assert.equal(o.body.order.status, 'refunded');
  const { summary } = await ledgerAll(s.owner.token, s.org.id);
  assert.equal(summary.refunded_cents, 2000);
  assert.equal(summary.net_cents, 0);
});

test('R-RI10 D31: a used key with a different valid list is 409 idempotency_conflict, even once the order is refunded', async () => {
  const s = await paidOrderSetup({ quantity: 2 });
  const key = uniq('refund');
  const both = [s.tickets[0].id, s.tickets[1].id];
  const first = await refund(s.owner.token, s.org.id, s.order.id, both, { key });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.order.status, 'refunded');
  const other = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id], { key });
  expectError(other, 409, 'idempotency_conflict');
  assert.equal((await refundEntries(s)).length, 1);
});
