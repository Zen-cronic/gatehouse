// Creating events: POST /api/orgs/{orgId}/events.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, BASE_URL, expectError } from '../helpers/api.mjs';
import { localTime } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventBody, eventsPath, eventPath, assertEventShape, UTC_SECONDS,
} from '../helpers/events.mjs';

let team;

before(async () => {
  team = await setupTeam();
});

const create = (body, token = team.owner.token) =>
  api('POST', eventsPath(team.org.id), { token, body });

test('an owner creates an event and gets 201 with a draft event', async () => {
  const body = eventBody({
    title: 'Winter Brass on the Pier',
    description: 'Four brass bands, one pier, hot cider.',
    timezone: 'America/Toronto',
    starts_at_local: '2027-01-15T19:00',
    ends_at_local: '2027-01-15T22:30',
  });
  const res = await create(body);
  assert.equal(res.status, 201);
  const { event } = res.body;
  assertEventShape(event);
  assert.equal(event.status, 'draft');
  assert.equal(event.org_id, team.org.id);
  assert.equal(event.title, body.title);
  assert.equal(event.description, body.description);
  assert.equal(event.timezone, 'America/Toronto');
  assert.equal(event.starts_at_local, '2027-01-15T19:00');
  assert.equal(event.ends_at_local, '2027-01-15T22:30');
  assert.equal(event.starts_at, '2027-01-16T00:00:00Z');
  assert.equal(event.ends_at, '2027-01-16T03:30:00Z');
});

test('a new event has no cover: cover_url is null', async () => {
  const res = await create(eventBody());
  assert.equal(res.status, 201);
  assert.equal(res.body.event.cover_url, null);
});

test('D3: created_at is UTC with whole seconds and a Z', async () => {
  const res = await create(eventBody());
  assert.equal(res.status, 201);
  assert.match(res.body.event.created_at, UTC_SECONDS);
});

test('a staff member creates an event', async () => {
  const res = await create(eventBody(), team.staff.token);
  assert.equal(res.status, 201);
  assert.equal(res.body.event.status, 'draft');
});

test('a created event can be read back by a member', async () => {
  const created = await create(eventBody({ title: 'Tide Pool Readings' }));
  assert.equal(created.status, 201);
  const res = await api('GET', eventPath(team.org.id, created.body.event.id), { token: team.staff.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.event, created.body.event);
});

test('two events get different ids', async () => {
  const [a, b] = await Promise.all([create(eventBody()), create(eventBody())]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.body.event.id, b.body.event.id);
});

test('D16: description is optional and defaults to an empty string', async () => {
  const body = eventBody();
  delete body.description;
  const res = await create(body);
  assert.equal(res.status, 201);
  assert.equal(res.body.event.description, '');
});

test('D16: a title of 200 characters is accepted', async () => {
  const title = 'T'.repeat(200);
  const res = await create(eventBody({ title }));
  assert.equal(res.status, 201);
  assert.equal(res.body.event.title, title);
});

test('D16: a description of 10,000 characters is accepted', async () => {
  const res = await create(eventBody({ description: 'd'.repeat(10000) }));
  assert.equal(res.status, 201);
  assert.equal(res.body.event.description.length, 10000);
});

test('D17: an event in the past can be created', async () => {
  const res = await create(eventBody({ starts_at_local: localTime(-3, 18), ends_at_local: localTime(-3, 21) }));
  assert.equal(res.status, 201);
  assert.equal(res.body.event.status, 'draft');
});

const without = (field) => {
  const body = eventBody();
  delete body[field];
  return body;
};

const invalidBodies = [
  ['title is missing', () => without('title')],
  ['D16: title is an empty string', () => eventBody({ title: '' })],
  ['D16: title is 201 characters', () => eventBody({ title: 'T'.repeat(201) })],
  ['title is a number', () => eventBody({ title: 42 })],
  ['title is null', () => eventBody({ title: null })],
  ['D16: description is 10,001 characters', () => eventBody({ description: 'd'.repeat(10001) })],
  ['description is a number', () => eventBody({ description: 7 })],
  ['timezone is missing', () => without('timezone')],
  ['timezone is a number', () => eventBody({ timezone: 5 })],
  ['starts_at_local is missing', () => without('starts_at_local')],
  ['ends_at_local is missing', () => without('ends_at_local')],
  ['starts_at_local is a number', () => eventBody({ starts_at_local: 1800000000 })],
  ['ends_at_local is not a time', () => eventBody({ ends_at_local: 'next friday' })],
  ['ends_at equals starts_at', () => eventBody({ starts_at_local: '2027-05-20T18:00', ends_at_local: '2027-05-20T18:00' })],
  ['ends_at is before starts_at', () => eventBody({ starts_at_local: '2027-05-20T18:00', ends_at_local: '2027-05-20T17:59' })],
  ['ends_at is a day before starts_at', () => eventBody({ starts_at_local: '2027-05-20T18:00', ends_at_local: '2027-05-19T21:00' })],
  ['D2: the body has an unknown field', () => eventBody({ venue: 'Pier 4' })],
  ['D2: the body sets status', () => eventBody({ status: 'published' })],
  ['D2: the body sets org_id', () => eventBody({ org_id: team.rivalOrg.id })],
  ['the body is empty', () => ({})],
];

for (const [label, build] of invalidBodies) {
  test(`create returns 400 validation_error when ${label}`, async () => {
    expectError(await create(build()), 400, 'validation_error');
  });
}

test('D6: a body that is a JSON array returns 400 validation_error', async () => {
  expectError(await create([eventBody()]), 400, 'validation_error');
});

test('D6: malformed JSON returns 400 validation_error', async () => {
  const res = await fetch(`${BASE_URL}${eventsPath(team.org.id)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${team.owner.token}`, 'content-type': 'application/json' },
    body: '{"title": "Half a body",',
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.code, 'validation_error');
  assert.equal(typeof body.error.message, 'string');
});

test('a rejected create leaves no event behind', async () => {
  const title = `Never Happened ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  expectError(await create(eventBody({ title, ends_at_local: 'soon' })), 400, 'validation_error');
  const res = await api('GET', `${eventsPath(team.org.id)}?limit=100`, { token: team.owner.token });
  assert.equal(res.status, 200);
  assert.ok(!res.body.items.some((e) => e.title === title));
});
