// Regression: refused time zone spellings never stay in memory. Only valid
// names are cached, and the cache has a fixed size. Unit-style: the cache is
// not visible over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedZoneCount, isValidTimeZone, MAX_CACHED_ZONES } from '../../src/modules/events/timezone.ts';

test('rejected spellings of a real zone are not cached', () => {
  const before = cachedZoneCount();
  for (let i = 0; i < 2000; i += 1) {
    const spelling = [...'America/Toronto'].map((c, j) => ((i >> (j % 11)) & 1 ? c.toUpperCase() : c.toLowerCase())).join('');
    if (spelling !== 'America/Toronto') assert.equal(isValidTimeZone(spelling), false);
  }
  assert.ok(cachedZoneCount() - before <= 1);
});

test('the cache never grows past its bound', () => {
  for (const zone of Intl.supportedValuesOf('timeZone')) isValidTimeZone(zone);
  assert.ok(cachedZoneCount() <= MAX_CACHED_ZONES);
});
