// Regression (D38, G15): a cover's type is read from its first bytes only.
// The PNG signature or FF D8 FF makes a PNG or a JPEG whatever follows; any
// other first bytes are 400 unsupported_media_type, whatever the file name
// or declared type says; the 5 MB limit is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brief, expectError } from '../helpers/api.mjs';
import { PNG_SIGNATURE, fetchCover, setupDoor, tinyPng, uploadCover } from '../helpers/door.mjs';

const MAX = 5_242_880;
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);

function padded(head, size) {
  const out = Buffer.alloc(size);
  head.copy(out);
  return out;
}

test('signature plus zeros is accepted at 1 KB and at exactly the size limit, typed from the signature', async () => {
  const ctx = await setupDoor();
  const put = (bytes, opts) => uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, bytes, opts);

  const png = padded(PNG_SIGNATURE, 1024);
  let res = await put(png, { filename: 'cover.jpg', type: 'image/jpeg' });
  assert.equal(res.status, 200, brief(res));
  let served = await fetchCover(ctx.event.id);
  assert.match(served.headers.get('content-type'), /^image\/png\b/);
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(served.bytes.equals(png));

  const jpeg = padded(JPEG_START, 1024);
  res = await put(jpeg, { filename: 'cover.png', type: 'image/png' });
  assert.equal(res.status, 200, brief(res));
  served = await fetchCover(ctx.event.id);
  assert.match(served.headers.get('content-type'), /^image\/jpeg\b/);

  for (const head of [PNG_SIGNATURE, JPEG_START]) {
    res = await put(padded(head, MAX));
    assert.equal(res.status, 200, brief(res));
    served = await fetchCover(ctx.event.id);
    assert.equal(served.bytes.length, MAX);
  }
});

test('signature plus zeros over the limit is 413 payload_too_large', async () => {
  const ctx = await setupDoor();
  expectError(await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, padded(PNG_SIGNATURE, MAX + 1)), 413, 'payload_too_large');
  expectError(await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, padded(JPEG_START, MAX + 1)), 413, 'payload_too_large');
});

test('wrong first bytes are 400 unsupported_media_type whatever the name or declared type, and the old cover stays', async () => {
  const ctx = await setupDoor();
  const original = tinyPng(31);
  assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, original)).status, 200);
  const cases = [
    ['an empty file', Buffer.alloc(0)],
    ['seven bytes of the PNG signature', PNG_SIGNATURE.subarray(0, 7)],
    ['two bytes of the JPEG start', JPEG_START.subarray(0, 2)],
    ['zeros', Buffer.alloc(1024)],
    ['text', Buffer.from('not an image at all')],
    ['a PNG signature one byte late', Buffer.concat([Buffer.from([0]), PNG_SIGNATURE, Buffer.alloc(64)])],
  ];
  for (const [label, bytes] of cases) {
    const res = await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, bytes, { filename: 'cover.png', type: 'image/png' });
    try {
      expectError(res, 400, 'unsupported_media_type');
    } catch (err) {
      err.message = `${label}: ${err.message}`;
      throw err;
    }
  }
  const served = await fetchCover(ctx.event.id);
  assert.ok(served.bytes.equals(original));
});
