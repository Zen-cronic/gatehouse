// Regression: a cursor belongs to the caller it was issued to, and it does
// not show the position it stands for (D7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

test('D7: a cursor from one caller\'s org list is a 400 for another caller', async () => {
  const first = await registerUser();
  const second = await registerUser();
  for (const user of [first, second]) {
    await createOrg(user.token);
    await createOrg(user.token);
  }
  const page = await api('GET', '/api/orgs?limit=1', { token: first.token });
  assert.equal(typeof page.body.next_cursor, 'string');
  const next = `/api/orgs?limit=1&cursor=${encodeURIComponent(page.body.next_cursor)}`;
  assert.equal((await api('GET', next, { token: first.token })).status, 200);
  expectError(await api('GET', next, { token: second.token }), 400, 'validation_error');
});

test('D7: a cursor from an org\'s member list is a 400 for another member of that org', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const org = await createOrg(owner.token);
  assert.equal((await addMember(owner.token, org.id, staff.email, 'staff')).status, 201);
  const page = await api('GET', `/api/orgs/${org.id}/members?limit=1`, { token: owner.token });
  assert.equal(typeof page.body.next_cursor, 'string');
  const next = `/api/orgs/${org.id}/members?limit=1&cursor=${encodeURIComponent(page.body.next_cursor)}`;
  assert.equal((await api('GET', next, { token: owner.token })).status, 200);
  expectError(await api('GET', next, { token: staff.token }), 400, 'validation_error');
});

test('D7: a cursor does not show a row number', async () => {
  // Nothing is decoded: the test looks only at the cursor text. It takes the
  // cursors of nine consecutive positions in one list. A cursor that carries
  // its position in a readable or merely encoded form (digits, base64 of a
  // counter, a counter next to a signature) keeps the same characters in the
  // columns that hold the position's high digits or bytes, whatever the
  // position. The server's cursors are 32 characters from the 64-letter
  // base64url alphabet that look uniformly random, so a column with the same
  // character in all nine cursors happens by chance with probability
  // (1/64)^8 = 3.6e-15 per column, under 1.2e-13 for 32 columns: a false
  // failure is far below one in a billion per run.
  const user = await registerUser();
  const count = 9;
  const seen = [];
  for (let i = 0; i < count + 1; i += 1) await createOrg(user.token);
  let path = '/api/orgs?limit=1';
  for (let i = 0; i < count; i += 1) {
    const page = await api('GET', path, { token: user.token });
    assert.equal(page.status, 200);
    const cursor = page.body.next_cursor;
    assert.equal(typeof cursor, 'string');
    seen.push(cursor);
    path = `/api/orgs?limit=1&cursor=${encodeURIComponent(cursor)}`;
  }
  // Cursors of one list all have the same length, whatever the position.
  assert.equal(new Set(seen.map((cursor) => cursor.length)).size, 1);
  assert.equal(new Set(seen).size, seen.length);
  const fixed = [];
  for (let column = 0; column < seen[0].length; column += 1) {
    if (new Set(seen.map((cursor) => cursor[column])).size === 1) fixed.push(column);
  }
  assert.deepEqual(fixed, [], 'columns that do not change with the position');
});
