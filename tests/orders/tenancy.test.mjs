// Who may do what on every order route, and which error wins when two
// problems apply at once (D1). Cross-tenant access is always 404.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { cast, pendingOrder, paidOrder, pay, cancelOrder, getOrder, postOrder, GOOD_CARD } from '../helpers/orders.mjs';

let w;
before(async () => {
  w = await cast({ quantity: 200 });
});

const card = { card_number: GOOD_CARD };
const BAD_TOKEN = 'not-a-real-token';
const roles = () => ({ stranger: w.stranger, 'owner of another org': w.otherOwner });
const members = () => ({ staff: w.staff, owner: w.owner });

test('every order route without a token is 401 unauthenticated', async () => {
  const o = await pendingOrder(w);
  const calls = [
    postOrder(undefined, w.event.id, { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] }),
    pay(undefined, o.id, card),
    cancelOrder(undefined, o.id),
    getOrder(undefined, o.id),
    api('GET', '/api/me/orders'),
    api('GET', '/api/me/tickets'),
    api('GET', `/api/orgs/${w.org.id}/orders`),
  ];
  for (const res of await Promise.all(calls)) expectError(res, 401, 'unauthenticated');
});

test('every order route with an invalid token is 401 unauthenticated', async () => {
  const o = await pendingOrder(w);
  const calls = [
    postOrder(BAD_TOKEN, w.event.id, { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] }),
    pay(BAD_TOKEN, o.id, card),
    cancelOrder(BAD_TOKEN, o.id),
    getOrder(BAD_TOKEN, o.id),
    api('GET', '/api/me/orders', { token: BAD_TOKEN }),
    api('GET', `/api/orgs/${w.org.id}/orders`, { token: BAD_TOKEN }),
  ];
  for (const res of await Promise.all(calls)) expectError(res, 401, 'unauthenticated');
});

test('staff may create an order on their own org event', async () => {
  const res = await postOrder(w.staff.token, w.event.id, { items: [{ ticket_type_id: w.ticketType.id, quantity: 1 }] });
  assert.equal(res.status, 201, res.text);
});

for (const name of ['stranger', 'owner of another org']) {
  test(`${name}: reading, paying or cancelling someone else's order is 404`, async () => {
    const u = roles()[name];
    const o = await pendingOrder(w);
    expectError(await getOrder(u.token, o.id), 404, 'not_found');
    expectError(await pay(u.token, o.id, card), 404, 'not_found');
    expectError(await cancelOrder(u.token, o.id), 404, 'not_found');
    const read = await getOrder(w.buyer.token, o.id);
    assert.equal(read.body.order.status, 'pending', 'the order is untouched');
  });
}

for (const name of ['staff', 'owner']) {
  test(`${name} of the event org reads a buyer's order but paying or cancelling it is 403`, async () => {
    const u = members()[name];
    const o = await pendingOrder(w);
    const read = await getOrder(u.token, o.id);
    assert.equal(read.status, 200, read.text);
    expectError(await pay(u.token, o.id, card), 403, 'forbidden');
    expectError(await cancelOrder(u.token, o.id), 403, 'forbidden');
    const after = await getOrder(w.buyer.token, o.id);
    assert.equal(after.body.order.status, 'pending', 'the order is untouched');
  });
}

test('the owner of another org cannot read an order for this org\'s event', async () => {
  const { order } = await paidOrder(w);
  expectError(await getOrder(w.otherOwner.token, order.id), 404, 'not_found');
});

test('the org order list: owner and staff 200; stranger, buyer and another org\'s owner 404', async () => {
  await pendingOrder(w);
  for (const u of [w.owner, w.staff]) {
    const res = await api('GET', `/api/orgs/${w.org.id}/orders`, { token: u.token });
    assert.equal(res.status, 200, res.text);
  }
  for (const u of [w.stranger, w.buyer, w.otherOwner]) {
    expectError(await api('GET', `/api/orgs/${w.org.id}/orders`, { token: u.token }), 404, 'not_found');
  }
});

test('the org order list for an unknown org is 404', async () => {
  expectError(await api('GET', `/api/orgs/${crypto.randomUUID()}/orders`, { token: w.owner.token }), 404, 'not_found');
});

test('another org\'s owner never sees this org\'s orders in their own list', async () => {
  const o = await pendingOrder(w);
  const res = await api('GET', `/api/orgs/${w.otherWorld.org.id}/orders?limit=100`, { token: w.otherOwner.token });
  assert.equal(res.status, 200, res.text);
  assert.ok(!res.body.items.some((x) => x.id === o.id));
});

test('/api/me/orders never shows another user\'s orders', async () => {
  const o = await pendingOrder(w);
  for (const u of [w.stranger, w.owner, w.staff]) {
    const res = await api('GET', '/api/me/orders?limit=100', { token: u.token });
    assert.equal(res.status, 200, res.text);
    assert.ok(!res.body.items.some((x) => x.id === o.id));
  }
});

test('D1: no token on an unknown order is 401', async () => {
  expectError(await pay(undefined, crypto.randomUUID(), {}), 401, 'unauthenticated');
  expectError(await getOrder(undefined, crypto.randomUUID()), 401, 'unauthenticated');
});

test('D1: a stranger with a bad card body on someone else\'s order gets 404, not 400', async () => {
  const o = await pendingOrder(w);
  expectError(await pay(w.stranger.token, o.id, { card_number: true }), 404, 'not_found');
  expectError(await pay(w.otherOwner.token, o.id, { card_number: 'nope' }), 404, 'not_found');
});

test('D1: staff with a bad card body on a buyer\'s order gets 403, not 400', async () => {
  const o = await pendingOrder(w);
  expectError(await pay(w.staff.token, o.id, {}), 403, 'forbidden');
  expectError(await pay(w.owner.token, o.id, { card_number: 'nope' }), 403, 'forbidden');
});

test('D1: staff paying or cancelling a buyer\'s paid order gets 403, not 409', async () => {
  const { order } = await paidOrder(w);
  expectError(await pay(w.staff.token, order.id, card), 403, 'forbidden');
  expectError(await cancelOrder(w.owner.token, order.id), 403, 'forbidden');
});

test('D1: a stranger cancelling a cancelled order gets 404, not 409', async () => {
  const o = await pendingOrder(w);
  assert.equal((await cancelOrder(w.buyer.token, o.id)).status, 200);
  expectError(await cancelOrder(w.stranger.token, o.id), 404, 'not_found');
});

test('D1: a stranger with a bad limit on the org order list gets 404, not 400', async () => {
  expectError(await api('GET', `/api/orgs/${w.org.id}/orders?limit=0`, { token: w.stranger.token }), 404, 'not_found');
});

test('D1: no token with a bad limit on the org order list is 401', async () => {
  expectError(await api('GET', `/api/orgs/${w.org.id}/orders?limit=0`), 401, 'unauthenticated');
});

test('D1: an unknown event with no Idempotency-Key is 404, not 400', async () => {
  const res = await postOrder(w.buyer.token, crypto.randomUUID(), { items: [] }, null);
  expectError(res, 404, 'not_found');
});
