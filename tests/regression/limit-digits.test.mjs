// Regression: the D8 limit rules hold for every all-digit string, however long.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createOrg, registerUser } from '../helpers/fixtures.mjs';

test('D8: a limit of 1 followed by 30 or 200 zeros is treated as 100', async () => {
  const u = await registerUser();
  await createOrg(u.token);
  for (const zeros of [30, 31, 200]) {
    const res = await api('GET', `/api/orgs?limit=1${'0'.repeat(zeros)}`, { token: u.token });
    assert.equal(res.status, 200, `1 and ${zeros} zeros: ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(res.body.items.length, 1);
  }
});

test('D8: leading zeros are ignored, however many', async () => {
  const u = await registerUser();
  await createOrg(u.token);
  await createOrg(u.token);
  for (const zeros of [1, 30, 200]) {
    const res = await api('GET', `/api/orgs?limit=${'0'.repeat(zeros)}1`, { token: u.token });
    assert.equal(res.status, 200, `${zeros} zeros then 1: ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(res.body.items.length, 1);
    assert.equal(typeof res.body.next_cursor, 'string');
  }
});

test('D8: only zeros is still a 400, however many', async () => {
  const u = await registerUser();
  for (const zeros of [1, 2, 31, 200]) {
    expectError(await api('GET', `/api/orgs?limit=${'0'.repeat(zeros)}`, { token: u.token }), 400, 'validation_error');
  }
});
