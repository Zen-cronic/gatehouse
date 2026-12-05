// Regression: a header value built from data can never make a response
// throw or carry a second header line. Unit-style: no route puts request
// data in a response header today, so this pins the one function every
// response header passes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateHeaderValue } from 'node:http';
import { safeHeaderValue, safeHeaders } from '../../src/http/headers.ts';

const awkward = [
  'attachment; filename="guest list.csv"',
  'line one\r\nSet-Cookie: stolen=1',
  'tab\there and a bell \u0007',
  'Fête de la Musique',
  'check ✓ and 日本語',
  'emoji 🎟 and a lone half \ud83c',
  '',
];

test('headers: any text becomes a value Node accepts, on one line', () => {
  for (const value of awkward) {
    const safe = safeHeaderValue(value);
    assert.doesNotThrow(() => validateHeaderValue('X-Test', safe), `rejected: ${JSON.stringify(value)}`);
    assert.ok(!/[\r\n]/.test(safe), 'a line break survived');
    assert.match(safe, /^[\x20-\x7e]*$/);
  }
});

test('headers: plain values are left as they are', () => {
  assert.equal(safeHeaderValue('attachment; filename="attendees.csv"'), 'attachment; filename="attendees.csv"');
  assert.equal(safeHeaderValue(60), '60');
  assert.deepEqual(safeHeaders({ 'Retry-After': 60, 'X-Note': 'a\nb' }), { 'Retry-After': '60', 'X-Note': 'a%0Ab' });
});
