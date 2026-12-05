// Tenancy and the D1 order on the org and member routes, for five kinds of caller.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { MISSING_ID } from './_shared.mjs';

// Org A has an owner, a staff member and a spare staff member to act on.
// Org B is a separate tenant with its own owner and staff.
let ownerA;
let staffA;
let spareA;
let ownerB;
let staffB;
let outsider;
let orgA;
let orgB;

before(async () => {
  [ownerA, staffA, spareA, ownerB, staffB, outsider] = await Promise.all(Array.from({ length: 6 }, () => registerUser()));
  orgA = await createOrg(ownerA.token, { name: 'Hollowmere Concert Society' });
  orgB = await createOrg(ownerB.token, { name: 'Brightwater Events Co' });
  for (const [token, org, u] of [[ownerA.token, orgA, staffA], [ownerA.token, orgA, spareA], [ownerB.token, orgB, staffB]]) {
    assert.equal((await addMember(token, org.id, u.email, 'staff')).status, 201);
  }
});

// Read routes: members may read; anyone else gets 404.
function reads() {
  return [
    ['GET', `/api/orgs/${orgA.id}`],
    ['GET', `/api/orgs/${orgA.id}/members`],
  ];
}

// Owner-only writes, each with a valid body.
function writes() {
  return [
    ['POST', `/api/orgs/${orgA.id}/members`, { email: outsider.email, role: 'staff' }],
    ['PATCH', `/api/orgs/${orgA.id}/members/${spareA.user.id}`, { role: 'owner' }],
    ['DELETE', `/api/orgs/${orgA.id}/members/${spareA.user.id}`, undefined],
  ];
}

test('tenancy: no token gets 401 on every org route', async () => {
  for (const [method, path, body] of [...reads(), ...writes()]) {
    expectError(await api(method, path, { body }), 401, 'unauthenticated');
  }
});

test('tenancy: a user in no org gets 404 on every org route', async () => {
  for (const [method, path, body] of [...reads(), ...writes()]) {
    expectError(await api(method, path, { token: outsider.token, body }), 404, 'not_found');
  }
});

test('tenancy: the owner of another org gets 404, never 403', async () => {
  for (const [method, path, body] of [...reads(), ...writes()]) {
    expectError(await api(method, path, { token: ownerB.token, body }), 404, 'not_found');
  }
});

test('tenancy: staff of another org get 404', async () => {
  for (const [method, path, body] of [...reads(), ...writes()]) {
    expectError(await api(method, path, { token: staffB.token, body }), 404, 'not_found');
  }
});

test('tenancy: staff can read their org', async () => {
  for (const [method, path] of reads()) {
    assert.equal((await api(method, path, { token: staffA.token })).status, 200);
  }
});

test('tenancy: staff get 403 forbidden on owner-only member routes', async () => {
  for (const [method, path, body] of writes()) {
    expectError(await api(method, path, { token: staffA.token, body }), 403, 'forbidden');
  }
});

test('tenancy: nothing changed after the refused calls', async () => {
  const res = await api('GET', `/api/orgs/${orgA.id}/members?limit=100`, { token: ownerA.token });
  assert.equal(res.status, 200);
  const roles = Object.fromEntries(res.body.items.map((m) => [m.user.id, m.role]));
  assert.equal(roles[spareA.user.id], 'staff');
  assert.equal(roles[outsider.user.id], undefined);
  assert.equal(res.body.items.length, 3);
});

test('tenancy: the owner of org B cannot act on org B members through org A', async () => {
  const res = await api('PATCH', `/api/orgs/${orgA.id}/members/${staffB.user.id}`, { token: ownerB.token, body: { role: 'owner' } });
  expectError(res, 404, 'not_found');
});

test('tenancy: the owner of org A cannot act on org B members through org A', async () => {
  // staffB is not a member of org A, so the user named in the path does not exist there.
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${staffB.user.id}`, { token: ownerA.token, body: { role: 'owner' } }), 404, 'not_found');
  expectError(await api('DELETE', `/api/orgs/${orgA.id}/members/${staffB.user.id}`, { token: ownerA.token }), 404, 'not_found');
});

test('tenancy: an owner of org A cannot read org B', async () => {
  expectError(await api('GET', `/api/orgs/${orgB.id}`, { token: ownerA.token }), 404, 'not_found');
  expectError(await api('GET', `/api/orgs/${orgB.id}/members`, { token: ownerA.token }), 404, 'not_found');
});

test('tenancy: the cross-tenant 404 matches the 404 for an org that does not exist', async () => {
  const real = await api('GET', `/api/orgs/${orgA.id}`, { token: outsider.token });
  const missing = await api('GET', `/api/orgs/${MISSING_ID}`, { token: outsider.token });
  expectError(real, 404, 'not_found');
  expectError(missing, 404, 'not_found');
  assert.equal(real.body.error.message, missing.body.error.message);
});

test('D1: no token and an unknown org gives 401, not 404', async () => {
  expectError(await api('GET', `/api/orgs/${MISSING_ID}`), 401, 'unauthenticated');
  expectError(await api('POST', `/api/orgs/${MISSING_ID}/members`, { body: { role: 'nope' } }), 401, 'unauthenticated');
});

test('D1: a logged-out token on another org gives 401, not 404', async () => {
  const u = await registerUser();
  assert.equal((await api('POST', '/api/auth/logout', { token: u.token })).status, 204);
  expectError(await api('GET', `/api/orgs/${orgA.id}`, { token: u.token }), 401, 'unauthenticated');
});

test('D1: an outsider with a bad body gets 404, not 400', async () => {
  expectError(await api('POST', `/api/orgs/${orgA.id}/members`, { token: outsider.token, body: { role: 'admin' } }), 404, 'not_found');
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${spareA.user.id}`, { token: ownerB.token, body: { role: 7 } }), 404, 'not_found');
});

test('D1: staff with a bad body get 403, not 400', async () => {
  expectError(await api('POST', `/api/orgs/${orgA.id}/members`, { token: staffA.token, body: { role: 'admin' } }), 403, 'forbidden');
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${spareA.user.id}`, { token: staffA.token, body: {} }), 403, 'forbidden');
});

test('D1: staff naming a user who is not a member get 404, not 403', async () => {
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${outsider.user.id}`, { token: staffA.token, body: { role: 'owner' } }), 404, 'not_found');
  expectError(await api('DELETE', `/api/orgs/${orgA.id}/members/${MISSING_ID}`, { token: staffA.token }), 404, 'not_found');
});

test('D1: an owner naming a missing user with a bad body gets 404, not 400', async () => {
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${MISSING_ID}`, { token: ownerA.token, body: { role: 'admin' } }), 404, 'not_found');
});

test('D1: an owner with a bad body on a real member gets 400', async () => {
  expectError(await api('PATCH', `/api/orgs/${orgA.id}/members/${spareA.user.id}`, { token: ownerA.token, body: { role: 'admin' } }), 400, 'validation_error');
});

test('D1: a bad body that would also be a conflict gives 400, not 409', async () => {
  // ownerA is already a member (409 already_member), but the role is invalid (400).
  expectError(await api('POST', `/api/orgs/${orgA.id}/members`, { token: ownerA.token, body: { email: ownerA.email, role: 'admin' } }), 400, 'validation_error');
});

test('D1: staff trying to demote the last owner get 403, not 409', async () => {
  const o = await registerUser();
  const s = await registerUser();
  const org = await createOrg(o.token);
  await addMember(o.token, org.id, s.email, 'staff');
  expectError(await api('PATCH', `/api/orgs/${org.id}/members/${o.user.id}`, { token: s.token, body: { role: 'staff' } }), 403, 'forbidden');
  expectError(await api('DELETE', `/api/orgs/${org.id}/members/${o.user.id}`, { token: s.token }), 403, 'forbidden');
});

test('D1: an outsider naming an unknown email gets 404 for the org, not the email', async () => {
  // Both would be 404; the point is that it is not a 400 or 403.
  const res = await api('POST', `/api/orgs/${orgA.id}/members`, { token: outsider.token, body: { email: 'nobody-here@example.org', role: 'staff' } });
  expectError(res, 404, 'not_found');
});
