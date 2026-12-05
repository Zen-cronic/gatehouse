// Editing events: PATCH /api/orgs/{orgId}/events/{eventId}.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, publishEvent, localTime } from '../helpers/fixtures.mjs';
import { setupTeam, eventPath, getEvent, assertEventShape, UNKNOWN_ID } from '../helpers/events.mjs';

let team;

before(async () => {
  team = await setupTeam();
});

const fresh = (overrides = {}) =>
  createEvent(team.owner.token, team.org.id, {
    title: 'Cello Suites at Dusk',
    description: 'Six suites, one player.',
    timezone: 'America/Toronto',
    starts_at_local: '2027-09-10T19:00',
    ends_at_local: '2027-09-10T21:00',
    ...overrides,
  });

const patch = (eventId, body, token = team.owner.token) =>
  api('PATCH', eventPath(team.org.id, eventId), { token, body });

test('PATCH with a new title returns 200 { event } and changes only the title', async () => {
  const event = await fresh();
  const res = await patch(event.id, { title: 'Cello Suites at Dawn' });
  assert.equal(res.status, 200);
  assertEventShape(res.body.event);
  assert.deepEqual(res.body.event, { ...event, title: 'Cello Suites at Dawn' });
});

test('PATCH with a new description changes only the description', async () => {
  const event = await fresh();
  const res = await patch(event.id, { description: 'Now with an interval.' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.event, { ...event, description: 'Now with an interval.' });
});

test('PATCH with a new starts_at_local moves starts_at and leaves the end alone', async () => {
  const event = await fresh();
  const res = await patch(event.id, { starts_at_local: '2027-09-10T18:30' });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.starts_at_local, '2027-09-10T18:30');
  assert.equal(res.body.event.starts_at, '2027-09-10T22:30:00Z');
  assert.equal(res.body.event.ends_at_local, event.ends_at_local);
  assert.equal(res.body.event.ends_at, event.ends_at);
  assert.equal(res.body.event.title, event.title);
});

test('PATCH with a new ends_at_local moves ends_at and leaves the start alone', async () => {
  const event = await fresh();
  const res = await patch(event.id, { ends_at_local: '2027-09-10T23:15' });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.ends_at_local, '2027-09-10T23:15');
  assert.equal(res.body.event.ends_at, '2027-09-11T03:15:00Z');
  assert.equal(res.body.event.starts_at, event.starts_at);
});

test('PATCH with every create field changes them all', async () => {
  const event = await fresh();
  const body = {
    title: 'Fado by the Canal',
    description: 'Moved, renamed and rescheduled.',
    timezone: 'Europe/London',
    starts_at_local: '2027-08-10T19:30',
    ends_at_local: '2027-08-10T22:00',
  };
  const res = await patch(event.id, body);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.event, {
    ...event, ...body, starts_at: '2027-08-10T18:30:00Z', ends_at: '2027-08-10T21:00:00Z',
  });
});

test('a PATCH is saved: the next read shows it', async () => {
  const event = await fresh();
  const res = await patch(event.id, { title: 'Saved Title' });
  assert.equal(res.status, 200);
  const read = await getEvent(team.staff.token, team.org.id, event.id);
  assert.deepEqual(read.event, res.body.event);
});

test('a staff member can edit an event', async () => {
  const event = await fresh();
  const res = await patch(event.id, { title: 'Edited by staff' }, team.staff.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.event.title, 'Edited by staff');
});

test('D22: PATCH {} returns 200 and changes nothing', async () => {
  const event = await fresh();
  const res = await patch(event.id, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.event, event);
});

test('D22: PATCH validates the merged result: a new end before the stored start is 400', async () => {
  const event = await fresh();
  expectError(await patch(event.id, { ends_at_local: '2027-09-10T18:00' }), 400, 'validation_error');
  expectError(await patch(event.id, { ends_at_local: '2027-09-10T19:00' }), 400, 'validation_error');
});

test('D22: PATCH validates the merged result: a new start after the stored end is 400', async () => {
  const event = await fresh();
  expectError(await patch(event.id, { starts_at_local: '2027-09-10T22:00' }), 400, 'validation_error');
});

test('D22: a new start and end sent together are checked against each other', async () => {
  const event = await fresh();
  const res = await patch(event.id, { starts_at_local: '2027-10-01T10:00', ends_at_local: '2027-10-01T11:00' });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.starts_at, '2027-10-01T14:00:00Z');
  assert.equal(res.body.event.ends_at, '2027-10-01T15:00:00Z');
});

const invalidPatches = [
  ['D16: an empty title', { title: '' }],
  ['D16: a title of 201 characters', { title: 'T'.repeat(201) }],
  ['a title that is a number', { title: 12 }],
  ['a title that is null', { title: null }],
  ['D16: a description of 10,001 characters', { description: 'd'.repeat(10001) }],
  ['a starts_at_local that is not a time', { starts_at_local: 'later' }],
  ['D18: an ends_at_local with an offset', { ends_at_local: '2027-09-10T21:00-04:00' }],
  ['D2: an unknown field', { venue: 'The Old Mill' }],
  ['D2: status', { status: 'published' }],
  ['D2: status set back to draft', { status: 'draft' }],
  ['D2: org_id', { org_id: UNKNOWN_ID }],
  ['D2: cover_url', { cover_url: 'https://images.example.org/cover.png' }],
  ['D2: starts_at in UTC', { starts_at: '2027-09-10T23:00:00Z' }],
];

for (const [label, body] of invalidPatches) {
  test(`PATCH with ${label} returns 400 validation_error`, async () => {
    const event = await fresh();
    expectError(await patch(event.id, body), 400, 'validation_error');
    const read = await getEvent(team.owner.token, team.org.id, event.id);
    assert.deepEqual(read.event, event);
  });
}

test('a PATCH with one valid and one invalid field changes nothing', async () => {
  const event = await fresh();
  expectError(await patch(event.id, { title: 'Half Applied', ends_at_local: 'never' }), 400, 'validation_error');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.event.title, event.title);
});

test('D17: an event that has already started can still be edited', async () => {
  const event = await fresh({ starts_at_local: localTime(-2, 10), ends_at_local: localTime(-2, 12) });
  const res = await patch(event.id, { title: 'Edited after the fact' });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.title, 'Edited after the fact');
});

test('D17: an event can be moved into the past', async () => {
  const event = await fresh();
  const res = await patch(event.id, { starts_at_local: localTime(-5, 10), ends_at_local: localTime(-5, 12) });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.starts_at_local, localTime(-5, 10));
});

test('a published event can be edited and stays published', async () => {
  const event = await fresh();
  await createTicketType(team.owner.token, team.org.id, event.id);
  await publishEvent(team.owner.token, team.org.id, event.id);
  const res = await patch(event.id, { title: 'Renamed While On Sale' });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'published');
  const pub = await api('GET', `/api/events/${event.id}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.event.title, 'Renamed While On Sale');
});

test('PATCH on an unknown event returns 404 not_found', async () => {
  expectError(await patch(UNKNOWN_ID, { title: 'Nobody Home' }), 404, 'not_found');
});

test('D5: there is no route to delete an event', async () => {
  const event = await fresh();
  expectError(await api('DELETE', eventPath(team.org.id, event.id), { token: team.owner.token }), 404, 'not_found');
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.equal(read.event.status, 'draft');
});
