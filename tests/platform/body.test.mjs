// Body problems (D6) and unknown fields (D2). Never a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg } from '../helpers/fixtures.mjs';
import { newPassword } from '../identity/_shared.mjs';

function validRegister() {
  return { email: `${uniq('body')}@example.org`, password: newPassword(), name: 'Henrietta Vasquez' };
}

test('D6: malformed JSON on register returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', { body: '{"email": "a@example.org", "password": ' });
  expectError(res, 400, 'validation_error');
});

test('D6: malformed JSON on an authenticated route returns 400 validation_error', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/orgs', { token: u.token, body: '{name: Quayside}' });
  expectError(res, 400, 'validation_error');
});

test('D6: a JSON array body returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', { body: '[]' });
  expectError(res, 400, 'validation_error');
});

test('D6: a JSON string, number, null and true body each return 400 validation_error', async () => {
  for (const raw of ['"hello"', '42', 'null', 'true']) {
    const res = await api('POST', '/api/auth/login', { body: raw });
    expectError(res, 400, 'validation_error');
  }
});

test('D6: an empty body with a JSON content type returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', { body: '' });
  expectError(res, 400, 'validation_error');
});

test('D6: a missing Content-Type on a JSON route returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', {
    body: JSON.stringify(validRegister()),
    headers: { 'content-type': null },
  });
  expectError(res, 400, 'validation_error');
});

test('D6: a text/plain Content-Type on a JSON route returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', {
    body: JSON.stringify(validRegister()),
    headers: { 'content-type': 'text/plain' },
  });
  expectError(res, 400, 'validation_error');
});

test('D6: a form-encoded body on a JSON route returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/login', {
    body: `email=a%40example.org&password=${newPassword()}`,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  expectError(res, 400, 'validation_error');
});

test('D6: a JSON body over 1 MB returns 413 payload_too_large', async () => {
  const body = { ...validRegister(), name: 'a'.repeat(1024 * 1024 + 10) };
  const res = await api('POST', '/api/auth/register', { body });
  expectError(res, 413, 'payload_too_large');
});

test('D6: a body over 1 MB on an authenticated route returns 413 payload_too_large', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/orgs', { token: u.token, body: { name: 'b'.repeat(1100000), slug: uniq('big') } });
  expectError(res, 413, 'payload_too_large');
});

test('D6: a large string under 1 MB is a 400, not a 413 or 500', async () => {
  const res = await api('POST', '/api/auth/register', { body: { ...validRegister(), name: 'c'.repeat(200000) } });
  expectError(res, 400, 'validation_error');
});

test('D6: a 204 has no body', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/auth/logout', { token: u.token });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
});

test('D2: an unknown field on register returns 400 validation_error', async () => {
  const res = await api('POST', '/api/auth/register', { body: { ...validRegister(), is_admin: true } });
  expectError(res, 400, 'validation_error');
});

test('D2: an unknown field on register does not create the user', async () => {
  const body = validRegister();
  const bad = await api('POST', '/api/auth/register', { body: { ...body, role: 'owner' } });
  expectError(bad, 400, 'validation_error');
  const good = await api('POST', '/api/auth/register', { body });
  assert.equal(good.status, 201);
});

test('D2: an unknown field on login returns 400 validation_error', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/auth/login', { body: { email: u.email, password: u.password, remember: true } });
  expectError(res, 400, 'validation_error');
});

test('D2: an unknown field on org create returns 400 validation_error', async () => {
  const u = await registerUser();
  const res = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Lakeshore Arts', slug: uniq('lake'), id: 'chosen-id' } });
  expectError(res, 400, 'validation_error');
});

test('D2: an unknown field on member add returns 400 validation_error', async () => {
  const owner = await registerUser();
  const other = await registerUser();
  const org = await createOrg(owner.token);
  const res = await api('POST', `/api/orgs/${org.id}/members`, {
    token: owner.token,
    body: { email: other.email, role: 'staff', user_id: other.user.id },
  });
  expectError(res, 400, 'validation_error');
});

test('D2: an unknown field on member role change returns 400 validation_error', async () => {
  const owner = await registerUser();
  const other = await registerUser();
  const org = await createOrg(owner.token);
  const add = await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: other.email, role: 'staff' } });
  assert.equal(add.status, 201);
  const res = await api('PATCH', `/api/orgs/${org.id}/members/${other.user.id}`, {
    token: owner.token,
    body: { role: 'owner', org_id: org.id },
  });
  expectError(res, 400, 'validation_error');
});

test('D2: unknown query parameters are ignored', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/orgs?colour=teal&sort=desc', { token: u.token });
  assert.equal(res.status, 200);
});

test('malformed input: wrong types return 400 validation_error', async () => {
  const cases = [
    { email: 12345, password: newPassword(), name: 'Ines Kowalczyk' },
    { email: `${uniq('t')}@example.org`, password: [newPassword()], name: 'Ines Kowalczyk' },
    { email: `${uniq('t')}@example.org`, password: newPassword(), name: null },
    { email: `${uniq('t')}@example.org`, password: 12345678901, name: 'Ines Kowalczyk' },
    { email: { value: 'a@example.org' }, password: newPassword(), name: 'Ines Kowalczyk' },
  ];
  for (const body of cases) {
    const res = await api('POST', '/api/auth/register', { body });
    expectError(res, 400, 'validation_error');
  }
});

test('malformed input: wrong types on org create return 400 validation_error', async () => {
  const u = await registerUser();
  for (const body of [{ name: 7, slug: uniq('w') }, { name: 'Pier Six Hall', slug: 12345 }, { name: 'Pier Six Hall' }, {}]) {
    const res = await api('POST', '/api/orgs', { token: u.token, body });
    expectError(res, 400, 'validation_error');
  }
});
