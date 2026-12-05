// Regression: a staff member removed while their upload is in flight must
// not change the event. The routes check membership before they read the
// body, so the test sends the headers, removes the member, then sends the body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, brief } from '../helpers/api.mjs';
import { allAttendees, eventPath, fetchCover, guestRow, HEADER, setupDoor, tinyPng, toCsv, uploadCover } from '../helpers/door.mjs';

function multipart(content, filename, type) {
  const boundary = `----door${Date.now()}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, Buffer.from(content), tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

function slowSend(method, url, token, { body, contentType }, beforeBody) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': contentType, 'content-length': body.length },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { parsed = null; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.flushHeaders();
    beforeBody().then(() => req.end(body), reject);
  });
}

async function removeStaff(ctx) {
  await sleep(300);
  const removed = await api('DELETE', `/api/orgs/${ctx.org.id}/members/${ctx.staff.user.id}`, { token: ctx.owner.token });
  assert.equal(removed.status, 204, brief(removed));
}

test('a staff member removed before the CSV arrives imports nothing', async () => {
  const ctx = await setupDoor({ quantity: 5 });
  const url = `${BASE_URL}${eventPath(ctx.org.id, ctx.event.id)}/attendees/import`;
  const file = multipart(toCsv([HEADER, guestRow('Ottoline Mabaso')]), 'guests.csv', 'text/csv');
  const res = await slowSend('POST', url, ctx.staff.token, file, () => removeStaff(ctx));
  assert.equal(res.status, 404, brief(res));
  assert.equal((await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id)).length, 0);
});

test('a staff member removed before the image arrives leaves the cover alone', async () => {
  const ctx = await setupDoor();
  const original = tinyPng(9);
  assert.equal((await uploadCover(ctx.owner.token, ctx.org.id, ctx.event.id, original)).status, 200);
  const url = `${BASE_URL}${eventPath(ctx.org.id, ctx.event.id)}/cover`;
  const res = await slowSend('PUT', url, ctx.staff.token, multipart(tinyPng(200), 'cover.png', 'image/png'), () => removeStaff(ctx));
  assert.equal(res.status, 404, brief(res));
  const served = await fetchCover(ctx.event.id);
  assert.ok(served.bytes.equals(original), 'the old cover is still served');
});
