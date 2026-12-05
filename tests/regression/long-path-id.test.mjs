// Regression: a very long path id must not turn a 401 into a 404 (D1).
import { test } from 'node:test';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';

for (const length of [100, 101, 300, 3000]) {
  test(`D1: a ${length}-character org id with no token is 401, with a token 404`, async () => {
    const id = 'a'.repeat(length);
    expectError(await api('GET', `/api/orgs/${id}`), 401, 'unauthenticated');
    expectError(await api('GET', `/api/orgs/${id}/members`), 401, 'unauthenticated');
    const u = await registerUser();
    expectError(await api('GET', `/api/orgs/${id}`, { token: u.token }), 404, 'not_found');
    expectError(await api('GET', `/api/orgs/${id}/members`, { token: u.token }), 404, 'not_found');
  });
}
