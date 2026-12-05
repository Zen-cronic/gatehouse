// Regression: the CSV reader skips blank lines as it reads and stops once it
// has more records than the import accepts, so a file of blank lines or of
// many rows never becomes a large array. A unit test of the reader itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../../src/modules/door/csv.ts';

test('blank lines are not kept as records', () => {
  const result = parseCsv(`email,name,ticket_type\n${'\n'.repeat(40)}\r\n\r\n`, { maxRecords: 10 });
  assert.equal(result.records.length, 1);
  assert.equal(result.truncated, false);
});

test('reading stops after maxRecords records', () => {
  const text = 'a,b,c\n'.repeat(5000);
  const result = parseCsv(text, { maxRecords: 1001 });
  assert.equal(result.records.length, 1001);
  assert.equal(result.truncated, true);
});
