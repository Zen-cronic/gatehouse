// Regression: the caller decides when the request body arrives, so what the
// caller was allowed to do when the headers arrived must still hold once the
// body is in (D1). The headers are sent first over a raw socket, something
// changes, and only then the body is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const target = new URL(BASE_URL);

// Sends the headers, runs `between`, then sends the body. Returns the status and the JSON body.
function delayedPost(path, token, body, between) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: target.hostname, port: Number(target.port || 80) });
    const chunks = [];
    socket.setTimeout(20_000, () => socket.destroy(new Error('no response in time')));
    socket.on('error', reject);
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1]);
      const start = text.indexOf('\r\n\r\n');
      let parsed = null;
      try {
        parsed = JSON.parse(text.slice(start + 4));
      } catch {
        parsed = null;
      }
      resolve({ status, body: parsed });
    });
    socket.on('connect', async () => {
      try {
        socket.write(
          `POST ${path} HTTP/1.1\r\nHost: ${target.host}\r\nAuthorization: Bearer ${token}\r\n` +
            `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n`,
        );
        // Long enough for the server to have looked at the headers.
        await sleep(400);
        await between();
        socket.write(body);
      } catch (err) {
        socket.destroy(err);
      }
    });
  });
}

async function setup() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const invited = await registerUser();
  const path = `/api/orgs/${org.id}/members`;
  const body = JSON.stringify({ email: invited.email, role: 'owner' });
  const isMember = async (token) => (await api('GET', `/api/orgs/${org.id}`, { token })).status === 200;
  return { owner, org, invited, path, body, isMember };
}

test('delayed body: with nothing changed in between, the request succeeds', async () => {
  const s = await setup();
  const res = await delayedPost(s.path, s.owner.token, s.body, async () => {});
  assert.equal(res.status, 201);
  assert.equal(await s.isMember(s.invited.token), true);
});

test('delayed body: a caller who logs out before sending the body gets 401 and nothing is written', async () => {
  const s = await setup();
  const res = await delayedPost(s.path, s.owner.token, s.body, async () => {
    assert.equal((await api('POST', '/api/auth/logout', { token: s.owner.token })).status, 204);
  });
  assert.equal(res.status, 401);
  assert.equal(res.body?.error?.code, 'unauthenticated');
  assert.equal(await s.isMember(s.invited.token), false);
});

test('delayed body: a caller removed from the org before sending the body gets 404 and nothing is written', async () => {
  const s = await setup();
  const second = await registerUser();
  assert.equal((await addMember(s.owner.token, s.org.id, second.email, 'owner')).status, 201);
  const res = await delayedPost(s.path, s.owner.token, s.body, async () => {
    const removed = await api('DELETE', `/api/orgs/${s.org.id}/members/${s.owner.user.id}`, { token: second.token });
    assert.equal(removed.status, 204);
  });
  assert.equal(res.status, 404);
  assert.equal(res.body?.error?.code, 'not_found');
  assert.equal(await s.isMember(s.invited.token), false);
});

test('delayed body: a caller demoted to staff before sending the body gets 403 and nothing is written', async () => {
  const s = await setup();
  const second = await registerUser();
  assert.equal((await addMember(s.owner.token, s.org.id, second.email, 'owner')).status, 201);
  const res = await delayedPost(s.path, s.owner.token, s.body, async () => {
    const demoted = await api('PATCH', `/api/orgs/${s.org.id}/members/${s.owner.user.id}`, { token: second.token, body: { role: 'staff' } });
    assert.equal(demoted.status, 200);
  });
  assert.equal(res.status, 403);
  assert.equal(res.body?.error?.code, 'forbidden');
  assert.equal(await s.isMember(s.invited.token), false);
});

test('delayed body: the 401 still comes before the 400 of an invalid body', async () => {
  const s = await setup();
  const res = await delayedPost(s.path, s.owner.token, '{"email": 5, "role": "nobody"', async () => {
    assert.equal((await api('POST', '/api/auth/logout', { token: s.owner.token })).status, 204);
  });
  assert.equal(res.status, 401);
});
