// Publishing events: POST /api/orgs/{orgId}/events/{eventId}/publish.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, localTime } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventPath, getEvent, cancelEvent, listAll, assertEventShape, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;

before(async () => {
  team = await setupTeam();
});

const draft = (overrides = {}) =>
  createEvent(team.owner.token, team.org.id, { title: 'Paper Boat Regatta', ...overrides });

const addTicketType = (eventId, overrides = {}) =>
  createTicketType(team.owner.token, team.org.id, eventId, overrides);

const publish = (eventId, token = team.owner.token) =>
  api('POST', `${eventPath(team.org.id, eventId)}/publish`, { token });

test('publishing an event with no ticket types returns 409 no_ticket_types', async () => {
  const event = await draft();
  expectError(await publish(event.id), 409, 'no_ticket_types');
});

test('an event refused for no_ticket_types stays a draft and stays off the public routes', async () => {
  const event = await draft();
  expectError(await publish(event.id), 409, 'no_ticket_types');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.event.status, 'draft');
  expectError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
});

test('publishing an event with one ticket type returns 200 { event } with status published', async () => {
  const event = await draft();
  await addTicketType(event.id);
  const res = await publish(event.id);
  assert.equal(res.status, 200);
  assertEventShape(res.body.event);
  assert.deepEqual(res.body.event, { ...event, status: 'published' });
});

test('a staff member can publish', async () => {
  const event = await draft();
  await addTicketType(event.id);
  const res = await publish(event.id, team.staff.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'published');
});

test('a published event is saved as published for members', async () => {
  const event = await draft();
  await addTicketType(event.id);
  await publish(event.id);
  const read = await getEvent(team.staff.token, team.org.id, event.id);
  assert.equal(read.event.status, 'published');
});

test('a published event appears on the public detail route and in the public list', async () => {
  const event = await draft();
  const tt = await addTicketType(event.id, { name: 'Dockside spot' });
  expectError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
  await publish(event.id);
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.event.status, 'published');
  assert.deepEqual(pub.body.ticket_types.map((t) => t.id), [tt.id]);
  const listed = await listAll(`/api/events?org=${team.org.slug}`);
  assert.ok(listed.some((e) => e.id === event.id));
});

test('publishing an event that is already published returns 200 and changes nothing', async () => {
  const event = await draft();
  await addTicketType(event.id);
  const first = await publish(event.id);
  assert.equal(first.status, 200);
  const second = await publish(event.id);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.event, first.body.event);
  const third = await publish(event.id, team.staff.token);
  assert.equal(third.status, 200);
  assert.deepEqual(third.body.event, first.body.event);
});

test('two publishes at the same moment both return 200', async () => {
  const event = await draft();
  await addTicketType(event.id);
  const [a, b] = await Promise.all([publish(event.id), publish(event.id, team.staff.token)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.event.status, 'published');
  assert.equal(b.body.event.status, 'published');
});

test('an event with several ticket types can be published', async () => {
  const event = await draft();
  await addTicketType(event.id, { name: 'Adult' });
  await addTicketType(event.id, { name: 'Child', price_cents: 0 });
  const res = await publish(event.id);
  assert.equal(res.status, 200);
});

test('D17: an event in the past can be published', async () => {
  const event = await draft({ starts_at_local: localTime(-2, 10), ends_at_local: localTime(-2, 13) });
  await addTicketType(event.id);
  const res = await publish(event.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'published');
});

test('publishing a cancelled event returns 409 event_cancelled', async () => {
  const event = await draft();
  await addTicketType(event.id);
  const cancelled = await cancelEvent(team.owner.token, team.org.id, event.id);
  assert.equal(cancelled.status, 200);
  expectError(await publish(event.id), 409, 'event_cancelled');
});

test('publishing a cancelled event with no ticket types returns 409 event_cancelled', async () => {
  const event = await draft();
  const cancelled = await cancelEvent(team.owner.token, team.org.id, event.id);
  assert.equal(cancelled.status, 200);
  const res = await publish(event.id);
  assert.equal(res.status, 409);
  // Both 409s apply; the spec does not order them, so only the status is checked.
  assert.ok(['event_cancelled', 'no_ticket_types'].includes(res.body.error.code));
});

test('publishing an unknown event returns 404 not_found', async () => {
  expectError(await publish(UNKNOWN_ID), 404, 'not_found');
  expectError(await publish('not-an-id'), 404, 'not_found');
});

test('D2: status cannot be changed with PATCH, so publish is the only way to publish', async () => {
  const event = await draft();
  await addTicketType(event.id);
  expectError(
    await api('PATCH', eventPath(team.org.id, event.id), { token: team.owner.token, body: { status: 'published' } }),
    400, 'validation_error',
  );
  expectError(await api('GET', `/api/events/${event.id}`), 404, 'not_found');
});

test('D5: there is no unpublish route', async () => {
  const event = await draft();
  await addTicketType(event.id);
  await publish(event.id);
  expectError(
    await api('POST', `${eventPath(team.org.id, event.id)}/unpublish`, { token: team.owner.token }),
    404, 'not_found',
  );
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.event.status, 'published');
});
