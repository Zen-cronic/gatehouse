// Regression: HEAD on a list answers like its GET, cursor included (F4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { createOrg, registerUser } from '../helpers/fixtures.mjs';

test('F4: HEAD accepts the cursor its GET issued', async () => {
  const u = await registerUser();
  await createOrg(u.token);
  await createOrg(u.token);
  const first = await api('GET', '/api/orgs?limit=1', { token: u.token });
  assert.equal(first.status, 200);
  const next = `/api/orgs?limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`;
  assert.equal((await api('GET', next, { token: u.token })).status, 200);
  const head = await api('HEAD', next, { token: u.token });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('F4: HEAD still rejects a cursor from another list', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token);
  await createOrg(u.token);
  const first = await api('GET', '/api/orgs?limit=1', { token: u.token });
  const other = `/api/orgs/${org.id}/members?cursor=${encodeURIComponent(first.body.next_cursor)}`;
  assert.equal((await api('GET', other, { token: u.token })).status, 400);
  assert.equal((await api('HEAD', other, { token: u.token })).status, 400);
});
