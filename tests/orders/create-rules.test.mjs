// Order creation rules: input checks, max_per_order, all-or-nothing,
// sales windows, events that cannot be ordered from, and which error wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, publishEvent, localTime } from '../helpers/fixtures.mjs';
import { shop, addTicketType, postOrder, remainingOf, randomId } from '../helpers/orders.mjs';

const line = (tt, quantity) => ({ items: [{ ticket_type_id: tt.id, quantity }] });
const hoursFromNow = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

async function startedEvent() {
  const w = await shop();
  const ev = await createEvent(w.owner.token, w.org.id, {
    starts_at_local: localTime(-1, 10), ends_at_local: localTime(-1, 12),
  });
  const tt = await createTicketType(w.owner.token, w.org.id, ev.id, {});
  await publishEvent(w.owner.token, w.org.id, ev.id);
  return { ...w, event: ev, ticketType: tt };
}

test('missing items is 400 validation_error', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, {}), 400, 'validation_error');
});

for (const [label, quantity] of [['zero', 0], ['negative', -1], ['fractional', 1.5], ['a string', '2'], ['null', null]]) {
  test(`a ${label} quantity is 400 validation_error`, async () => {
    const w = await shop();
    expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, quantity)), 400, 'validation_error');
    assert.equal(await remainingOf(w.event.id, w.ticketType.id), w.ticketType.quantity);
  });
}

test('a ticket type from another event is 400 validation_error', async () => {
  const w = await shop();
  const other = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line(other.ticketType, 1)), 400, 'validation_error');
});

test('a ticket type id that does not exist is 400 validation_error', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, w.event.id, line({ id: randomId() }, 1)), 400, 'validation_error');
});

test('D2: an unknown field in the body is 400 validation_error', async () => {
  const w = await shop();
  const body = { ...line(w.ticketType, 1), total_cents: 1 };
  expectError(await postOrder(w.buyer.token, w.event.id, body), 400, 'validation_error');
});

test('more than max_per_order in one line is 400 max_per_order_exceeded', async () => {
  const w = await shop({ quantity: 50, max_per_order: 4 });
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 5)), 400, 'max_per_order_exceeded');
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 50);
});

test('split lines that add up past max_per_order are 400 max_per_order_exceeded', async () => {
  const w = await shop({ quantity: 50, max_per_order: 4 });
  const body = { items: [
    { ticket_type_id: w.ticketType.id, quantity: 2 },
    { ticket_type_id: w.ticketType.id, quantity: 3 },
  ] };
  expectError(await postOrder(w.buyer.token, w.event.id, body), 400, 'max_per_order_exceeded');
});

test('max_per_order defaults to 10', async () => {
  const w = await shop({ quantity: 50 });
  const tt = await addTicketType(w, { name: 'Floor', quantity: 50 });
  expectError(await postOrder(w.buyer.token, w.event.id, line(tt, 11)), 400, 'max_per_order_exceeded');
  assert.equal((await postOrder(w.buyer.token, w.event.id, line(tt, 10))).status, 201);
});

test('more than remaining is 409 sold_out and holds nothing', async () => {
  const w = await shop({ quantity: 2 });
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 3)), 409, 'sold_out');
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 2);
});

test('all-or-nothing: one short line holds nothing on the other lines', async () => {
  const w = await shop({ quantity: 10 });
  const scarce = await addTicketType(w, { name: 'Front row', quantity: 1 });
  const body = { items: [
    { ticket_type_id: w.ticketType.id, quantity: 3 },
    { ticket_type_id: scarce.id, quantity: 2 },
  ] };
  expectError(await postOrder(w.buyer.token, w.event.id, body), 409, 'sold_out');
  assert.equal(await remainingOf(w.event.id, w.ticketType.id), 10);
  assert.equal(await remainingOf(w.event.id, scarce.id), 1);
  const mine = await api('GET', '/api/me/orders', { token: w.buyer.token });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.body.items.length, 0);
});

test('before sales_start is 409 sales_closed', async () => {
  const w = await shop();
  const tt = await addTicketType(w, { name: 'Later', sales_start: hoursFromNow(24) });
  expectError(await postOrder(w.buyer.token, w.event.id, line(tt, 1)), 409, 'sales_closed');
});

test('after sales_end is 409 sales_closed', async () => {
  const w = await shop();
  const tt = await addTicketType(w, { name: 'Early bird', sales_end: hoursFromNow(-1) });
  expectError(await postOrder(w.buyer.token, w.event.id, line(tt, 1)), 409, 'sales_closed');
});

test('inside the sales window the order succeeds', async () => {
  const w = await shop();
  const tt = await addTicketType(w, { name: 'Open now', sales_start: hoursFromNow(-1), sales_end: hoursFromNow(24) });
  assert.equal((await postOrder(w.buyer.token, w.event.id, line(tt, 1))).status, 201);
});

test('after the event has started is 409 sales_closed', async () => {
  const w = await startedEvent();
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1)), 409, 'sales_closed');
});

test('a draft event is 404, even for its owner', async () => {
  const w = await shop();
  const ev = await createEvent(w.owner.token, w.org.id, {});
  const tt = await createTicketType(w.owner.token, w.org.id, ev.id, {});
  expectError(await postOrder(w.buyer.token, ev.id, line(tt, 1)), 404, 'not_found');
  expectError(await postOrder(w.owner.token, ev.id, line(tt, 1)), 404, 'not_found');
});

test('a cancelled event is 404', async () => {
  const w = await shop();
  const c = await api('POST', `/api/orgs/${w.org.id}/events/${w.event.id}/cancel`, { token: w.owner.token });
  assert.equal(c.status, 200, c.text);
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 1)), 404, 'not_found');
});

test('an unknown event is 404', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, randomId(), line(w.ticketType, 1)), 404, 'not_found');
});

test('D1: an unknown event with a bad body is 404', async () => {
  const w = await shop();
  expectError(await postOrder(w.buyer.token, randomId(), { items: 'many' }), 404, 'not_found');
});

test('D1: no token on an unknown event is 401', async () => {
  const res = await postOrder(undefined, randomId(), { items: [] });
  expectError(res, 401, 'unauthenticated');
});

test('D1: max_per_order_exceeded (400) wins over sold_out (409)', async () => {
  const w = await shop({ quantity: 2, max_per_order: 3 });
  expectError(await postOrder(w.buyer.token, w.event.id, line(w.ticketType, 4)), 400, 'max_per_order_exceeded');
});

test('D1: a foreign ticket type (400) wins over sales_closed (409)', async () => {
  const w = await startedEvent();
  const other = await shop();
  const body = { items: [
    { ticket_type_id: w.ticketType.id, quantity: 1 },
    { ticket_type_id: other.ticketType.id, quantity: 1 },
  ] };
  expectError(await postOrder(w.buyer.token, w.event.id, body), 400, 'validation_error');
});

test('D25: sales_closed wins over sold_out', async () => {
  const w = await shop();
  const tt = await addTicketType(w, { name: 'Closed and small', quantity: 1, sales_end: hoursFromNow(-1) });
  expectError(await postOrder(w.buyer.token, w.event.id, line(tt, 2)), 409, 'sales_closed');
});
