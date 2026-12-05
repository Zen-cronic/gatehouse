// Regression: only IANA zone and link names are time zones (D19, V1).
// Abbreviations the runtime knows but the IANA database does not are refused,
// and so is a known name in the wrong case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { createOrg, registerUser } from '../helpers/fixtures.mjs';

async function setup() {
  const owner = await registerUser({ name: 'Wilhelmina Achebe' });
  const org = await createOrg(owner.token, { name: 'Clocktower Recital Society' });
  return (timezone) => api('POST', `/api/orgs/${org.id}/events`, {
    token: owner.token,
    body: { title: 'Summer Recital', timezone, starts_at_local: '2027-07-10T19:00', ends_at_local: '2027-07-10T21:00' },
  });
}

for (const zone of ['PST', 'CEST', 'IST', 'Asia/KOLKATA', 'US/EASTERN', 'SystemV/EST5', 'Factory']) {
  test(`V1: "${zone}" is not an IANA name: 400 validation_error`, async () => {
    const create = await setup();
    expectError(await create(zone), 400, 'validation_error');
  });
}

for (const zone of ['America/Los_Angeles', 'Asia/Kolkata', 'Asia/Calcutta', 'US/Eastern', 'UTC', 'EST', 'PST8PDT', 'Etc/GMT+5']) {
  test(`V1: "${zone}" is an IANA zone or link name: 201`, async () => {
    const create = await setup();
    const res = await create(zone);
    assert.equal(res.status, 201, brief(res));
    assert.equal(res.body.event.timezone, zone);
  });
}
