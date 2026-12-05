// Malformed input on the door routes: always a 4xx with the standard error body, never a 500.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { checkIn, eventPath, expectClientError, fileForm, listAttendees, rawBody, setupDoor, tinyPng } from '../helpers/door.mjs';

describe('door routes: malformed input', () => {
  let ctx;
  let base;

  before(async () => {
    ctx = await setupDoor();
    base = eventPath(ctx.org.id, ctx.event.id);
  });

  test('D6: check-in with malformed JSON, a non-object body or no content type: 400 validation_error', async () => {
    const t = ctx.owner.token;
    expectError(await api('POST', `${base}/check-in`, { token: t, body: '{"code": ' }), 400, 'validation_error');
    expectError(await api('POST', `${base}/check-in`, { token: t, body: '["a-code"]' }), 400, 'validation_error');
    expectError(await api('POST', `${base}/check-in`, { token: t, body: '"a-code"' }), 400, 'validation_error');
    expectError(await api('POST', `${base}/check-in`, { token: t, body: 'null' }), 400, 'validation_error');
    expectError(await rawBody('POST', `${base}/check-in`, { token: t, contentType: 'text/plain', body: '{"code":"abc"}' }), 400, 'validation_error');
    expectError(await api('POST', `${base}/check-in`, { token: t }), 400, 'validation_error');
  });

  test('check-in with an empty, very long or odd code is a 4xx', async () => {
    const codes = ['', ' ', 'x'.repeat(100_000), '\u0000', "' OR '1'='1", '%', '_', '../../etc/passwd', '💥'.repeat(500)];
    for (const code of codes) {
      expectClientError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, code));
    }
  });

  test('invalid ids in the path are a 4xx on every door route', async () => {
    const ids = ['not-an-id', '0', '-1', 'null', '%00', 'a'.repeat(5000), "1'%20OR%201=1--", '00000000-0000-0000-0000-000000000000', '%F0%9F%92%A5'];
    for (const id of ids) {
      for (const path of [eventPath(ctx.org.id, id), eventPath(id, ctx.event.id), eventPath(id, id)]) {
        expectClientError(await api('POST', `${path}/check-in`, { token: ctx.owner.token, body: { code: 'abc' } }));
        expectClientError(await api('GET', `${path}/attendees`, { token: ctx.owner.token }));
        expectClientError(await api('GET', `${path}/attendees.csv`, { token: ctx.owner.token }));
        expectClientError(await api('POST', `${path}/attendees/import`, { token: ctx.owner.token, form: fileForm('email,name,ticket_type\n') }));
        expectClientError(await api('PUT', `${path}/cover`, { token: ctx.owner.token, form: fileForm(tinyPng()) }));
      }
      expectClientError(await api('GET', `/api/events/${id}/cover`));
    }
  });

  test('a well-formed id that names nothing: 404 not_found', async () => {
    const id = '7b0c5c1e-3f6a-4d7e-9a53-2f8e1c0d4b6a';
    expectError(await api('GET', `${eventPath(ctx.org.id, id)}/attendees`, { token: ctx.owner.token }), 404, 'not_found');
    expectError(await api('GET', `${eventPath(id, ctx.event.id)}/attendees`, { token: ctx.owner.token }), 404, 'not_found');
    expectError(await api('GET', `/api/events/${id}/cover`), 404, 'not_found');
  });

  test('odd q values never break the attendee list', async () => {
    const values = ['x'.repeat(4000), '%25%25%25', '%5C', "'%3B--", '%00', '%F0%9F%92%A5', '%E0%A4%A', '\\%_'];
    for (const q of values) {
      const res = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, `?q=${q}`);
      assert.ok(res.status === 200 || (res.status >= 400 && res.status < 500), `q=${q.slice(0, 20)}: ${res.status} ${res.text.slice(0, 200)}`);
      if (res.status === 200) assert.deepEqual(res.body, { items: [], next_cursor: null });
      else expectClientError(res);
    }
  });

  test('D2: unknown query parameters are ignored', async () => {
    const res = await listAttendees(ctx.owner.token, ctx.org.id, ctx.event.id, '?sort=name&admin=true');
    assert.equal(res.status, 200, res.text);
  });

  test('a broken multipart body is a 4xx on both upload routes', async () => {
    const bodies = [
      ['multipart/form-data; boundary=xyz', 'this is not multipart at all'],
      ['multipart/form-data; boundary=xyz', '--xyz\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\n\r\nemail,name'],
      ['multipart/form-data', '--xyz\r\nContent-Disposition: form-data; name="file"\r\n\r\nx\r\n--xyz--\r\n'],
      ['multipart/form-data; boundary=', ''],
      ['application/x-www-form-urlencoded', 'file=abc'],
    ];
    for (const [contentType, body] of bodies) {
      expectClientError(await rawBody('POST', `${base}/attendees/import`, { token: ctx.owner.token, contentType, body }));
      expectClientError(await rawBody('PUT', `${base}/cover`, { token: ctx.owner.token, contentType, body }));
    }
  });

  test('a file field sent as plain text, or many file parts, is a 4xx or a clean answer', async () => {
    const asText = new FormData();
    asText.append('file', 'email,name,ticket_type\n');
    const res = await api('POST', `${base}/attendees/import`, { token: ctx.owner.token, form: asText });
    assert.ok(res.status < 500, res.text);
    const cover = new FormData();
    cover.append('file', 'not a file part');
    expectClientError(await api('PUT', `${base}/cover`, { token: ctx.owner.token, form: cover }));
  });

  test('a CSV that is not UTF-8 text is not a 500', async () => {
    const binary = Buffer.concat([Buffer.from('email,name,ticket_type\n'), Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28, 0x0a])]);
    const res = await api('POST', `${base}/attendees/import`, { token: ctx.owner.token, form: fileForm(binary) });
    assert.ok(res.status < 500, res.text);
    const noise = await api('POST', `${base}/attendees/import`, { token: ctx.owner.token, form: fileForm(Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe])) });
    expectClientError(noise);
  });

  test('D5: a wrong method on a door route: 404 not_found', async () => {
    expectError(await api('GET', `${base}/check-in`, { token: ctx.owner.token }), 404, 'not_found');
    expectError(await api('DELETE', `${base}/attendees`, { token: ctx.owner.token }), 404, 'not_found');
    expectError(await api('POST', `${base}/cover`, { token: ctx.owner.token, form: fileForm(tinyPng()) }), 404, 'not_found');
    expectError(await api('DELETE', `/api/events/${ctx.event.id}/cover`), 404, 'not_found');
  });
});
