// Cover upload: PNG and JPEG by their bytes, other content refused, the 5 MB limit.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import {
  PNG_SIGNATURE, brief, cancelEvent, eventPath, fetchCover, fileForm, rawBody, setupDoor, tinyGif, tinyJpeg, tinyPng, uploadCover,
} from '../helpers/door.mjs';

const MAX = 5_242_880;

describe('cover upload', () => {
  let ctx;
  const put = (bytes, opts, token = ctx.owner.token) => uploadCover(token, ctx.org.id, ctx.event.id, bytes, opts);
  const coverPath = () => `${eventPath(ctx.org.id, ctx.event.id)}/cover`;

  before(async () => {
    ctx = await setupDoor();
  });

  test('an event without a cover has cover_url null', async () => {
    const res = await api('GET', eventPath(ctx.org.id, ctx.event.id), { token: ctx.owner.token });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.event.cover_url, null);
    const pub = await api('GET', `/api/events/${ctx.event.id}`);
    assert.equal(pub.body.event.cover_url, null);
  });

  test('a PNG is accepted: 200 {cover_url}, D38 the path /api/events/{id}/cover', async () => {
    const res = await put(tinyPng());
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.cover_url, `/api/events/${ctx.event.id}/cover`);
  });

  test('event objects carry the cover_url after an upload', async () => {
    await put(tinyPng());
    const res = await api('GET', eventPath(ctx.org.id, ctx.event.id), { token: ctx.staff.token });
    assert.equal(res.body.event.cover_url, `/api/events/${ctx.event.id}/cover`);
    const pub = await api('GET', `/api/events/${ctx.event.id}`);
    assert.equal(pub.body.event.cover_url, `/api/events/${ctx.event.id}/cover`);
  });

  test('a JPEG is accepted', async () => {
    const res = await put(tinyJpeg(), { filename: 'cover.jpg', type: 'image/jpeg' });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.cover_url, `/api/events/${ctx.event.id}/cover`);
  });

  test('a staff member may upload', async () => {
    const res = await put(tinyPng(), undefined, ctx.staff.token);
    assert.equal(res.status, 200, brief(res));
  });

  test('PNG bytes are accepted whatever the file name and declared type say', async () => {
    for (const opts of [
      { filename: 'notes.txt', type: 'text/plain' },
      { filename: 'photo.jpg', type: 'image/jpeg' },
      { filename: 'archive.zip', type: 'application/octet-stream' },
      { filename: 'page.html', type: 'text/html' },
    ]) {
      const res = await put(tinyPng(), opts);
      assert.equal(res.status, 200, `${opts.filename}: ${brief(res)}`);
      const served = await fetchCover(ctx.event.id);
      assert.match(served.headers.get('content-type'), /^image\/png\b/, `${opts.filename} is served as a PNG`);
    }
  });

  test('JPEG bytes named and declared as a PNG are accepted and served as image/jpeg', async () => {
    const res = await put(tinyJpeg(), { filename: 'cover.png', type: 'image/png' });
    assert.equal(res.status, 200, brief(res));
    const served = await fetchCover(ctx.event.id);
    assert.match(served.headers.get('content-type'), /^image\/jpeg\b/);
  });

  test('content that is not PNG or JPEG: 400 unsupported_media_type, whatever it is called', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>';
    const cases = [
      ['a GIF named cover.png', tinyGif(), { filename: 'cover.png', type: 'image/png' }],
      ['a GIF', tinyGif(), { filename: 'cover.gif', type: 'image/gif' }],
      ['plain text declared as a PNG', 'just some text, not an image', { filename: 'cover.png', type: 'image/png' }],
      ['an SVG declared as a JPEG', svg, { filename: 'cover.jpg', type: 'image/jpeg' }],
      ['HTML', '<!doctype html><html><body><script>alert(1)</script></body></html>', { filename: 'cover.png', type: 'image/png' }],
      ['a PDF', '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', { filename: 'cover.png', type: 'image/png' }],
      ['a WebP', Buffer.concat([Buffer.from('RIFF'), Buffer.from([26, 0, 0, 0]), Buffer.from('WEBPVP8 ')]), { filename: 'cover.png', type: 'image/png' }],
      ['a PNG signature after a leading byte', Buffer.concat([Buffer.from([0x20]), tinyPng()]), { filename: 'cover.png', type: 'image/png' }],
      ['an empty file', Buffer.alloc(0), { filename: 'cover.png', type: 'image/png' }],
    ];
    for (const [label, bytes, opts] of cases) {
      const res = await put(bytes, opts);
      try {
        expectError(res, 400, 'unsupported_media_type');
      } catch (err) {
        err.message = `${label}: ${err.message}`;
        throw err;
      }
    }
  });

  test('a refused upload leaves the old cover in place', async () => {
    const png = tinyPng(77);
    assert.equal((await put(png)).status, 200);
    expectError(await put(tinyGif(), { filename: 'cover.gif', type: 'image/gif' }), 400, 'unsupported_media_type');
    const served = await fetchCover(ctx.event.id);
    assert.equal(served.status, 200);
    assert.ok(served.bytes.equals(png));
  });

  test('a file over 5 MB: 413 payload_too_large', async () => {
    const big = Buffer.alloc(MAX + 1);
    PNG_SIGNATURE.copy(big);
    expectError(await put(big), 413, 'payload_too_large');
    const huge = Buffer.alloc(MAX + 1_000_000);
    tinyJpeg().copy(huge);
    expectError(await put(huge, { filename: 'cover.jpg', type: 'image/jpeg' }), 413, 'payload_too_large');
  });

  test('D38: a file of exactly 5,242,880 bytes that starts as a PNG is accepted', async () => {
    const full = Buffer.alloc(MAX);
    tinyPng().copy(full);
    const res = await put(full);
    assert.equal(res.status, 200, brief(res));
    const served = await fetchCover(ctx.event.id);
    assert.equal(served.bytes.length, MAX);
  });

  test('a multipart body with no file part: 400', async () => {
    const empty = new FormData();
    empty.append('caption', 'no image here');
    const res = await api('PUT', coverPath(), { token: ctx.owner.token, form: empty });
    assert.equal(res.status, 400, brief(res));
    assert.equal(typeof res.body.error.code, 'string');
    const wrongField = await api('PUT', coverPath(), { token: ctx.owner.token, form: fileForm(tinyPng(), { field: 'image', filename: 'cover.png', type: 'image/png' }) });
    assert.equal(wrongField.status, 400, brief(wrongField));
  });

  test('a body that is not multipart: 400', async () => {
    const json = await api('PUT', coverPath(), { token: ctx.owner.token, body: { file: tinyPng().toString('base64') } });
    assert.equal(json.status, 400, brief(json));
    assert.equal(typeof json.body.error.code, 'string');
    const none = await api('PUT', coverPath(), { token: ctx.owner.token });
    assert.equal(none.status, 400, brief(none));
    const text = await rawBody('PUT', coverPath(), { token: ctx.owner.token, contentType: 'text/plain', body: 'hello' });
    assert.equal(text.status, 400, brief(text));
  });

  test('a draft event accepts a cover', async () => {
    const draft = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Spring Gala Preview' });
    await createTicketType(ctx.owner.token, ctx.org.id, draft.id);
    const res = await uploadCover(ctx.owner.token, ctx.org.id, draft.id, tinyPng());
    assert.equal(res.status, 200, brief(res));
    const seen = await api('GET', eventPath(ctx.org.id, draft.id), { token: ctx.owner.token });
    assert.equal(seen.body.event.cover_url, `/api/events/${draft.id}/cover`);
  });

  test('D23: uploading to a cancelled event: 409 event_cancelled', async () => {
    const gone = await setupDoor();
    const cancelled = await cancelEvent(gone.owner.token, gone.org.id, gone.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    expectError(await uploadCover(gone.owner.token, gone.org.id, gone.event.id, tinyPng()), 409, 'event_cancelled');
  });
});
