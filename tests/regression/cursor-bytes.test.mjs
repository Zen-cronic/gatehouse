// Regression: only the exact cursor bytes the server issued are accepted (D7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createOrg, registerUser } from '../helpers/fixtures.mjs';

async function issuedCursor() {
  const u = await registerUser();
  await createOrg(u.token);
  await createOrg(u.token);
  const res = await api('GET', '/api/orgs?limit=1', { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.next_cursor, 'string');
  return { u, cursor: res.body.next_cursor };
}

test('D7: the issued cursor is accepted', async () => {
  const { u, cursor } = await issuedCursor();
  const res = await api('GET', `/api/orgs?limit=1&cursor=${encodeURIComponent(cursor)}`, { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 1);
});

test('D7: a cursor whose bytes differ only in a high bit is a 400', async () => {
  const { u, cursor } = await issuedCursor();
  const bytes = Buffer.from(cursor, 'base64url');
  // Every byte in turn: a lossy text decoder would read some of these as the same character.
  for (let i = 0; i < bytes.length; i += 1) {
    const forged = Buffer.from(bytes);
    forged[i] ^= 0x80;
    const res = await api('GET', `/api/orgs?limit=1&cursor=${forged.toString('base64url')}`, { token: u.token });
    expectError(res, 400, 'validation_error');
  }
});

test('D7: other spellings of the same cursor are a 400', async () => {
  const { u, cursor } = await issuedCursor();
  const padded = encodeURIComponent(`${cursor}=`);
  expectError(await api('GET', `/api/orgs?limit=1&cursor=${padded}`, { token: u.token }), 400, 'validation_error');
  const standard = encodeURIComponent(Buffer.from(cursor, 'base64url').toString('base64'));
  if (standard !== encodeURIComponent(cursor)) {
    expectError(await api('GET', `/api/orgs?limit=1&cursor=${standard}`, { token: u.token }), 400, 'validation_error');
  }
});
