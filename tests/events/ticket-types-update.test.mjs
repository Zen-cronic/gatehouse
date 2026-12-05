// Editing ticket types: PATCH .../ticket-types/{ttId}.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import {
  setupTeam, ticketTypePath, getEvent, assertTicketTypeShape, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
let event;
let sibling;

before(async () => {
  team = await setupTeam();
  event = await createEvent(team.owner.token, team.org.id, { title: 'Printmakers Fair' });
  sibling = await createEvent(team.owner.token, team.org.id, { title: 'Bookbinders Fair' });
});

const fresh = (overrides = {}) =>
  createTicketType(team.owner.token, team.org.id, event.id, {
    name: 'Day pass', price_cents: 1800, quantity: 25, max_per_order: 6, ...overrides,
  });

const patch = (ttId, body, token = team.owner.token, eventId = event.id) =>
  api('PATCH', ticketTypePath(team.org.id, eventId, ttId), { token, body });

test('PATCH with a new name returns 200 { ticket_type } and changes only the name', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, { name: 'Weekend pass' });
  assert.equal(res.status, 200);
  assertTicketTypeShape(res.body.ticket_type);
  assert.deepEqual(res.body.ticket_type, { ...tt, name: 'Weekend pass' });
});

test('PATCH with a new price changes only the price', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, { price_cents: 0 });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_type, { ...tt, price_cents: 0 });
});

test('PATCH with a new max_per_order changes only max_per_order', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, { max_per_order: 1000 });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_type, { ...tt, max_per_order: 1000 });
});

test('PATCH with a new quantity moves remaining with it', async () => {
  const tt = await fresh();
  const up = await patch(tt.id, { quantity: 60 });
  assert.equal(up.status, 200);
  assert.deepEqual(up.body.ticket_type, { ...tt, quantity: 60, remaining: 60 });
  const down = await patch(tt.id, { quantity: 1 });
  assert.equal(down.status, 200);
  assert.deepEqual(down.body.ticket_type, { ...tt, quantity: 1, remaining: 1 });
});

test('PATCH with several fields changes them all', async () => {
  const tt = await fresh();
  const body = { name: 'Patron pass', price_cents: 12000, quantity: 5, max_per_order: 2 };
  const res = await patch(tt.id, body);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_type, { ...tt, ...body, remaining: 5 });
});

test('a PATCH is saved: the event detail shows it', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, { name: 'Saved name' });
  assert.equal(res.status, 200);
  const read = await getEvent(team.staff.token, team.org.id, event.id);
  assert.deepEqual(read.ticket_types.find((t) => t.id === tt.id), res.body.ticket_type);
});

test('a staff member can edit a ticket type', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, { name: 'Edited by staff' }, team.staff.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.name, 'Edited by staff');
});

test('D22: PATCH {} returns 200 and changes nothing', async () => {
  const tt = await fresh();
  const res = await patch(tt.id, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_type, tt);
});

test('D21: a ticket type can be renamed to the name of another one', async () => {
  const [a, b] = [await fresh({ name: 'Morning' }), await fresh({ name: 'Afternoon' })];
  const res = await patch(b.id, { name: 'Morning' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ticket_type.name, a.name);
});

const invalidPatches = [
  ['D16: an empty name', { name: '' }],
  ['D16: a name of 201 characters', { name: 'n'.repeat(201) }],
  ['a name that is null', { name: null }],
  ['price_cents -1', { price_cents: -1 }],
  ['price_cents 100,000,001', { price_cents: 100000001 }],
  ['price_cents 0.5', { price_cents: 0.5 }],
  ['price_cents as a string', { price_cents: '1800' }],
  ['quantity 0', { quantity: 0 }],
  ['quantity 1,000,001', { quantity: 1000001 }],
  ['quantity 3.3', { quantity: 3.3 }],
  ['quantity null', { quantity: null }],
  ['max_per_order 0', { max_per_order: 0 }],
  ['max_per_order 1,001', { max_per_order: 1001 }],
  ['D2: an unknown field', { colour: 'ochre' }],
  ['D2: remaining', { remaining: 3 }],
  ['D2: event_id', { event_id: UNKNOWN_ID }],
];

for (const [label, body] of invalidPatches) {
  test(`PATCH with ${label} returns 400 validation_error and changes nothing`, async () => {
    const tt = await fresh();
    expectError(await patch(tt.id, body), 400, 'validation_error');
    const read = await getEvent(team.owner.token, team.org.id, event.id);
    assert.deepEqual(read.ticket_types.find((t) => t.id === tt.id), tt);
  });
}

test('a PATCH with one valid and one invalid field changes nothing', async () => {
  const tt = await fresh();
  expectError(await patch(tt.id, { name: 'Half applied', quantity: -1 }), 400, 'validation_error');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.ticket_types.find((t) => t.id === tt.id).name, tt.name);
});

test('PATCH on an unknown ticket type returns 404 not_found', async () => {
  expectError(await patch(UNKNOWN_ID, { name: 'Ghost' }), 404, 'not_found');
  expectError(await patch('not-an-id', { name: 'Ghost' }), 404, 'not_found');
});

test('PATCH on an unknown event returns 404 not_found', async () => {
  const tt = await fresh();
  expectError(await patch(tt.id, { name: 'Wrong event' }, team.owner.token, UNKNOWN_ID), 404, 'not_found');
});

test('a ticket type reached through another event of the same org returns 404 not_found', async () => {
  const tt = await fresh();
  expectError(await patch(tt.id, { name: 'Wrong event' }, team.owner.token, sibling.id), 404, 'not_found');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.ticket_types.find((t) => t.id === tt.id).name, tt.name);
});

test('D1: a wrong event in the path is a 404 even when the body is invalid', async () => {
  const tt = await fresh();
  expectError(await patch(tt.id, { quantity: 0 }, team.owner.token, sibling.id), 404, 'not_found');
});
