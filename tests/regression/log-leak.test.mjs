// Regression: text from a database error must never reach a logged field.
// Unit-style, because log output is not visible over HTTP. It imports the
// function the error handler and the loops use to describe an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../../src/shared/safe-error.ts';

const MARKER = 'PRIVATE-MARKER-7731';

// Shaped like the errors the pg driver raises: severity and a five-character code.
function databaseError(message) {
  const err = new Error(message);
  err.name = 'error';
  err.severity = 'ERROR';
  err.code = '23505';
  err.detail = `Key (email)=(${MARKER}@example.org) already exists.`;
  err.where = `SQL statement with ${MARKER}`;
  err.constraint = 'users_email_key';
  err.table = 'users';
  return err;
}

test('log leak: a multi-line database message with a line that looks like a stack frame is not logged', () => {
  const err = databaseError(`duplicate key value\n    at ${MARKER} (looks-like-a-frame.js:1:1)\nmore text`);
  const logged = JSON.stringify(describeError(err));
  assert.ok(!logged.includes(MARKER), `the marker reached the log: ${logged}`);
});

test('log leak: the same holds when the driver recaptures the stack', () => {
  const err = databaseError(`invalid input value\n    at ${MARKER}:4:2\nat ${MARKER}`);
  Error.captureStackTrace(err);
  const logged = JSON.stringify(describeError(err));
  assert.ok(!logged.includes(MARKER), `the marker reached the log: ${logged}`);
});

test('log leak: a message changed after the error was created is not logged either', () => {
  const err = databaseError(`first\n    at ${MARKER} (x.js:1:1)`);
  void err.stack;
  err.message = 'changed later';
  const logged = JSON.stringify(describeError(err));
  assert.ok(!logged.includes(MARKER), `the marker reached the log: ${logged}`);
});

test('log leak: the safe fields of a database error are still logged', () => {
  const described = describeError(databaseError('duplicate key value'));
  assert.equal(described.type, 'DatabaseError');
  assert.equal(described.pg_code, '23505');
  assert.equal(described.constraint, 'users_email_key');
  assert.ok(Array.isArray(described.stack) && described.stack.length > 0, 'real stack frames are kept');
  assert.ok(described.stack.every((line) => line.startsWith('at ')));
});
