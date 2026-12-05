// Regression: the upload reader returns bytes only for a real part named
// `file` in a complete multipart body. Unit-style for now: the upload routes
// need an event, and this pins the reader itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readUploadedFile } from '../../src/http/multipart.ts';

const B = 'x-boundary-41';
const TYPE = `multipart/form-data; boundary=${B}`;

function part(disposition, data, extraHeaders = '') {
  return `--${B}\r\nContent-Disposition: ${disposition}\r\n${extraHeaders}\r\n${data}\r\n`;
}
const close = `--${B}--\r\n`;
const body = (...pieces) => Buffer.from(pieces.join(''), 'latin1');

test('multipart: a complete body with a file part returns its bytes', () => {
  const file = readUploadedFile(body(part('form-data; name="note"', 'hello'), part('form-data; name="file"; filename="people.csv"', 'email,name\r\nrow', 'Content-Type: text/csv\r\n'), close), TYPE, 'file');
  assert.equal(file.data.toString('latin1'), 'email,name\r\nrow');
  assert.equal(file.filename, 'people.csv');
});

test('multipart: a quoted filename that contains "; name=file; " does not make another field the file', () => {
  const tricky = part('form-data; filename="x; name=file; y.png"; name="preview"', 'NOT-THE-FILE');
  assert.throws(() => readUploadedFile(body(tricky, close), TYPE, 'file'));
  const trickyQuoted = part('form-data; filename="x; name=\\"file\\"; y.png"; name="preview"', 'NOT-THE-FILE');
  assert.throws(() => readUploadedFile(body(trickyQuoted, close), TYPE, 'file'));
});

test('multipart: the real file part is still found beside a tricky one', () => {
  const tricky = part('form-data; filename="x; name=file; y.png"; name="preview"', 'NOT-THE-FILE');
  const real = part('form-data; name="file"; filename="a.png"', 'REAL');
  assert.equal(readUploadedFile(body(tricky, real, close), TYPE, 'file').data.toString('latin1'), 'REAL');
});

test('multipart: a body that stops at an unfinished delimiter is rejected', () => {
  const real = part('form-data; name="file"; filename="a.png"', 'PARTIAL');
  // Ends with "\r\n--boundary" and nothing after it.
  assert.throws(() => readUploadedFile(body(real, `--${B}`), TYPE, 'file'));
  // Ends with half of the closing marker.
  assert.throws(() => readUploadedFile(body(real, `--${B}-`), TYPE, 'file'));
  // A following part starts but the body ends before the closing delimiter.
  assert.throws(() => readUploadedFile(body(real, `--${B}\r\nContent-Disposition: form-data; name="x"\r\n\r\nabc`), TYPE, 'file'));
});

test('multipart: a body with no file part, or one that is not multipart, is rejected', () => {
  assert.throws(() => readUploadedFile(body(part('form-data; name="other"', 'x'), close), TYPE, 'file'));
  assert.throws(() => readUploadedFile(Buffer.from('{"a":1}'), 'application/json', 'file'));
  assert.throws(() => readUploadedFile(Buffer.from('junk'), TYPE, 'file'));
});
