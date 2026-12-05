// Regression: a bigint from the database is never rounded on its way to a
// response. Unit-style: it pins the parser the database driver is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInt8 } from '../../src/db/int8.ts';

test('int8: values a JavaScript number holds exactly are returned as numbers', () => {
  assert.equal(parseInt8('0'), 0);
  assert.equal(parseInt8('-42'), -42);
  assert.equal(parseInt8('100000000000'), 100000000000);
  assert.equal(parseInt8('9007199254740991'), 9007199254740991);
  assert.equal(parseInt8('-9007199254740991'), -9007199254740991);
});

test('int8: a value above 2^53 - 1 throws instead of losing digits', () => {
  for (const text of ['9007199254740992', '9007199254740993', '9223372036854775807', '-9007199254740993']) {
    assert.throws(() => parseInt8(text), RangeError, text);
  }
});
