// Regression: a staff member removed while their check-in request is in
// flight must not admit the ticket. The route checks membership before it
// reads the body, so the test sends the headers, removes the member, and only
// then sends the body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, brief } from '../helpers/api.mjs';
import { allAttendees, eventPath, guestRow, HEADER, importCsv, setupDoor, toCsv } from '../helpers/door.mjs';

function slowPost(url, token, body, beforeBody) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': data.length },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('error', reject);
    req.flushHeaders();
    beforeBody().then(() => req.end(data), reject);
  });
}

test('a staff member removed before the body arrives cannot check a ticket in', async () => {
  const ctx = await setupDoor();
  const imported = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, guestRow('Wilhelmina Asante')]));
  assert.equal(imported.status, 200, brief(imported));
  const [ticket] = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);

  const res = await slowPost(`${BASE_URL}${eventPath(ctx.org.id, ctx.event.id)}/check-in`, ctx.staff.token, { code: ticket.code }, async () => {
    await sleep(300);
    const removed = await api('DELETE', `/api/orgs/${ctx.org.id}/members/${ctx.staff.user.id}`, { token: ctx.owner.token });
    assert.equal(removed.status, 204, brief(removed));
  });
  assert.equal(res.status, 404, brief(res));
  const [after] = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
  assert.equal(after.status, 'valid');
  assert.equal(after.checked_in_at, null);
});
