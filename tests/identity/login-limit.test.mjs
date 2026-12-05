// The per-email login limit, exactly as D12 reads. Each test uses a fresh email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { newPassword } from './_shared.mjs';

async function login(email, password) {
  return api('POST', '/api/auth/login', { body: { email, password } });
}

async function failTimes(email, n) {
  for (let i = 1; i <= n; i += 1) {
    const res = await login(email, newPassword());
    expectError(res, 401, 'unauthenticated');
  }
}

test('D12: the first 11 wrong attempts return 401 and the 12th returns 429 rate_limited', async () => {
  const u = await registerUser();
  await failTimes(u.email, 11);
  const res = await login(u.email, newPassword());
  expectError(res, 429, 'rate_limited');
  assert.ok(res.headers.get('retry-after'), 'Retry-After header is set');
});

test('D12: after more than 10 failures the right password also returns 429', async () => {
  const u = await registerUser();
  await failTimes(u.email, 11);
  const res = await login(u.email, u.password);
  expectError(res, 429, 'rate_limited');
  assert.ok(res.headers.get('retry-after'), 'Retry-After header is set');
});

test('D12: 10 failures do not block; the right password still works', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  const res = await login(u.email, u.password);
  assert.equal(res.status, 200);
});

test('D12: a success does not clear the count', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  assert.equal((await login(u.email, u.password)).status, 200);
  // The 11th failure is still a 401; after it more than 10 are in the window.
  await failTimes(u.email, 1);
  expectError(await login(u.email, u.password), 429, 'rate_limited');
});

test('D12: a 429 is not counted and stays a 429', async () => {
  const u = await registerUser();
  await failTimes(u.email, 11);
  for (let i = 0; i < 3; i += 1) {
    expectError(await login(u.email, newPassword()), 429, 'rate_limited');
  }
});

test('D12: the count is per lower-cased email, whatever case was sent', async () => {
  const u = await registerUser();
  for (let i = 0; i < 11; i += 1) {
    const variant = i % 2 ? u.email.toUpperCase() : u.email;
    expectError(await login(variant, newPassword()), 401, 'unauthenticated');
  }
  expectError(await login(u.email.toUpperCase(), u.password), 429, 'rate_limited');
});

test('D12: an email that has no account is limited the same way', async () => {
  const ghost = `${uniq('ghost')}@example.org`;
  await failTimes(ghost, 11);
  expectError(await login(ghost, newPassword()), 429, 'rate_limited');
});

test('D12: the limit for one email does not affect another email', async () => {
  const blocked = await registerUser();
  const other = await registerUser();
  await failTimes(blocked.email, 11);
  expectError(await login(blocked.email, blocked.password), 429, 'rate_limited');
  assert.equal((await login(other.email, other.password)).status, 200);
});

test('D12: an existing token keeps working while its email is limited', async () => {
  const u = await registerUser();
  await failTimes(u.email, 11);
  expectError(await login(u.email, u.password), 429, 'rate_limited');
  assert.equal((await api('GET', '/api/me', { token: u.token })).status, 200);
});

test('D12: concurrent wrong attempts give only 401 or 429 and end limited', async () => {
  const u = await registerUser();
  const results = await Promise.all(Array.from({ length: 20 }, () => login(u.email, newPassword())));
  for (const r of results) assert.ok(r.status === 401 || r.status === 429, `unexpected ${r.status}`);
  expectError(await login(u.email, u.password), 429, 'rate_limited');
});
