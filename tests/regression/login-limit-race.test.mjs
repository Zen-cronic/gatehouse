// D12: 20 wrong logins for one fresh email at the same instant. The first 10
// failures are 401; the one that makes it more than 10 and every later one
// are 429 with Retry-After, and the count is neither exceeded nor skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';

for (const known of [true, false]) {
  test(`D12: 20 wrong logins at once (${known ? 'an existing account' : 'an unknown email'}): exactly 10 are 401, the rest 429`, async () => {
    const email = known ? (await registerUser({ name: 'Leopoldine Varga' })).email : `${uniq('nobody')}@example.net`;
    const results = await Promise.all(
      Array.from({ length: 20 }, () => api('POST', '/api/auth/login', { body: { email, password: 'not-the-password-at-all' } })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 401).length, 10, `statuses: ${statuses.join(',')}`);
    assert.equal(statuses.filter((s) => s === 429).length, 10, `statuses: ${statuses.join(',')}`);
    for (const r of results.filter((x) => x.status === 429)) {
      assert.equal(r.body?.error?.code, 'rate_limited');
      assert.match(String(r.headers.get?.('retry-after') ?? r.headers['retry-after']), /^\d+$/);
    }
  });
}
