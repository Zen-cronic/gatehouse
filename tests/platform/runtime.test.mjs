// Runtime contract: health, JSON content type, error body, unknown routes (D5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { newPassword, MISSING_ID } from '../identity/_shared.mjs';

function assertJson(res) {
  const type = res.headers.get('content-type') || '';
  assert.match(type, /^application\/json/i, `content-type was "${type}"`);
}

function assertErrorBody(res) {
  assert.ok(res.body && typeof res.body === 'object');
  assert.deepEqual(Object.keys(res.body), ['error']);
  assert.equal(typeof res.body.error.code, 'string');
  assert.equal(typeof res.body.error.message, 'string');
  assert.ok(res.body.error.message.length > 0, 'message is not empty');
}

test('health: GET /api/health returns 200 {"status":"ok"}', async () => {
  const res = await api('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { status: 'ok' });
  assertJson(res);
});

test('JSON: a success response is application/json', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/me', { token: u.token });
  assert.equal(res.status, 200);
  assertJson(res);
});

test('JSON: a 201 response is application/json', async () => {
  const res = await api('POST', '/api/auth/register', {
    body: { email: `${uniq('runtime')}@example.org`, password: newPassword(), name: 'Imogen Achterberg' },
  });
  assert.equal(res.status, 201);
  assertJson(res);
});

test('errors: a 401 has the error body with code unauthenticated', async () => {
  const res = await api('GET', '/api/me');
  expectError(res, 401, 'unauthenticated');
  assertErrorBody(res);
  assertJson(res);
});

test('errors: a 400 has the error body with code validation_error', async () => {
  const res = await api('POST', '/api/auth/register', { body: { email: 'not-an-email', password: 'short', name: '' } });
  expectError(res, 400, 'validation_error');
  assertErrorBody(res);
  assertJson(res);
});

test('errors: a 404 has the error body with code not_found', async () => {
  const u = await registerUser();
  const res = await api('GET', `/api/orgs/${MISSING_ID}`, { token: u.token });
  expectError(res, 404, 'not_found');
  assertErrorBody(res);
  assertJson(res);
});

test('D5: an unknown route under /api returns 404 not_found', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/does-not-exist', { token: u.token });
  expectError(res, 404, 'not_found');
  assertErrorBody(res);
});

test('D5: an unknown nested route returns 404 not_found', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/me/not-a-thing/at-all', { token: u.token });
  expectError(res, 404, 'not_found');
});

test('D5: a wrong method on /api/me returns 404 not_found', async () => {
  const u = await registerUser();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await api(method, '/api/me', { token: u.token, body: {} });
    expectError(res, 404, 'not_found');
  }
});

test('D5: a wrong method on /api/health returns 404 not_found', async () => {
  const res = await api('DELETE', '/api/health');
  expectError(res, 404, 'not_found');
});

test('D5: GET on /api/auth/login returns 404 not_found', async () => {
  const res = await api('GET', '/api/auth/login');
  expectError(res, 404, 'not_found');
});

test('D5: DELETE /api/orgs returns 404 not_found', async () => {
  const u = await registerUser();
  const res = await api('DELETE', '/api/orgs', { token: u.token });
  expectError(res, 404, 'not_found');
});

test('D5: PUT on an org returns 404 not_found', async () => {
  const u = await registerUser();
  const org = await api('POST', '/api/orgs', { token: u.token, body: { name: 'Quayside Theatre', slug: uniq('quay') } });
  assert.equal(org.status, 201);
  const res = await api('PUT', `/api/orgs/${org.body.org.id}`, { token: u.token, body: { name: 'Renamed' } });
  expectError(res, 404, 'not_found');
});

test('runtime: a request with no body to a GET route is fine', async () => {
  const u = await registerUser();
  const res = await api('GET', '/api/orgs', { token: u.token });
  assert.equal(res.status, 200);
  assertJson(res);
});
