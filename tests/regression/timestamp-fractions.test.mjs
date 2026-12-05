// Regression: input timestamps that differ only in fractions of a second keep
// their order, so an end-after-start check compares the times as sent (D3).
// Unit-style: it pins the shared parser that every v.timestamp() field uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimestamp, toIso } from '../../src/shared/time.ts';

test('D3: two times in the same second keep their order', () => {
  const start = parseTimestamp('2030-01-01T12:00:00.100Z');
  const end = parseTimestamp('2030-01-01T12:00:00.900Z');
  assert.ok(start instanceof Date && end instanceof Date);
  assert.ok(end.getTime() > start.getTime(), 'the later time must compare as later');
  assert.equal(end.getTime() - start.getTime(), 800);
});

test('D3: a fraction is kept with an offset too, and digits past milliseconds are dropped', () => {
  assert.equal(parseTimestamp('2030-01-01T07:00:00.250-05:00').toISOString(), '2030-01-01T12:00:00.250Z');
  assert.equal(parseTimestamp('2030-01-01T12:00:00.123456789Z').toISOString(), '2030-01-01T12:00:00.123Z');
  assert.equal(parseTimestamp('2030-01-01T12:00:00.5Z').toISOString(), '2030-01-01T12:00:00.500Z');
  assert.equal(parseTimestamp('2030-01-01T12:00Z').toISOString(), '2030-01-01T12:00:00.000Z');
});

test('D3: responses still show whole seconds', () => {
  assert.equal(toIso(parseTimestamp('2030-01-01T12:00:00.900Z')), '2030-01-01T12:00:00Z');
});

test('D3: impossible or zoneless values are still rejected', () => {
  for (const bad of ['2030-02-30T12:00:00.100Z', '2030-01-01T12:00:00.100', '2030-01-01T12:00:00.Z', '2030-01-01T24:00:00.000Z']) {
    assert.equal(parseTimestamp(bad), null, bad);
  }
});
