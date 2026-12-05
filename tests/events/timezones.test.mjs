// Time zones: wall-clock times in, local and UTC times out, with real zones
// and real 2027 transition dates.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg } from '../helpers/fixtures.mjs';
import { eventBody, eventsPath, eventPath } from '../helpers/events.mjs';

let owner;
let org;

before(async () => {
  owner = await registerUser({ name: 'Henrietta Abimbola' });
  org = await createOrg(owner.token, { name: 'Meridian Clockworks Festival' });
});

const create = (overrides) =>
  api('POST', eventsPath(org.id), { token: owner.token, body: eventBody(overrides) });

// [zone, starts_at_local, ends_at_local, starts_at, ends_at, note]
const conversions = [
  ['America/Toronto', '2027-01-15T10:00', '2027-01-15T12:00', '2027-01-15T15:00:00Z', '2027-01-15T17:00:00Z', 'winter, UTC-5'],
  ['America/Toronto', '2027-07-15T10:00', '2027-07-15T12:00', '2027-07-15T14:00:00Z', '2027-07-15T16:00:00Z', 'summer, UTC-4'],
  ['America/Toronto', '2028-02-29T10:00', '2028-02-29T12:00', '2028-02-29T15:00:00Z', '2028-02-29T17:00:00Z', 'leap day'],
  ['Europe/London', '2027-01-20T19:30', '2027-01-20T22:00', '2027-01-20T19:30:00Z', '2027-01-20T22:00:00Z', 'winter, UTC+0'],
  ['Europe/London', '2027-08-10T19:30', '2027-08-10T22:00', '2027-08-10T18:30:00Z', '2027-08-10T21:00:00Z', 'summer, UTC+1'],
  ['Australia/Sydney', '2027-01-20T18:00', '2027-01-20T21:00', '2027-01-20T07:00:00Z', '2027-01-20T10:00:00Z', 'southern summer, UTC+11'],
  ['Australia/Sydney', '2027-07-20T08:00', '2027-07-20T09:00', '2027-07-19T22:00:00Z', '2027-07-19T23:00:00Z', 'UTC+10, the UTC date is the day before'],
  ['Asia/Kolkata', '2027-06-01T09:00', '2027-06-01T11:00', '2027-06-01T03:30:00Z', '2027-06-01T05:30:00Z', 'a 30 minute offset'],
  ['Asia/Kathmandu', '2027-06-01T09:00', '2027-06-01T11:00', '2027-06-01T03:15:00Z', '2027-06-01T05:15:00Z', 'a 45 minute offset'],
  ['America/St_Johns', '2027-07-01T12:00', '2027-07-01T13:00', '2027-07-01T14:30:00Z', '2027-07-01T15:30:00Z', 'UTC-2:30 in summer'],
  ['Pacific/Chatham', '2027-06-01T09:00', '2027-06-01T10:00', '2027-05-31T20:15:00Z', '2027-05-31T21:15:00Z', 'UTC+12:45'],
  // Just outside a spring-forward gap.
  ['America/Toronto', '2027-03-14T01:59', '2027-03-14T03:00', '2027-03-14T06:59:00Z', '2027-03-14T07:00:00Z', 'the minute before and the minute after the gap are one minute apart'],
  ['Europe/London', '2027-03-28T00:45', '2027-03-28T02:00', '2027-03-28T00:45:00Z', '2027-03-28T01:00:00Z', 'either side of the London gap'],
  ['Australia/Sydney', '2027-10-03T01:30', '2027-10-03T03:00', '2027-10-02T15:30:00Z', '2027-10-02T16:00:00Z', 'either side of the Sydney gap'],
  ['Australia/Lord_Howe', '2027-10-03T01:45', '2027-10-03T02:30', '2027-10-02T15:15:00Z', '2027-10-02T15:30:00Z', 'a 30 minute jump: 02:30 exists'],
  // Just after a fall-back overlap.
  ['America/Toronto', '2027-11-07T00:45', '2027-11-07T02:00', '2027-11-07T04:45:00Z', '2027-11-07T07:00:00Z', 'before and after the Toronto overlap'],
];

for (const [zone, startLocal, endLocal, startUtc, endUtc, note] of conversions) {
  test(`${zone} ${startLocal} is ${startUtc} (${note})`, async () => {
    const res = await create({ timezone: zone, starts_at_local: startLocal, ends_at_local: endLocal });
    assert.equal(res.status, 201);
    const { event } = res.body;
    assert.equal(event.timezone, zone);
    assert.equal(event.starts_at_local, startLocal);
    assert.equal(event.ends_at_local, endLocal);
    assert.equal(event.starts_at, startUtc);
    assert.equal(event.ends_at, endUtc);
  });
}

// A local time that occurs twice takes the earlier occurrence.
// [zone, ambiguous local, earlier occurrence in UTC, end local, end UTC]
const overlaps = [
  ['America/Toronto', '2027-11-07T01:30', '2027-11-07T05:30:00Z', '2027-11-07T03:00', '2027-11-07T08:00:00Z'],
  ['America/Toronto', '2027-11-07T01:00', '2027-11-07T05:00:00Z', '2027-11-07T03:00', '2027-11-07T08:00:00Z'],
  ['Europe/London', '2027-10-31T01:30', '2027-10-31T00:30:00Z', '2027-10-31T03:00', '2027-10-31T03:00:00Z'],
  ['Australia/Sydney', '2027-04-04T02:30', '2027-04-03T15:30:00Z', '2027-04-04T04:00', '2027-04-03T18:00:00Z'],
  ['Australia/Lord_Howe', '2027-04-04T01:45', '2027-04-03T14:45:00Z', '2027-04-04T03:00', '2027-04-03T16:30:00Z'],
];

for (const [zone, local, utc, endLocal, endUtc] of overlaps) {
  test(`fall back: ${zone} ${local} resolves to the earlier occurrence, ${utc}`, async () => {
    const res = await create({ timezone: zone, starts_at_local: local, ends_at_local: endLocal });
    assert.equal(res.status, 201);
    assert.equal(res.body.event.starts_at_local, local);
    assert.equal(res.body.event.starts_at, utc);
    assert.equal(res.body.event.ends_at, endUtc);
  });
}

test('fall back: an ambiguous ends_at_local also takes the earlier occurrence', async () => {
  const res = await create({
    timezone: 'America/Toronto', starts_at_local: '2027-11-07T00:30', ends_at_local: '2027-11-07T01:30',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at, '2027-11-07T04:30:00Z');
  assert.equal(res.body.event.ends_at, '2027-11-07T05:30:00Z');
});

// A local time inside a spring-forward gap does not exist.
const gaps = [
  ['America/Toronto', '2027-03-14T02:30'],
  ['America/Toronto', '2027-03-14T02:00'],
  ['America/Toronto', '2027-03-14T02:59'],
  ['Europe/London', '2027-03-28T01:30'],
  ['Australia/Sydney', '2027-10-03T02:30'],
  ['Australia/Lord_Howe', '2027-10-03T02:15'],
  ['America/St_Johns', '2027-03-14T02:30'],
];

for (const [zone, local] of gaps) {
  test(`spring forward: ${zone} ${local} as starts_at_local returns 400 invalid_local_time`, async () => {
    const day = local.slice(0, 10);
    expectError(
      await create({ timezone: zone, starts_at_local: local, ends_at_local: `${day}T12:00` }),
      400, 'invalid_local_time',
    );
  });
}

test('spring forward: a missing ends_at_local returns 400 invalid_local_time', async () => {
  expectError(
    await create({ timezone: 'America/Toronto', starts_at_local: '2027-03-14T01:00', ends_at_local: '2027-03-14T02:30' }),
    400, 'invalid_local_time',
  );
});

test('the same wall-clock time is valid in a zone that has no gap then', async () => {
  const res = await create({ timezone: 'America/Toronto', starts_at_local: '2027-03-28T01:30', ends_at_local: '2027-03-28T04:00' });
  assert.equal(res.status, 201);
  assert.equal(res.body.event.starts_at, '2027-03-28T05:30:00Z');
});

test('spring forward: a PATCH to a missing local time returns 400 invalid_local_time', async () => {
  const created = await create({ timezone: 'Europe/London', starts_at_local: '2027-03-27T20:00', ends_at_local: '2027-03-28T04:00' });
  assert.equal(created.status, 201);
  const path = eventPath(org.id, created.body.event.id);
  expectError(
    await api('PATCH', path, { token: owner.token, body: { ends_at_local: '2027-03-28T01:15' } }),
    400, 'invalid_local_time',
  );
  const after = await api('GET', path, { token: owner.token });
  assert.equal(after.body.event.ends_at_local, '2027-03-28T04:00');
});

test('D22: a PATCH of the zone alone keeps the local times and moves the UTC times', async () => {
  const created = await create({ timezone: 'America/Toronto', starts_at_local: '2027-06-10T18:00', ends_at_local: '2027-06-10T21:00' });
  assert.equal(created.status, 201);
  const res = await api('PATCH', eventPath(org.id, created.body.event.id), {
    token: owner.token, body: { timezone: 'Asia/Kolkata' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.timezone, 'Asia/Kolkata');
  assert.equal(res.body.event.starts_at_local, '2027-06-10T18:00');
  assert.equal(res.body.event.ends_at_local, '2027-06-10T21:00');
  assert.equal(res.body.event.starts_at, '2027-06-10T12:30:00Z');
  assert.equal(res.body.event.ends_at, '2027-06-10T15:30:00Z');
});

test('D22: a PATCH of the zone that puts the kept local time in a gap returns 400 invalid_local_time', async () => {
  const created = await create({ timezone: 'America/Toronto', starts_at_local: '2027-03-28T01:30', ends_at_local: '2027-03-28T05:00' });
  assert.equal(created.status, 201);
  expectError(
    await api('PATCH', eventPath(org.id, created.body.event.id), { token: owner.token, body: { timezone: 'Europe/London' } }),
    400, 'invalid_local_time',
  );
});
