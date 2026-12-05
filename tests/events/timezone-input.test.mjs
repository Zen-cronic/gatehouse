// Time zone names and local time formats: what is accepted, what is rejected,
// and how local times are written back (D18, D19).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg } from '../helpers/fixtures.mjs';
import { eventBody, eventsPath, eventPath } from '../helpers/events.mjs';

let owner;
let org;

before(async () => {
  owner = await registerUser({ name: 'Cornelius Adeyemi' });
  org = await createOrg(owner.token, { name: 'Greenwich Street Observatory' });
});

const create = (overrides) =>
  api('POST', eventsPath(org.id), { token: owner.token, body: eventBody(overrides) });

const unknownZones = [
  ['a made-up region', 'Mars/Olympus_Mons'],
  ['a made-up city', 'America/Torontoo'],
  ['an empty string', ''],
  ['a city without its region', 'Toronto'],
  ['free text', 'Eastern Time'],
];

for (const [label, zone] of unknownZones) {
  test(`an unknown zone (${label}) returns 400 validation_error`, async () => {
    expectError(await create({ timezone: zone }), 400, 'validation_error');
  });
}

const rawOffsets = ['+05:00', '-04:00', '+0530', 'UTC+5', 'GMT-4', '-05'];

for (const zone of rawOffsets) {
  test(`D19: the raw offset "${zone}" as a zone returns 400 validation_error`, async () => {
    expectError(await create({ timezone: zone }), 400, 'validation_error');
  });
}

test('D19: an alias zone name is accepted and returned as sent', async () => {
  const res = await create({ timezone: 'Asia/Calcutta', starts_at_local: '2027-06-01T09:00', ends_at_local: '2027-06-01T11:00' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.timezone, 'Asia/Calcutta');
  assert.equal(res.body.event.starts_at, '2027-06-01T03:30:00Z');
});

test('an unknown zone on PATCH returns 400 validation_error and keeps the old zone', async () => {
  const created = await create({ timezone: 'Europe/London' });
  assert.equal(created.status, 201);
  const path = eventPath(org.id, created.body.event.id);
  expectError(await api('PATCH', path, { token: owner.token, body: { timezone: 'Europe/Londonn' } }), 400, 'validation_error');
  expectError(await api('PATCH', path, { token: owner.token, body: { timezone: '+01:00' } }), 400, 'validation_error');
  const after = await api('GET', path, { token: owner.token });
  assert.equal(after.body.event.timezone, 'Europe/London');
});

test('D18: a local time with seconds is returned exactly as sent', async () => {
  const res = await create({ starts_at_local: '2027-05-04T18:00:00', ends_at_local: '2027-05-04T20:30:00' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at_local, '2027-05-04T18:00:00');
  assert.equal(res.body.event.ends_at_local, '2027-05-04T20:30:00');
  assert.equal(res.body.event.starts_at, '2027-05-04T22:00:00Z');
  assert.equal(res.body.event.ends_at, '2027-05-05T00:30:00Z');
});

test('D18: a local time without seconds is returned without seconds', async () => {
  const res = await create({ starts_at_local: '2027-05-04T18:00', ends_at_local: '2027-05-04T20:30' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at_local, '2027-05-04T18:00');
  assert.equal(res.body.event.ends_at_local, '2027-05-04T20:30');
  assert.equal(res.body.event.starts_at, '2027-05-04T22:00:00Z');
});

test('D18: each local time keeps its own form when the two differ', async () => {
  const res = await create({ starts_at_local: '2027-05-04T18:00:00', ends_at_local: '2027-05-04T20:30' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at_local, '2027-05-04T18:00:00');
  assert.equal(res.body.event.ends_at_local, '2027-05-04T20:30');
});

test('D18: seconds that are not zero are kept in the local and the UTC time', async () => {
  const res = await create({ starts_at_local: '2027-05-04T18:00:30', ends_at_local: '2027-05-04T20:30:45' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at_local, '2027-05-04T18:00:30');
  assert.equal(res.body.event.ends_at_local, '2027-05-04T20:30:45');
  assert.equal(res.body.event.starts_at, '2027-05-04T22:00:30Z');
  assert.equal(res.body.event.ends_at, '2027-05-05T00:30:45Z');
});

test('D18: a PATCH with seconds is returned as sent and leaves the other local time as it was', async () => {
  const created = await create({ starts_at_local: '2027-05-04T18:00', ends_at_local: '2027-05-04T20:30' });
  assert.equal(created.status, 201);
  const res = await api('PATCH', eventPath(org.id, created.body.event.id), {
    token: owner.token, body: { ends_at_local: '2027-05-04T21:00:00' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.starts_at_local, '2027-05-04T18:00');
  assert.equal(res.body.event.ends_at_local, '2027-05-04T21:00:00');
  assert.equal(res.body.event.ends_at, '2027-05-05T01:00:00Z');
});

const badLocalTimes = [
  ['D18: has a Z suffix', '2027-05-04T18:00Z'],
  ['D18: has a positive offset', '2027-05-04T18:00+02:00'],
  ['D18: has a negative offset', '2027-05-04T18:00:00-04:00'],
  ['D18: is the 30th of February', '2027-02-30T18:00'],
  ['D18: is the 29th of February in a year that is not a leap year', '2027-02-29T18:00'],
  ['D18: is the 31st of April', '2027-04-31T18:00'],
  ['D18: has month 13', '2027-13-01T18:00'],
  ['D18: has hour 24', '2027-05-04T24:00'],
  ['D18: has minute 60', '2027-05-04T18:60'],
  ['D18: has second 60', '2027-05-04T18:00:60'],
  ['D18: is a date with no time', '2027-05-04'],
  ['D18: uses a space in place of the T', '2027-05-04 18:00'],
  ['D18: has fractions of a second', '2027-05-04T18:00:00.500'],
  ['D18: has no minutes', '2027-05-04T18'],
  ['is an empty string', ''],
  ['is free text', 'tomorrow at six'],
  ['is null', null],
];

for (const [label, value] of badLocalTimes) {
  test(`starts_at_local that ${label} returns 400 validation_error`, async () => {
    expectError(await create({ starts_at_local: value, ends_at_local: '2027-12-31T23:00' }), 400, 'validation_error');
  });
}

test('D18: ends_at_local with an offset returns 400 validation_error', async () => {
  expectError(
    await create({ starts_at_local: '2027-05-04T18:00', ends_at_local: '2027-05-04T21:00Z' }),
    400, 'validation_error',
  );
});

test('D18: ends_at_local on an impossible date returns 400 validation_error', async () => {
  expectError(
    await create({ starts_at_local: '2027-06-30T18:00', ends_at_local: '2027-06-31T21:00' }),
    400, 'validation_error',
  );
});

test('ends_at is compared with starts_at as instants, across a fall back', async () => {
  // 01:45 and 01:15 both take the earlier occurrence, so the end is before the start.
  expectError(
    await create({ timezone: 'America/Toronto', starts_at_local: '2027-11-07T01:45', ends_at_local: '2027-11-07T01:15' }),
    400, 'validation_error',
  );
});
