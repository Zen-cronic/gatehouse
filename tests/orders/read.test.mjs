// Reading orders: detail, the buyer's own lists, and the org's order list
// with pagination.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  shop, memberOf, pendingOrder, paidOrder, getOrder, assertOrderShape, assertTicketShape, TS_RE,
} from '../helpers/orders.mjs';

const get = (token, path) => api('GET', path, { token });

async function walk(token, path, limit) {
  const ids = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await get(token, url);
    assert.equal(res.status, 200, res.text);
    assert.ok(res.body.items.length <= limit);
    ids.push(...res.body.items.map((o) => o.id));
    cursor = res.body.next_cursor;
    if (cursor === null) return ids;
  }
  throw new Error('pagination did not end');
}

test('the buyer reads an order: 200 {order, tickets}', async () => {
  const w = await shop();
  const { order } = await paidOrder(w, w.buyer, 2);
  const res = await getOrder(w.buyer.token, order.id);
  assert.equal(res.status, 200, res.text);
  assertOrderShape(res.body.order);
  assert.equal(res.body.order.id, order.id);
  assert.equal(res.body.order.status, 'paid');
  assert.equal(res.body.order.card_last4, '4242');
  assert.equal(res.body.tickets.length, 2);
  for (const t of res.body.tickets) {
    assertTicketShape(t);
    assert.match(t.created_at, TS_RE);
  }
});

test('D30: owner and staff of the event org read an order with its ticket codes', async () => {
  const w = await shop();
  const staff = await memberOf(w, 'staff');
  const { order, tickets } = await paidOrder(w, w.buyer, 1);
  for (const who of [w.owner, staff]) {
    const res = await getOrder(who.token, order.id);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.tickets[0].code, tickets[0].code);
  }
});

test('an unknown order is 404', async () => {
  const w = await shop();
  expectError(await getOrder(w.buyer.token, crypto.randomUUID()), 404, 'not_found');
});

test('GET /api/me/orders lists only the caller\'s orders, oldest first', async () => {
  const w = await shop({ quantity: 20 });
  const someone = await registerUser();
  const a = await pendingOrder(w, w.buyer, 1);
  await pendingOrder(w, someone, 1);
  const b = await paidOrder(w, w.buyer, 2);
  const res = await get(w.buyer.token, '/api/me/orders');
  assert.equal(res.status, 200, res.text);
  assert.ok('next_cursor' in res.body);
  assert.deepEqual(res.body.items.map((o) => o.id), [a.id, b.order.id]);
  for (const o of res.body.items) assertOrderShape(o);
});

test('GET /api/me/orders pages with limit and cursor', async () => {
  const w = await shop({ quantity: 20 });
  const made = [];
  for (let i = 0; i < 3; i += 1) made.push((await pendingOrder(w)).id);
  assert.deepEqual(await walk(w.buyer.token, '/api/me/orders', 2), made);
});

test('GET /api/me/tickets lists the tickets the buyer holds', async () => {
  const w = await shop();
  const { tickets } = await paidOrder(w, w.buyer, 2);
  const res = await get(w.buyer.token, '/api/me/tickets');
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body.items.map((t) => t.id).sort(), tickets.map((t) => t.id).sort());
  for (const t of res.body.items) assert.equal(t.holder_email, w.buyer.email.toLowerCase());
});

test('GET /api/me/tickets has no tickets for a pending order', async () => {
  const w = await shop();
  await pendingOrder(w);
  const res = await get(w.buyer.token, '/api/me/tickets');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, 0);
});

test('owner and staff list the org orders from every buyer, oldest first', async () => {
  const w = await shop({ quantity: 20 });
  const staff = await memberOf(w, 'staff');
  const second = await registerUser();
  const ids = [
    (await pendingOrder(w)).id,
    (await paidOrder(w, second)).order.id,
    (await pendingOrder(w, second)).id,
  ];
  for (const who of [w.owner, staff]) {
    const res = await get(who.token, `/api/orgs/${w.org.id}/orders`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.items.map((o) => o.id), ids);
    assert.equal(res.body.next_cursor, null);
  }
});

test('the org order list leaves out orders for other orgs\' events', async () => {
  const w = await shop();
  const other = await shop();
  await pendingOrder(other, w.buyer);
  const res = await get(w.owner.token, `/api/orgs/${w.org.id}/orders`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, 0);
  assert.equal(res.body.next_cursor, null);
});

test('D7: the org order list pages with limit=1 and ends with next_cursor null', async () => {
  const w = await shop({ quantity: 20 });
  const made = [];
  for (let i = 0; i < 3; i += 1) made.push((await pendingOrder(w)).id);
  assert.deepEqual(await walk(w.owner.token, `/api/orgs/${w.org.id}/orders`, 1), made);
});

test('D8: a limit over 100 is treated as 100', async () => {
  const w = await shop();
  await pendingOrder(w);
  const res = await get(w.owner.token, `/api/orgs/${w.org.id}/orders?limit=500`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.items.length, 1);
});

for (const bad of ['0', '-1', '2.5', 'ten']) {
  test(`D8: limit=${bad} is 400 validation_error`, async () => {
    const w = await shop();
    expectError(await get(w.owner.token, `/api/orgs/${w.org.id}/orders?limit=${bad}`), 400, 'validation_error');
    expectError(await get(w.buyer.token, `/api/me/orders?limit=${bad}`), 400, 'validation_error');
  });
}

test('D7: a cursor the server did not issue is 400 validation_error', async () => {
  const w = await shop();
  expectError(await get(w.owner.token, `/api/orgs/${w.org.id}/orders?cursor=bm90LWEtY3Vyc29y`), 400, 'validation_error');
  expectError(await get(w.buyer.token, '/api/me/orders?cursor=bm90LWEtY3Vyc29y'), 400, 'validation_error');
});

test('D7: a cursor from another route is 400 validation_error', async () => {
  const w = await shop({ quantity: 20 });
  await pendingOrder(w);
  await pendingOrder(w);
  const page = await get(w.buyer.token, '/api/me/orders?limit=1');
  assert.equal(page.status, 200, page.text);
  assert.ok(page.body.next_cursor, 'first page has a cursor');
  const cross = await get(w.owner.token, `/api/orgs/${w.org.id}/orders?cursor=${encodeURIComponent(page.body.next_cursor)}`);
  expectError(cross, 400, 'validation_error');
});

test('a CSV-imported attendee with a registered email shows in that user\'s /api/me/tickets and no one else\'s', async () => {
  const w = await shop({ quantity: 10 });
  const guest = await registerUser();
  const csv = `email,name,ticket_type\n${guest.email},Marisol Achterberg,${w.ticketType.name}\n`;
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'attendees.csv');
  const imp = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/attendees/import`, { token: w.owner.token, form });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.body.imported, 1);
  const mine = await get(guest.token, '/api/me/tickets');
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.body.items.length, 1);
  assert.equal(mine.body.items[0].holder_email, guest.email.toLowerCase());
  assert.equal(mine.body.items[0].event_id, w.event.id);
  for (const other of [w.buyer, w.owner]) {
    const res = await get(other.token, '/api/me/tickets');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.items.length, 0);
  }
});
