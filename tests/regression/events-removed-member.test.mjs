// Regression: an event write made by a member who is removed or demoted while
// the request is in flight changes nothing. The headers are sent, the role
// changes, and only then the body arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL, brief } from '../helpers/api.mjs';
import { addMember, createEvent, createOrg, registerUser } from '../helpers/fixtures.mjs';

function slowRequest(method, url, token, body, beforeBody) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': data.length },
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
    beforeBody().then(() => req.end(data), reject);
  });
}

async function setup() {
  const owner = await registerUser({ name: 'Gwendolyn Oyelaran' });
  const staff = await registerUser({ name: 'Bertrand Kowalczyk' });
  const org = await createOrg(owner.token, { name: 'Millrace Chamber Series' });
  assert.equal((await addMember(owner.token, org.id, staff.email, 'staff')).status, 201);
  const event = await createEvent(owner.token, org.id, { title: 'Quartet in the Mill' });
  const path = `/api/orgs/${org.id}/events/${event.id}`;
  return { owner, staff, org, event, path };
}

test('a staff member removed before the body arrives cannot edit the event', async () => {
  const s = await setup();
  const res = await slowRequest('PATCH', BASE_URL + s.path, s.staff.token, { title: 'Taken over' }, async () => {
    await sleep(300);
    const removed = await api('DELETE', `/api/orgs/${s.org.id}/members/${s.staff.user.id}`, { token: s.owner.token });
    assert.equal(removed.status, 204, brief(removed));
  });
  assert.equal(res.status, 404, brief(res));
  const after = await api('GET', s.path, { token: s.owner.token });
  assert.equal(after.body.event.title, 'Quartet in the Mill');
});

test('a removed member cannot add a ticket type once the body arrives', async () => {
  const s = await setup();
  const res = await slowRequest('POST', `${BASE_URL}${s.path}/ticket-types`, s.staff.token,
    { name: 'Late entry', price_cents: 100, quantity: 5 }, async () => {
      await sleep(300);
      assert.equal((await api('DELETE', `/api/orgs/${s.org.id}/members/${s.staff.user.id}`, { token: s.owner.token })).status, 204);
    });
  assert.equal(res.status, 404, brief(res));
  const after = await api('GET', s.path, { token: s.owner.token });
  assert.deepEqual(after.body.ticket_types, []);
});
