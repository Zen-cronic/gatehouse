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

function assertLimited(res) {
  expectError(res, 429, 'rate_limited');
  assert.ok(Boolean(res.headers.get('retry-after')), 'Retry-After header is set');
}

test('D12: 10 wrong attempts are each 401, then the right password logs in (200)', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  assert.equal((await login(u.email, u.password)).status, 200);
});

test('D12: after 10 wrong attempts, the 11th wrong attempt is itself 429 with Retry-After', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  assertLimited(await login(u.email, newPassword()));
});

test('D12: after 11 wrong attempts the right password is 429 with Retry-After', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  expectError(await login(u.email, newPassword()), 429, 'rate_limited');
  assertLimited(await login(u.email, u.password));
});

test('D12: the count is per lower-cased email, whatever case was sent', async () => {
  const u = await registerUser();
  for (let i = 0; i < 10; i += 1) {
    const variant = i % 2 ? u.email.toUpperCase() : u.email;
    expectError(await login(variant, newPassword()), 401, 'unauthenticated');
  }
  assertLimited(await login(u.email.toUpperCase(), newPassword()));
  assertLimited(await login(u.email, u.password));
});

test('D12: an email that has no account is limited the same way', async () => {
  const ghost = `${uniq('ghost')}@example.org`;
  await failTimes(ghost, 10);
  assertLimited(await login(ghost, newPassword()));
});

test('D12: the limit for one email does not affect another email', async () => {
  const blocked = await registerUser();
  const other = await registerUser();
  await failTimes(blocked.email, 10);
  expectError(await login(blocked.email, newPassword()), 429, 'rate_limited');
  assert.equal((await login(other.email, other.password)).status, 200);
  expectError(await login(other.email, newPassword()), 401, 'unauthenticated');
});

test('D12: a success does not clear the count', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  assert.equal((await login(u.email, u.password)).status, 200);
  assertLimited(await login(u.email, newPassword()));
  expectError(await login(u.email, u.password), 429, 'rate_limited');
});

test('D12: while limited, further attempts stay 429', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  for (let i = 0; i < 4; i += 1) {
    expectError(await login(u.email, newPassword()), 429, 'rate_limited');
  }
  expectError(await login(u.email, u.password), 429, 'rate_limited');
});

test('D12: an existing token keeps working while its email is limited', async () => {
  const u = await registerUser();
  await failTimes(u.email, 10);
  expectError(await login(u.email, newPassword()), 429, 'rate_limited');
  assert.equal((await api('GET', '/api/me', { token: u.token })).status, 200);
});

test('D12: concurrent wrong attempts give only 401 or 429 and end limited', async () => {
  const u = await registerUser();
  const results = await Promise.all(Array.from({ length: 20 }, () => login(u.email, newPassword())));
  for (const r of results) assert.ok(r.status === 401 || r.status === 429, `unexpected status ${r.status}`);
  expectError(await login(u.email, u.password), 429, 'rate_limited');
});
