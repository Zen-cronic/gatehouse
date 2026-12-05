// Regression: the load seed writes orders straight into the database, so it
// must give every amount the schema requires. Since fees and tax (migration
// 0700) an order row needs `subtotal_cents`; without it the bulk insert is
// refused and the seeded org never exists (review of the fees and tax landing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const seed = readFileSync(new URL('../../load/seed.mjs', import.meta.url), 'utf8');

test('load seed: the bulk order insert names subtotal_cents next to total_cents', () => {
  const insert = /INSERT INTO orders \(([^)]*)\)/.exec(seed);
  assert.ok(insert, 'the seed inserts orders');
  const columns = insert[1].split(',').map((c) => c.trim());
  assert.ok(columns.includes('total_cents'));
  assert.ok(columns.includes('subtotal_cents'), `columns: ${columns.join(', ')}`);
});
