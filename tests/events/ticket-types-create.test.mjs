// Creating ticket types: POST /api/orgs/{orgId}/events/{eventId}/ticket-types.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import {
  setupTeam, ticketTypeBody, ticketTypesPath, ticketTypePath, getEvent,
  assertTicketTypeShape, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
let event;

before(async () => {
  team = await setupTeam();
  event = await createEvent(team.owner.token, team.org.id, { title: 'Harvest Supper in the Orchard' });
});

const create = (body, token = team.owner.token, eventId = event.id) =>
  api('POST', ticketTypesPath(team.org.id, eventId), { token, body });

test('an owner creates a ticket type and gets 201 { ticket_type }', async () => {
  const res = await create({ name: 'Long table seat', price_cents: 6500, quantity: 40, max_per_order: 4 });
  assert.equal(res.status, 201);
  const tt = res.body.ticket_type;
  assertTicketTypeShape(tt);
  assert.equal(tt.event_id, event.id);
  assert.equal(tt.name, 'Long table seat');
  assert.equal(tt.price_cents, 6500);
  assert.equal(tt.quantity, 40);
  assert.equal(tt.max_per_order, 4);
});

test('max_per_order defaults to 10', async () => {
  const res = await create(ticketTypeBody({ name: 'Default limit' }));
  assert.equal(res.status, 201);
  assert.equal(res.body.ticket_type.max_per_order, 10);
});

test('sales_start and sales_end can be left out and are then null', async () => {
  const res = await create(ticketTypeBody({ name: 'No window' }));
  assert.equal(res.status, 201);
  assert.equal(res.body.ticket_type.sales_start, null);
  assert.equal(res.body.ticket_type.sales_end, null);
});

test('remaining equals quantity while nothing is sold or held', async () => {
  const res = await create(ticketTypeBody({ name: 'Untouched', quantity: 37 }));
  assert.equal(res.status, 201);
  assert.equal(res.body.ticket_type.remaining, 37);
});

test('a staff member creates a ticket type', async () => {
  const res = await create(ticketTypeBody({ name: 'Made by staff' }), team.staff.token);
  assert.equal(res.status, 201);
});

test('a new ticket type shows up in the event detail', async () => {
  const res = await create(ticketTypeBody({ name: 'Shows up' }));
  assert.equal(res.status, 201);
  const read = await getEvent(team.staff.token, team.org.id, event.id);
  const found = read.ticket_types.find((t) => t.id === res.body.ticket_type.id);
  assert.deepEqual(found, res.body.ticket_type);
});

test('D21: two ticket types of one event can share a name', async () => {
  const [a, b] = [await create(ticketTypeBody({ name: 'Twin' })), await create(ticketTypeBody({ name: 'Twin' }))];
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.body.ticket_type.id, b.body.ticket_type.id);
});

test('a ticket type can be added to a published event', async () => {
  const live = await createEvent(team.owner.token, team.org.id, { title: 'Already On Sale' });
  await createTicketType(team.owner.token, team.org.id, live.id);
  await publishEvent(team.owner.token, team.org.id, live.id);
  const res = await create(ticketTypeBody({ name: 'Late release' }), team.owner.token, live.id);
  assert.equal(res.status, 201);
  const pub = await api('GET', `/api/events/${live.id}`);
  assert.equal(pub.status, 200);
  assert.ok(pub.body.ticket_types.some((t) => t.id === res.body.ticket_type.id));
});

const accepted = [
  ['price_cents 0 (free)', { price_cents: 0 }],
  ['price_cents 100,000,000', { price_cents: 100000000 }],
  ['quantity 1', { quantity: 1 }],
  ['quantity 1,000,000', { quantity: 1000000 }],
  ['max_per_order 1', { max_per_order: 1 }],
  ['max_per_order 1,000', { max_per_order: 1000 }],
  ['D16: a name of 200 characters', { name: 'n'.repeat(200) }],
];

for (const [label, overrides] of accepted) {
  test(`create accepts ${label}`, async () => {
    const res = await create(ticketTypeBody(overrides));
    assert.equal(res.status, 201);
    for (const [key, value] of Object.entries(overrides)) assert.equal(res.body.ticket_type[key], value);
  });
}

const without = (field) => {
  const body = ticketTypeBody();
  delete body[field];
  return body;
};

const rejected = [
  ['name is missing', () => without('name')],
  ['D16: name is empty', () => ticketTypeBody({ name: '' })],
  ['D16: name is 201 characters', () => ticketTypeBody({ name: 'n'.repeat(201) })],
  ['name is a number', () => ticketTypeBody({ name: 99 })],
  ['price_cents is missing', () => without('price_cents')],
  ['price_cents is -1', () => ticketTypeBody({ price_cents: -1 })],
  ['price_cents is 100,000,001', () => ticketTypeBody({ price_cents: 100000001 })],
  ['price_cents is 19.99', () => ticketTypeBody({ price_cents: 19.99 })],
  ['price_cents is a string', () => ticketTypeBody({ price_cents: '2500' })],
  ['price_cents is null', () => ticketTypeBody({ price_cents: null })],
  ['quantity is missing', () => without('quantity')],
  ['quantity is 0', () => ticketTypeBody({ quantity: 0 })],
  ['quantity is -5', () => ticketTypeBody({ quantity: -5 })],
  ['quantity is 1,000,001', () => ticketTypeBody({ quantity: 1000001 })],
  ['quantity is 2.5', () => ticketTypeBody({ quantity: 2.5 })],
  ['quantity is a string', () => ticketTypeBody({ quantity: '10' })],
  ['max_per_order is 0', () => ticketTypeBody({ max_per_order: 0 })],
  ['max_per_order is 1,001', () => ticketTypeBody({ max_per_order: 1001 })],
  ['max_per_order is 1.5', () => ticketTypeBody({ max_per_order: 1.5 })],
  ['max_per_order is a string', () => ticketTypeBody({ max_per_order: '4' })],
  ['D2: the body has an unknown field', () => ticketTypeBody({ colour: 'teal' })],
  ['D2: the body sets remaining', () => ticketTypeBody({ remaining: 500 })],
  ['D2: the body sets event_id', () => ticketTypeBody({ event_id: UNKNOWN_ID })],
  ['the body is empty', () => ({})],
];

for (const [label, build] of rejected) {
  test(`create returns 400 validation_error when ${label}`, async () => {
    expectError(await create(build()), 400, 'validation_error');
  });
}

test('a rejected create adds no ticket type', async () => {
  const bare = await createEvent(team.owner.token, team.org.id, { title: 'Nothing Added Here' });
  expectError(await create(ticketTypeBody({ quantity: 0 }), team.owner.token, bare.id), 400, 'validation_error');
  const read = await getEvent(team.owner.token, team.org.id, bare.id);
  assert.deepEqual(read.ticket_types, []);
});

test('creating a ticket type on an unknown event returns 404 not_found', async () => {
  expectError(await create(ticketTypeBody(), team.owner.token, UNKNOWN_ID), 404, 'not_found');
  expectError(await create(ticketTypeBody(), team.owner.token, 'not-an-id'), 404, 'not_found');
});

test('D5: there is no route to delete a ticket type', async () => {
  const made = await createTicketType(team.owner.token, team.org.id, event.id, { name: 'Here to stay' });
  expectError(
    await api('DELETE', ticketTypePath(team.org.id, event.id, made.id), { token: team.owner.token }),
    404, 'not_found',
  );
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.ok(read.ticket_types.some((t) => t.id === made.id));
});
