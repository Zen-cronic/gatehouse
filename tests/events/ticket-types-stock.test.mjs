// Ticket type stock: `remaining`, and lowering `quantity` below what is sold
// or held by pending orders.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import {
  registerUser, createOrg, createEvent, createTicketType, publishEvent, createOrder, buyTickets,
} from '../helpers/fixtures.mjs';
import { ticketTypePath, getEvent } from '../helpers/events.mjs';

let owner;
let org;
let buyer;

before(async () => {
  [owner, buyer] = await Promise.all([
    registerUser({ name: 'Leopold Nakashima' }),
    registerUser({ name: 'Beatrix Olawale' }),
  ]);
  org = await createOrg(owner.token, { name: 'Tidewater Folk Assembly' });
});

// A published event with one ticket type of the given quantity.
async function onSale(quantity, overrides = {}) {
  const event = await createEvent(owner.token, org.id, { title: 'Shanty Sing-Along' });
  const tt = await createTicketType(owner.token, org.id, event.id, { name: 'Bench seat', quantity, ...overrides });
  await publishEvent(owner.token, org.id, event.id);
  return { event, tt };
}

const patch = (eventId, ttId, body) =>
  api('PATCH', ticketTypePath(org.id, eventId, ttId), { token: owner.token, body });

async function readTicketType(eventId, ttId) {
  const read = await getEvent(owner.token, org.id, eventId);
  return read.ticket_types.find((t) => t.id === ttId);
}

async function hold(eventId, ttId, quantity) {
  const res = await createOrder(buyer.token, eventId, [{ ticket_type_id: ttId, quantity }]);
  assert.equal(res.status, 201, 'placing a pending order');
  assert.equal(res.body.order.status, 'pending');
  return res.body.order;
}

test('remaining drops by the tickets held by a pending order', async () => {
  const { event, tt } = await onSale(10);
  await hold(event.id, tt.id, 3);
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.quantity, 10);
  assert.equal(after.remaining, 7);
});

test('remaining drops by the tickets sold in a paid order', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 2);
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.remaining, 8);
});

test('remaining counts sold and held tickets together', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 2);
  await hold(event.id, tt.id, 3);
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.remaining, 5);
});

test('the public event detail shows the same remaining', async () => {
  const { event, tt } = await onSale(6);
  await hold(event.id, tt.id, 4);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.ticket_types.find((t) => t.id === tt.id).remaining, 2);
});

test('remaining is 0 when every ticket is sold or held', async () => {
  const { event, tt } = await onSale(3);
  await buyTickets(buyer.token, event.id, tt.id, 1);
  await hold(event.id, tt.id, 2);
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.remaining, 0);
});

test('lowering quantity below the number sold returns 409 quantity_below_sold', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 4);
  expectError(await patch(event.id, tt.id, { quantity: 3 }), 409, 'quantity_below_sold');
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.quantity, 10);
  assert.equal(after.remaining, 6);
});

test('lowering quantity below the number held by pending orders returns 409 quantity_below_sold', async () => {
  const { event, tt } = await onSale(10);
  await hold(event.id, tt.id, 5);
  expectError(await patch(event.id, tt.id, { quantity: 4 }), 409, 'quantity_below_sold');
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.quantity, 10);
});

test('lowering quantity below sold plus held returns 409 quantity_below_sold', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 3);
  await hold(event.id, tt.id, 3);
  // 5 covers the sold tickets or the held tickets, but not both.
  expectError(await patch(event.id, tt.id, { quantity: 5 }), 409, 'quantity_below_sold');
});

test('lowering quantity to exactly sold plus held returns 200 with remaining 0', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 3);
  await hold(event.id, tt.id, 3);
  const res = await patch(event.id, tt.id, { quantity: 6 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.quantity, 6);
  assert.equal(res.body.ticket_type.remaining, 0);
});

test('raising quantity raises remaining by the same amount', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 4);
  const res = await patch(event.id, tt.id, { quantity: 25 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.remaining, 21);
});

test('a rejected quantity change does not block other edits of the same ticket type', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 4);
  expectError(await patch(event.id, tt.id, { quantity: 1 }), 409, 'quantity_below_sold');
  const res = await patch(event.id, tt.id, { name: 'Renamed after all' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.quantity, 10);
  assert.equal(res.body.ticket_type.remaining, 6);
});

test('quantity_below_sold with a second valid field changes nothing', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 4);
  expectError(await patch(event.id, tt.id, { name: 'Should not stick', quantity: 2 }), 409, 'quantity_below_sold');
  const after = await readTicketType(event.id, tt.id);
  assert.equal(after.name, tt.name);
});

test('D1: an out-of-range quantity is a 400 even when it is also below the number sold', async () => {
  const { event, tt } = await onSale(10);
  await buyTickets(buyer.token, event.id, tt.id, 4);
  expectError(await patch(event.id, tt.id, { quantity: 0 }), 400, 'validation_error');
});

test('a PATCH that leaves quantity alone works on a sold-out ticket type', async () => {
  const { event, tt } = await onSale(2);
  await buyTickets(buyer.token, event.id, tt.id, 2);
  const res = await patch(event.id, tt.id, { price_cents: 3100 });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.price_cents, 3100);
  assert.equal(res.body.ticket_type.remaining, 0);
});
