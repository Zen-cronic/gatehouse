// Login, logout and the current user.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { assertUser, newPassword } from './_shared.mjs';

async function login(email, password) {
  return api('POST', '/api/auth/login', { body: { email, password } });
}

test('login: right password returns 200 {user, token}', async () => {
  const u = await registerUser();
  const res = await login(u.email, u.password);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
  assertUser(res.body.user, { email: u.email, name: u.name });
  assert.equal(res.body.user.id, u.user.id);
  assert.equal(typeof res.body.token, 'string');
});

test('login: the returned token works on /api/me', async () => {
  const u = await registerUser();
  const res = await login(u.email, u.password);
  const me = await api('GET', '/api/me', { token: res.body.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, u.user.id);
});

test('D4: login with the email in another letter case works', async () => {
  const u = await registerUser();
  const res = await login(u.email.toUpperCase(), u.password);
  assert.equal(res.status, 200);
  assert.equal(res.body.user.id, u.user.id);
});

test('login: wrong password returns 401 unauthenticated', async () => {
  const u = await registerUser();
  expectError(await login(u.email, newPassword()), 401, 'unauthenticated');
});

test('login: an unknown email returns 401 unauthenticated', async () => {
  expectError(await login(`${uniq('ghost')}@example.org`, newPassword()), 401, 'unauthenticated');
});

test('login: the message is the same whether the email exists or not', async () => {
  const u = await registerUser();
  const known = await login(u.email, newPassword());
  const unknown = await login(`${uniq('ghost')}@example.org`, newPassword());
  expectError(known, 401, 'unauthenticated');
  expectError(unknown, 401, 'unauthenticated');
  assert.equal(known.body.error.message, unknown.body.error.message);
});

test('login: missing email or password returns 400 validation_error', async () => {
  const u = await registerUser();
  expectError(await api('POST', '/api/auth/login', { body: { email: u.email } }), 400, 'validation_error');
  expectError(await api('POST', '/api/auth/login', { body: { password: u.password } }), 400, 'validation_error');
  expectError(await api('POST', '/api/auth/login', { body: {} }), 400, 'validation_error');
});

test('login: wrong types return 400 validation_error', async () => {
  const u = await registerUser();
  expectError(await api('POST', '/api/auth/login', { body: { email: u.email, password: 12345678901 } }), 400, 'validation_error');
  expectError(await api('POST', '/api/auth/login', { body: { email: [u.email], password: u.password } }), 400, 'validation_error');
});

test('me: returns 200 {user} for the token holder', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/me', { token: u.token });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body), ['user']);
  assertUser(res.body.user, { email: u.email, name: u.name });
  assert.equal(res.body.user.id, u.user.id);
});

test('me: no token returns 401 unauthenticated', async () => {
  expectError(await api('GET', '/api/me'), 401, 'unauthenticated');
});

test('me: a made-up token returns 401 unauthenticated', async () => {
  expectError(await api('GET', '/api/me', { token: 'not-a-real-token' }), 401, 'unauthenticated');
});

test('me: a token with one character changed returns 401 unauthenticated', async () => {
  const u = await registerUser();
  const t = u.token;
  const mid = Math.floor(t.length / 2);
  const swapped = t[mid] === '0' ? 'z' : '0';
  expectError(await api('GET', '/api/me', { token: t.slice(0, mid) + swapped + t.slice(mid + 1) }), 401, 'unauthenticated');
});

test('me: a malformed Authorization header returns 401 unauthenticated', async () => {
  const u = await registerUser();
  for (const value of [u.token, `Basic ${u.token}`, 'Bearer', 'Bearer ', `Token ${u.token}`]) {
    const res = await api('GET', '/api/me', { headers: { authorization: value } });
    expectError(res, 401, 'unauthenticated');
  }
});

test('logout: returns 204 with no body', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/auth/logout', { token: u.token });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
});

test('logout: the token is rejected with 401 afterwards', async () => {
  const u = await registerUser();
  assert.equal((await api('POST', '/api/auth/logout', { token: u.token })).status, 204);
  expectError(await api('GET', '/api/me', { token: u.token }), 401, 'unauthenticated');
  expectError(await api('GET', '/api/orgs', { token: u.token }), 401, 'unauthenticated');
  expectError(await api('POST', '/api/orgs', { token: u.token, body: { name: 'Westbrook Hall', slug: uniq('wb') } }), 401, 'unauthenticated');
});

test('logout: a second logout with the same token returns 401', async () => {
  const u = await registerUser();
  assert.equal((await api('POST', '/api/auth/logout', { token: u.token })).status, 204);
  expectError(await api('POST', '/api/auth/logout', { token: u.token }), 401, 'unauthenticated');
});

test('logout: only that token stops working, another session stays valid', async () => {
  const u = await registerUser();
  const second = await login(u.email, u.password);
  assert.equal(second.status, 200);
  assert.equal((await api('POST', '/api/auth/logout', { token: u.token })).status, 204);
  expectError(await api('GET', '/api/me', { token: u.token }), 401, 'unauthenticated');
  const me = await api('GET', '/api/me', { token: second.body.token });
  assert.equal(me.status, 200);
});

test('logout: no token returns 401 unauthenticated', async () => {
  expectError(await api('POST', '/api/auth/logout'), 401, 'unauthenticated');
});

test('logout: a made-up token returns 401 unauthenticated', async () => {
  expectError(await api('POST', '/api/auth/logout', { token: 'made-up-token-value' }), 401, 'unauthenticated');
});

test('login: logging in again after logout gives a working token', async () => {
  const u = await registerUser();
  assert.equal((await api('POST', '/api/auth/logout', { token: u.token })).status, 204);
  const again = await login(u.email, u.password);
  assert.equal(again.status, 200);
  assert.equal((await api('GET', '/api/me', { token: again.body.token })).status, 200);
});
