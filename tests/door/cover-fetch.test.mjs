// Fetching a cover on the public route: bytes, headers, visibility, replacement.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, expectError } from '../helpers/api.mjs';
import { createEvent, createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import { brief, cancelEvent, fetchCover, setupDoor, tinyJpeg, tinyPng, uploadCover } from '../helpers/door.mjs';

describe('public cover', () => {
  test('a PNG cover is served to anyone, byte for byte, as image/png', async () => {
    const ctx = await setupDoor();
    const png = tinyPng(12);
    assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, png)).status, 200);
    const res = await fetchCover(ctx.event.id);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/png\b/);
    assert.ok(res.bytes.equals(png), 'the bytes served are the bytes uploaded');
  });

  test('a JPEG cover is served as image/jpeg', async () => {
    const ctx = await setupDoor();
    const jpeg = tinyJpeg();
    assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, jpeg, { filename: 'c.jpg', type: 'image/jpeg' })).status, 200);
    const res = await fetchCover(ctx.event.id);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/jpeg\b/);
    assert.ok(res.bytes.equals(jpeg));
  });

  test('D38: the cover is served with X-Content-Type-Options: nosniff', async () => {
    const ctx = await setupDoor();
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, tinyPng());
    const res = await fetchCover(ctx.event.id);
    assert.equal(res.headers.get('x-content-type-options')?.toLowerCase(), 'nosniff');
  });

  test('the cover_url from the upload is the route that serves the image', async () => {
    const ctx = await setupDoor();
    const png = tinyPng(3);
    const up = await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, png);
    const res = await api('GET', up.body.cover_url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/png\b/);
  });

  test('a signed-in stranger and a member get the same image', async () => {
    const ctx = await setupDoor();
    const png = tinyPng(4);
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, png);
    const stranger = await registerUser();
    for (const token of [stranger.token, ctx.staff.token]) {
      const res = await fetchCover(ctx.event.id, { token });
      assert.equal(res.status, 200);
      assert.ok(res.bytes.equals(png));
    }
  });

  test('a new upload replaces the old cover, type included', async () => {
    const ctx = await setupDoor();
    const first = tinyPng(1);
    const second = tinyPng(200);
    const jpeg = tinyJpeg();
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, first);
    assert.ok((await fetchCover(ctx.event.id)).bytes.equals(first));
    await uploadCover(ctx.staff.token, ctx.org.id, ctx.event.id, second);
    const afterSecond = await fetchCover(ctx.event.id);
    assert.ok(afterSecond.bytes.equals(second));
    assert.ok(!afterSecond.bytes.equals(first));
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, jpeg, { filename: 'c.jpg', type: 'image/jpeg' });
    const afterJpeg = await fetchCover(ctx.event.id);
    assert.ok(afterJpeg.bytes.equals(jpeg));
    assert.match(afterJpeg.headers.get('content-type'), /^image\/jpeg\b/);
  });

  test('a published event with no cover: 404 not_found', async () => {
    const ctx = await setupDoor();
    expectError(await fetchCover(ctx.event.id), 404, 'not_found');
  });

  test('an unknown event: 404 not_found', async () => {
    expectError(await fetchCover(randomUUID()), 404, 'not_found');
  });

  test('D38: the cover of a draft is a 404, also for its owner, until the event is published', async () => {
    const ctx = await setupDoor();
    const draft = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Autumn Lantern Walk' });
    await createTicketType(ctx.owner.token, ctx.org.id, draft.id);
    const png = tinyPng(9);
    assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, draft.id, png)).status, 200);
    expectError(await fetchCover(draft.id), 404, 'not_found');
    expectError(await fetchCover(draft.id, { token: ctx.owner.token }), 404, 'not_found');
    await publishEvent(ctx.owner.token, ctx.org.id, draft.id);
    const res = await fetchCover(draft.id);
    assert.equal(res.status, 200);
    assert.ok(res.bytes.equals(png));
  });

  test('D38: the cover of a cancelled event is a 404', async () => {
    const ctx = await setupDoor();
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, tinyPng());
    assert.equal((await fetchCover(ctx.event.id)).status, 200);
    const cancelled = await cancelEvent(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    expectError(await fetchCover(ctx.event.id), 404, 'not_found');
  });

  test('a cover belongs to one event only', async () => {
    const ctx = await setupDoor();
    const other = await setupDoor();
    const png = tinyPng(31);
    await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, png);
    expectError(await fetchCover(other.event.id), 404, 'not_found');
    const jpeg = tinyJpeg();
    await uploadCover(other.owner.token, other.org.id, other.event.id, jpeg, { filename: 'c.jpg', type: 'image/jpeg' });
    assert.ok((await fetchCover(ctx.event.id)).bytes.equals(png));
    assert.ok((await fetchCover(other.event.id)).bytes.equals(jpeg));
  });
});
