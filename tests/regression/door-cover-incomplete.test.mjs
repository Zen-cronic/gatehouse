// Regression: a file that only starts like a PNG or JPEG is not an image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import { PNG_SIGNATURE, fetchCover, setupDoor, tinyJpeg, tinyPng, uploadCover } from '../helpers/door.mjs';

test('signature-only and truncated images are 400 unsupported_media_type and the old cover stays', async () => {
  const ctx = await setupDoor();
  const good = tinyPng(42);
  assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, good)).status, 200);
  const png = tinyPng();
  const jpeg = tinyJpeg();
  const cases = [
    ['the PNG signature alone', PNG_SIGNATURE],
    ['a PNG cut before IEND', png.subarray(0, png.length - 12)],
    ['a PNG whose first chunk is not IHDR', Buffer.concat([PNG_SIGNATURE, png.subarray(png.length - 12)])],
    ['the JPEG start marker alone', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['a JPEG without its end marker', jpeg.subarray(0, jpeg.length - 2)],
    ['a JPEG with no frame header', Buffer.from([0xff, 0xd8, 0xff, 0xd9])],
  ];
  for (const [label, bytes] of cases) {
    const res = await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, bytes);
    try {
      expectError(res, 400, 'unsupported_media_type');
    } catch (err) {
      err.message = `${label}: ${err.message}`;
      throw err;
    }
  }
  const served = await fetchCover(ctx.event.id);
  assert.equal(served.status, 200);
  assert.ok(served.bytes.equals(good));
});
