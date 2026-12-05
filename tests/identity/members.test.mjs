// Members: add (D15), role values, list, role change, removal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import { assertUser, assertList, MISSING_ID } from './_shared.mjs';

async function orgWithOwner() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  return { owner, org };
}

function memberPath(orgId, userId) {
  return `/api/orgs/${orgId}/members${userId ? `/${userId}` : ''}`;
}

test('members: an owner adds staff and gets 201 {user, role}', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  const res = await addMember(owner.token, org.id, other.email, 'staff');
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body).sort(), ['role', 'user']);
  assertUser(res.body.user, { email: other.email, name: other.name });
  assert.equal(res.body.user.id, other.user.id);
  assert.equal(res.body.role, 'staff');
});

test('members: an owner adds another owner', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  const res = await addMember(owner.token, org.id, other.email, 'owner');
  assert.equal(res.status, 201);
  assert.equal(res.body.role, 'owner');
  // The new owner can manage members.
  const third = await registerUser();
  assert.equal((await addMember(other.token, org.id, third.email, 'staff')).status, 201);
});

test('D4: adding a member matches the email in any letter case', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  const res = await addMember(owner.token, org.id, other.email.toUpperCase(), 'staff');
  assert.equal(res.status, 201);
  assert.equal(res.body.user.id, other.user.id);
});

test('D15: a role other than owner or staff returns 400 validation_error', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  for (const role of ['admin', 'attendee', 'Owner', 'STAFF', '', 1, null]) {
    expectError(await addMember(owner.token, org.id, other.email, role), 400, 'validation_error');
  }
});

test('D15: a missing role or email returns 400 validation_error', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  expectError(await api('POST', memberPath(org.id), { token: owner.token, body: { email: other.email } }), 400, 'validation_error');
  expectError(await api('POST', memberPath(org.id), { token: owner.token, body: { role: 'staff' } }), 400, 'validation_error');
});

test('members: an email with no user returns 404 not_found', async () => {
  const { owner, org } = await orgWithOwner();
  expectError(await addMember(owner.token, org.id, `${uniq('nobody')}@example.org`, 'staff'), 404, 'not_found');
});

test('D1a: a well-formed unknown email with a bad role returns 404 not_found', async () => {
  const { owner, org } = await orgWithOwner();
  expectError(await addMember(owner.token, org.id, `${uniq('nobody')}@example.org`, 'admin'), 404, 'not_found');
});

test('D1a: a malformed email with a bad role returns 400 validation_error', async () => {
  const { owner, org } = await orgWithOwner();
  expectError(await addMember(owner.token, org.id, 'not-an-email', 'admin'), 400, 'validation_error');
  expectError(await api('POST', memberPath(org.id), { token: owner.token, body: { role: 'admin' } }), 400, 'validation_error');
});

test('D1a: a registered user\'s email with a bad role returns 400 validation_error', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  expectError(await addMember(owner.token, org.id, other.email, 'admin'), 400, 'validation_error');
});

test('D15: staff adding an unknown email gets 403 first (role before lookup)', async () => {
  const { owner, org } = await orgWithOwner();
  const staff = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  expectError(await addMember(staff.token, org.id, `${uniq('nobody')}@example.org`, 'staff'), 403, 'forbidden');
});

test('members: adding someone already a member returns 409 already_member, whatever the role', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  assert.equal((await addMember(owner.token, org.id, other.email, 'staff')).status, 201);
  expectError(await addMember(owner.token, org.id, other.email, 'staff'), 409, 'already_member');
  expectError(await addMember(owner.token, org.id, other.email, 'owner'), 409, 'already_member');
  expectError(await addMember(owner.token, org.id, other.email.toUpperCase(), 'owner'), 409, 'already_member');
});

test('D15: adding yourself returns 409 already_member', async () => {
  const { owner, org } = await orgWithOwner();
  expectError(await addMember(owner.token, org.id, owner.email, 'staff'), 409, 'already_member');
  expectError(await addMember(owner.token, org.id, owner.email, 'owner'), 409, 'already_member');
});

test('members: already_member leaves the existing role unchanged', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  expectError(await addMember(owner.token, org.id, other.email, 'owner'), 409, 'already_member');
  const list = await api('GET', memberPath(org.id), { token: owner.token });
  assert.equal(list.body.items.find((m) => m.user.id === other.user.id).role, 'staff');
});

test('members: staff cannot add members (403 forbidden)', async () => {
  const { owner, org } = await orgWithOwner();
  const staff = await registerUser();
  const other = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  expectError(await addMember(staff.token, org.id, other.email, 'staff'), 403, 'forbidden');
});

test('members: staff can list members; items are {user, role}, oldest first', async () => {
  const { owner, org } = await orgWithOwner();
  const staff = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  const res = await api('GET', memberPath(org.id), { token: staff.token });
  assert.equal(res.status, 200);
  assertList(res.body);
  assert.equal(res.body.items.length, 2);
  assert.equal(res.body.next_cursor, null);
  for (const item of res.body.items) {
    assert.deepEqual(Object.keys(item).sort(), ['role', 'user']);
    assertUser(item.user);
  }
  assert.equal(res.body.items[0].user.id, owner.user.id);
  assert.equal(res.body.items[0].role, 'owner');
  assert.equal(res.body.items[1].user.id, staff.user.id);
  assert.equal(res.body.items[1].role, 'staff');
});

test('members: an owner promotes staff to owner with 200 {user, role}', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  const res = await api('PATCH', memberPath(org.id, other.user.id), { token: owner.token, body: { role: 'owner' } });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body).sort(), ['role', 'user']);
  assert.equal(res.body.user.id, other.user.id);
  assertUser(res.body.user);
  assert.equal(res.body.role, 'owner');
});

test('members: an owner demotes another owner to staff', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'owner');
  const res = await api('PATCH', memberPath(org.id, other.user.id), { token: owner.token, body: { role: 'staff' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.role, 'staff');
  // Demoted, they can no longer add members.
  const third = await registerUser();
  expectError(await addMember(other.token, org.id, third.email, 'staff'), 403, 'forbidden');
});

test('members: setting the same role again returns 200', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  const res = await api('PATCH', memberPath(org.id, other.user.id), { token: owner.token, body: { role: 'staff' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.role, 'staff');
});

test('members: PATCH with a bad or missing role returns 400 validation_error', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  for (const body of [{ role: 'admin' }, { role: '' }, { role: null }, {}]) {
    expectError(await api('PATCH', memberPath(org.id, other.user.id), { token: owner.token, body }), 400, 'validation_error');
  }
});

test('members: PATCH for a user who is not a member returns 404 not_found', async () => {
  const { owner, org } = await orgWithOwner();
  const stranger = await registerUser();
  expectError(await api('PATCH', memberPath(org.id, stranger.user.id), { token: owner.token, body: { role: 'owner' } }), 404, 'not_found');
  expectError(await api('PATCH', memberPath(org.id, MISSING_ID), { token: owner.token, body: { role: 'owner' } }), 404, 'not_found');
});

test('members: staff cannot change roles (403 forbidden)', async () => {
  const { owner, org } = await orgWithOwner();
  const staff = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  expectError(await api('PATCH', memberPath(org.id, staff.user.id), { token: staff.token, body: { role: 'owner' } }), 403, 'forbidden');
  expectError(await api('PATCH', memberPath(org.id, owner.user.id), { token: staff.token, body: { role: 'staff' } }), 403, 'forbidden');
});

test('members: an owner removes a member with 204 and no body', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  const res = await api('DELETE', memberPath(org.id, other.user.id), { token: owner.token });
  assert.equal(res.status, 204);
  assert.equal(res.text, '');
  const list = await api('GET', memberPath(org.id), { token: owner.token });
  assert.ok(!list.body.items.some((m) => m.user.id === other.user.id));
});

test('members: a removed member loses access (404) and can be added again', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  assert.equal((await api('DELETE', memberPath(org.id, other.user.id), { token: owner.token })).status, 204);
  expectError(await api('GET', `/api/orgs/${org.id}`, { token: other.token }), 404, 'not_found');
  expectError(await api('GET', memberPath(org.id), { token: other.token }), 404, 'not_found');
  assert.equal((await addMember(owner.token, org.id, other.email, 'owner')).status, 201);
});

test('members: DELETE for a user who is not a member returns 404 not_found', async () => {
  const { owner, org } = await orgWithOwner();
  const stranger = await registerUser();
  expectError(await api('DELETE', memberPath(org.id, stranger.user.id), { token: owner.token }), 404, 'not_found');
  expectError(await api('DELETE', memberPath(org.id, MISSING_ID), { token: owner.token }), 404, 'not_found');
});

test('members: a second DELETE of the same member returns 404 not_found', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'staff');
  assert.equal((await api('DELETE', memberPath(org.id, other.user.id), { token: owner.token })).status, 204);
  expectError(await api('DELETE', memberPath(org.id, other.user.id), { token: owner.token }), 404, 'not_found');
});

test('members: staff cannot remove members, including themselves (403 forbidden)', async () => {
  const { owner, org } = await orgWithOwner();
  const staff = await registerUser();
  await addMember(owner.token, org.id, staff.email, 'staff');
  expectError(await api('DELETE', memberPath(org.id, owner.user.id), { token: staff.token }), 403, 'forbidden');
  expectError(await api('DELETE', memberPath(org.id, staff.user.id), { token: staff.token }), 403, 'forbidden');
});

test('members: an owner can remove another owner while one remains', async () => {
  const { owner, org } = await orgWithOwner();
  const other = await registerUser();
  await addMember(owner.token, org.id, other.email, 'owner');
  assert.equal((await api('DELETE', memberPath(org.id, owner.user.id), { token: other.token })).status, 204);
  expectError(await api('GET', `/api/orgs/${org.id}`, { token: owner.token }), 404, 'not_found');
});
