// An org always keeps at least one owner (409 last_owner), also under concurrency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { listAll } from './_shared.mjs';

function memberPath(orgId, userId) {
  return `/api/orgs/${orgId}/members/${userId}`;
}

async function owners(orgId, token) {
  const items = await listAll(`/api/orgs/${orgId}/members`, token);
  return items.filter((m) => m.role === 'owner').map((m) => m.user.id);
}

async function twoOwners() {
  const a = await registerUser();
  const b = await registerUser();
  const org = await createOrg(a.token);
  assert.equal((await addMember(a.token, org.id, b.email, 'owner')).status, 201);
  return { a, b, org };
}

test('last_owner: the sole owner demoting themselves returns 409 last_owner', async () => {
  const a = await registerUser();
  const org = await createOrg(a.token);
  expectError(await api('PATCH', memberPath(org.id, a.user.id), { token: a.token, body: { role: 'staff' } }), 409, 'last_owner');
  assert.deepEqual(await owners(org.id, a.token), [a.user.id]);
});

test('last_owner: the sole owner removing themselves returns 409 last_owner', async () => {
  const a = await registerUser();
  const org = await createOrg(a.token);
  expectError(await api('DELETE', memberPath(org.id, a.user.id), { token: a.token }), 409, 'last_owner');
  assert.deepEqual(await owners(org.id, a.token), [a.user.id]);
});

test('last_owner: staff in the org do not count as owners', async () => {
  const a = await registerUser();
  const s = await registerUser();
  const org = await createOrg(a.token);
  await addMember(a.token, org.id, s.email, 'staff');
  expectError(await api('PATCH', memberPath(org.id, a.user.id), { token: a.token, body: { role: 'staff' } }), 409, 'last_owner');
  expectError(await api('DELETE', memberPath(org.id, a.user.id), { token: a.token }), 409, 'last_owner');
});

test('last_owner: with two owners one can demote themselves', async () => {
  const { a, org } = await twoOwners();
  const res = await api('PATCH', memberPath(org.id, a.user.id), { token: a.token, body: { role: 'staff' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.role, 'staff');
});

test('last_owner: after one of two owners leaves, the other is the last owner', async () => {
  const { a, b, org } = await twoOwners();
  assert.equal((await api('DELETE', memberPath(org.id, a.user.id), { token: a.token })).status, 204);
  expectError(await api('PATCH', memberPath(org.id, b.user.id), { token: b.token, body: { role: 'staff' } }), 409, 'last_owner');
  expectError(await api('DELETE', memberPath(org.id, b.user.id), { token: b.token }), 409, 'last_owner');
});

test('last_owner: a failed demotion changes nothing', async () => {
  const a = await registerUser();
  const org = await createOrg(a.token);
  expectError(await api('PATCH', memberPath(org.id, a.user.id), { token: a.token, body: { role: 'staff' } }), 409, 'last_owner');
  const other = await registerUser();
  // Still an owner, so still allowed to manage members.
  assert.equal((await addMember(a.token, org.id, other.email, 'staff')).status, 201);
});

async function race(label, makeRequests) {
  for (let round = 0; round < 5; round += 1) {
    const { a, b, org } = await twoOwners();
    const results = await Promise.all(makeRequests({ a, b, org }));
    const ok = results.filter((r) => r.status === 200 || r.status === 204);
    const refused = results.filter((r) => !(r.status === 200 || r.status === 204));
    assert.equal(ok.length, 1, `${label} round ${round}: statuses ${results.map((r) => r.status).join(',')}`);
    assert.equal(refused.length, 1);
    // The loser either hit the rule, or was no longer an owner by the time it ran.
    const code = refused[0].body?.error?.code;
    assert.ok(
      (refused[0].status === 409 && code === 'last_owner') || (refused[0].status === 403 && code === 'forbidden') || (refused[0].status === 404 && code === 'not_found'),
      `${label} round ${round}: loser got ${refused[0].status} ${refused[0].text}`,
    );
    const survivor = ok[0] === results[0] ? a : b;
    const left = await owners(org.id, survivor.token);
    assert.equal(left.length, 1, `${label} round ${round}: owners left ${left.length}`);
  }
}

test('last_owner: two owners demoting each other at once leaves exactly one owner', async () => {
  await race('cross demote', ({ a, b, org }) => [
    api('PATCH', memberPath(org.id, b.user.id), { token: a.token, body: { role: 'staff' } }),
    api('PATCH', memberPath(org.id, a.user.id), { token: b.token, body: { role: 'staff' } }),
  ]);
});

test('last_owner: two owners demoting themselves at once leaves exactly one owner', async () => {
  for (let round = 0; round < 5; round += 1) {
    const { a, b, org } = await twoOwners();
    const results = await Promise.all([
      api('PATCH', memberPath(org.id, a.user.id), { token: a.token, body: { role: 'staff' } }),
      api('PATCH', memberPath(org.id, b.user.id), { token: b.token, body: { role: 'staff' } }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], `round ${round}: statuses ${statuses.join(',')}`);
    expectError(results.find((r) => r.status === 409), 409, 'last_owner');
    const winner = results[0].status === 200 ? a : b;
    const keeper = winner === a ? b : a;
    assert.deepEqual(await owners(org.id, keeper.token), [keeper.user.id]);
  }
});

test('last_owner: two owners removing each other at once leaves exactly one owner', async () => {
  await race('cross remove', ({ a, b, org }) => [
    api('DELETE', memberPath(org.id, b.user.id), { token: a.token }),
    api('DELETE', memberPath(org.id, a.user.id), { token: b.token }),
  ]);
});

test('last_owner: one demotes the other while the other leaves, one owner remains', async () => {
  for (let round = 0; round < 5; round += 1) {
    const { a, b, org } = await twoOwners();
    await Promise.all([
      api('PATCH', memberPath(org.id, b.user.id), { token: a.token, body: { role: 'staff' } }),
      api('DELETE', memberPath(org.id, a.user.id), { token: a.token }),
    ]);
    const viewer = (await api('GET', `/api/orgs/${org.id}`, { token: a.token })).status === 200 ? a : b;
    const left = await owners(org.id, viewer.token);
    assert.equal(left.length, 1, `round ${round}: owners left ${left.length}`);
  }
});
