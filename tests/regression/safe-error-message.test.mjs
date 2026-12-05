// Regression: an error that is not a database error is logged with its
// message only after anything that looks like a credential is masked, and at
// most 160 characters of it (F11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError } from '../../src/shared/safe-error.ts';

const cases = [
  ['a bearer value', 'bad header Authorization: Bearer sk_live_MARKERabc123', 'MARKERabc123'],
  ['a basic value', 'proxy said Basic dXNlcjpNQVJLRVI=', 'dXNlcjpNQVJLRVI='],
  ['token=', 'GET https://hooks.example/x?token=MARK3R&y=1 failed', 'MARK3R'],
  ['key=', 'request to /v1?key=MARK3RKEY refused', 'MARK3RKEY'],
  ['secret:', 'config secret: "MARK3RSECRET" is invalid', 'MARK3RSECRET'],
  ['password=', 'connect failed password=MARK3RPW host=db', 'MARK3RPW'],
  ['a long base64 run', 'signature bWFya2VyLW1hcmtlci1tYXJrZXItbWFya2Vy did not match', 'bWFya2VyLW1hcmtlci1tYXJrZXItbWFya2Vy'],
  ['a long hex run', 'digest 9f86d081884c7d659a2feaa0c55ad015 differs', '9f86d081884c7d659a2feaa0c55ad015'],
  ['a card number', 'charge for 4242 4242 4242 4242 declined', '4242 4242 4242 4242'],
  ['an email address', 'no user marker.person@example.com', 'marker.person@example.com'],
];

for (const [label, message, secret] of cases) {
  test(`describeError masks ${label}`, () => {
    const err = new TypeError(message);
    err.code = 'ERR_MARKER';
    const out = describeError(err);
    assert.equal(out.type, 'TypeError');
    assert.equal(out.error_code, 'ERR_MARKER');
    assert.ok(Array.isArray(out.stack) && out.stack.length > 0, 'the stack frames are kept');
    assert.ok(!JSON.stringify(out).includes(secret), `${label} reached the log: ${out.message}`);
    assert.match(out.message, /\[masked\]/);
  });
}

test('describeError keeps a plain message and caps it at 160 characters', () => {
  assert.equal(describeError(new Error('Cannot read properties of undefined')).message, 'Cannot read properties of undefined');
  assert.equal(describeError(new Error('word '.repeat(100))).message.length, 160);
});

test('a database error keeps its own handling: no message at all', () => {
  const err = Object.assign(new Error('duplicate key value (email)=(a@example.com)'), { severity: 'ERROR', code: '23505' });
  const out = describeError(err);
  assert.equal(out.type, 'DatabaseError');
  assert.equal(out.message, undefined);
});
