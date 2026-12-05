// Refunds: who may refund, tenancy and the D1 order of checks.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { setupPublishedEvent, buyTickets } from '../helpers/fixtures.mjs';
import { refund, getOrder, paidOrderSetup, cast } from '../helpers/refunds.mjs';

let s;
let people;

before(async () => {
  s = await paidOrderSetup({ quantity: 3 });
  people = await cast(s.owner.token, s.org.id);
});

async function stillPaid() {
  const o = await getOrder(s.owner.token, s.order.id);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.body.order.status, 'paid');
}

test('R-RA1: no token returns 401 unauthenticated', async () => {
  expectError(await refund(undefined, s.org.id, s.order.id, [s.tickets[0].id]), 401, 'unauthenticated');
  await stillPaid();
});

test('R-RA2: an invalid token returns 401 unauthenticated', async () => {
  expectError(await refund('not-a-real-token', s.org.id, s.order.id, [s.tickets[0].id]), 401, 'unauthenticated');
});

test('R-RA3: staff of the org get 403 forbidden', async () => {
  expectError(await refund(people.staff.token, s.org.id, s.order.id, [s.tickets[0].id]), 403, 'forbidden');
  await stillPaid();
});

test('R-RA4: a user who is not a member gets 404', async () => {
  expectError(await refund(people.outsider.token, s.org.id, s.order.id, [s.tickets[0].id]), 404, 'not_found');
  await stillPaid();
});

test('R-RA5: the buyer, who is not a member, gets 404', async () => {
  expectError(await refund(s.buyer.token, s.org.id, s.order.id, [s.tickets[0].id]), 404, 'not_found');
  await stillPaid();
});

test('R-RA6: the owner of another org gets 404 on this org\'s path', async () => {
  expectError(await refund(people.otherOwner.token, s.org.id, s.order.id, [s.tickets[0].id]), 404, 'not_found');
  await stillPaid();
});

test('R-RA7: the owner of another org gets 404 when naming this order under their own org', async () => {
  const res = await refund(people.otherOwner.token, people.otherOrg.id, s.order.id, [s.tickets[0].id]);
  expectError(res, 404, 'not_found');
  await stillPaid();
});

test('R-RA8: an owner naming an order of another org under their own org gets 404', async () => {
  const other = await setupPublishedEvent({ quantity: 5 });
  const bought = await buyTickets(s.buyer.token, other.event.id, other.ticketType.id, 1);
  const res = await refund(s.owner.token, s.org.id, bought.order.id, [bought.tickets[0].id]);
  expectError(res, 404, 'not_found');
  const o = await getOrder(s.buyer.token, bought.order.id);
  assert.equal(o.body.order.status, 'paid');
});

test('R-RA9: an unknown order id returns 404', async () => {
  const res = await refund(s.owner.token, s.org.id, '00000000-0000-4000-8000-000000000000', [s.tickets[0].id]);
  expectError(res, 404, 'not_found');
});

test('R-RA10: an unknown org id returns 404', async () => {
  const res = await refund(s.owner.token, '00000000-0000-4000-8000-000000000000', s.order.id, [s.tickets[0].id]);
  expectError(res, 404, 'not_found');
});

test('R-RA11 D1: no token wins over an unknown org (401)', async () => {
  const res = await refund(undefined, '00000000-0000-4000-8000-000000000000', s.order.id, []);
  expectError(res, 401, 'unauthenticated');
});

test('R-RA12 D1: not a member wins over a bad body (404)', async () => {
  const res = await refund(people.outsider.token, s.org.id, s.order.id, null, { body: { ticket_ids: [] }, key: null });
  expectError(res, 404, 'not_found');
});

test('R-RA13 D1: staff role wins over a bad body (403)', async () => {
  const res = await refund(people.staff.token, s.org.id, s.order.id, null, { body: { ticket_ids: [] }, key: null });
  expectError(res, 403, 'forbidden');
});

test('R-RA14 D1: an unknown order wins over staff role (404)', async () => {
  const res = await refund(people.staff.token, s.org.id, '00000000-0000-4000-8000-000000000000', [s.tickets[0].id]);
  expectError(res, 404, 'not_found');
});

test('R-RA15 D1: another tenant\'s owner gets 404 even with a bad body', async () => {
  const res = await refund(people.otherOwner.token, s.org.id, s.order.id, null, { body: {}, key: null });
  expectError(res, 404, 'not_found');
});

test('R-RA16: the owner may refund (201)', async () => {
  const res = await refund(s.owner.token, s.org.id, s.order.id, [s.tickets[0].id]);
  assert.equal(res.status, 201, res.text);
});

test('R-RA17: staff may still view the order they could not refund', async () => {
  const o = await api('GET', `/api/orders/${s.order.id}`, { token: people.staff.token });
  assert.equal(o.status, 200, o.text);
});
