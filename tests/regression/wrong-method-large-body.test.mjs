// Regression: an unknown route or a wrong method is a 404 whatever the body (D5).
import { test } from 'node:test';
import { api, expectError } from '../helpers/api.mjs';

const big = JSON.stringify({ filler: 'x'.repeat(1_100_000) });

test('D5: a wrong method with a body over 1 MB is 404, not 413', async () => {
  expectError(await api('POST', '/api/health', { body: big }), 404, 'not_found');
  expectError(await api('PUT', '/api/auth/login', { body: big }), 404, 'not_found');
});

test('D5: an unknown route with a body over 1 MB is 404, not 413', async () => {
  expectError(await api('POST', '/api/no-such-route', { body: big }), 404, 'not_found');
});

test('D5: a wrong method with a body that is not JSON is still 404', async () => {
  expectError(await api('POST', '/api/health', { body: '{broken', headers: { 'content-type': 'text/plain' } }), 404, 'not_found');
});
