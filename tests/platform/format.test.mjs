// Timestamps (D3), ids (D7) and secrets that must never appear in responses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { TIMESTAMP, UUID_V4 } from '../identity/_shared.mjs';

function nearNow(ts) {
  const diff = Math.abs(Date.parse(ts) - Date.now());
  assert.ok(diff < 10 * 60 * 1000, `timestamp ${ts} is not within 10 minutes of now`);
}

test('D3: a user created_at is UTC with Z and no milliseconds', async () => {
  const u = await registerUser();
  assert.match(u.user.created_at, TIMESTAMP);
  nearNow(u.user.created_at);
});

test('D3: an org created_at is UTC with Z and no milliseconds', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token);
  assert.match(org.created_at, TIMESTAMP);
  nearNow(org.created_at);
});

test('D3: timestamps on /api/me, the org list and the member list have no milliseconds', async () => {
  const u = await registerUser();
  const org = await createOrg(u.token);
  const me = await api('GET', '/api/me', { token: u.token });
  assert.match(me.body.user.created_at, TIMESTAMP);
  const orgs = await api('GET', '/api/orgs', { token: u.token });
  for (const item of orgs.body.items) assert.match(item.created_at, TIMESTAMP);
  const members = await api('GET', `/api/orgs/${org.id}/members`, { token: u.token });
  for (const item of members.body.items) assert.match(item.user.created_at, TIMESTAMP);
});

test('D7: user ids are random UUIDs and not a sequence', async () => {
  const a = await registerUser();
  const b = await registerUser();
  assert.match(a.user.id, UUID_V4);
  assert.match(b.user.id, UUID_V4);
  assert.notEqual(a.user.id, b.user.id);
  assert.ok(!/^\d+$/.test(a.user.id), 'id is not a plain number');
});

test('D7: org ids are random UUIDs and not a sequence', async () => {
  const u = await registerUser();
  const a = await createOrg(u.token);
  const b = await createOrg(u.token);
  assert.match(a.id, UUID_V4);
  assert.match(b.id, UUID_V4);
  assert.notEqual(a.id, b.id);
  // Two ids made back to back share no long common prefix.
  let same = 0;
  while (same < a.id.length && a.id[same] === b.id[same]) same += 1;
  assert.ok(same < 8, `ids ${a.id} and ${b.id} share a ${same}-character prefix`);
});

test('tokens: two logins give two different opaque tokens', async () => {
  const u = await registerUser();
  const one = await api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
  const two = await api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal(typeof one.body.token, 'string');
  assert.ok(one.body.token !== two.body.token, 'two logins gave the same token');
  assert.ok(one.body.token !== u.token, 'login gave the register token');
});

test('secrets: no response carries the password or a hash', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const org = await createOrg(owner.token, { name: 'Ferncliff Playhouse', slug: uniq('fern') });
  const responses = [];
  responses.push(await api('POST', '/api/auth/login', { body: { email: owner.email, password: owner.password } }));
  responses.push(await api('GET', '/api/me', { token: owner.token }));
  responses.push(await api('GET', '/api/orgs', { token: owner.token }));
  responses.push(await api('GET', `/api/orgs/${org.id}`, { token: owner.token }));
  responses.push(await addMember(owner.token, org.id, staff.email, 'staff'));
  responses.push(await api('GET', `/api/orgs/${org.id}/members`, { token: owner.token }));
  responses.push(await api('PATCH', `/api/orgs/${org.id}/members/${staff.user.id}`, { token: owner.token, body: { role: 'owner' } }));
  for (const res of responses) {
    assert.ok(res.status < 300, `setup call failed: ${brief(res)}`);
    for (const secret of [owner.password, staff.password]) {
      assert.ok(!res.text.includes(secret), 'a response contains a password');
    }
    assert.ok(!/password|hash/i.test(res.text), `a response mentions password or hash: ${brief(res)}`);
    assert.ok(!/\$2[aby]\$|\$argon2|\$scrypt/.test(res.text), 'a response contains a password hash');
  }
});

test('secrets: the member list does not carry any user token', async () => {
  const owner = await registerUser();
  const staff = await registerUser();
  const org = await createOrg(owner.token);
  await addMember(owner.token, org.id, staff.email, 'staff');
  const res = await api('GET', `/api/orgs/${org.id}/members`, { token: owner.token });
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes(owner.token), 'the member list holds a token');
  assert.ok(!res.text.includes(staff.token), 'the member list holds a token');
  assert.ok(!/token/i.test(res.text), 'the member list mentions a token');
});

test('secrets: the register response user has no token or password field', async () => {
  const u = await registerUser();
  assert.ok(!('password' in u.user));
  assert.ok(!('password_hash' in u.user));
  assert.ok(!('token' in u.user));
});
