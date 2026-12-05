// Regression (D1a): on the two add-member routes, a well-formed name of a
// user who is not there is 404 even when another field of the body is
// invalid. A missing or malformed naming field is still 400, and the
// caller's own 401, 404 and 403 still come first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError, uniq } from '../helpers/api.mjs';
import { addMember, createOrg, registerUser } from '../helpers/fixtures.mjs';

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

async function setup() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const staff = await registerUser();
  assert.equal((await addMember(owner.token, org.id, staff.email, 'staff')).status, 201);
  const outsider = await registerUser();
  const created = await api('POST', `/api/orgs/${org.id}/teams`, { token: owner.token, body: { name: 'Box Office' } });
  assert.equal(created.status, 201, brief(created));
  return { owner, org, staff, outsider, team: created.body.team };
}

test('D1a, org members: an email with no user and an invalid role is 404', async () => {
  const { owner, org } = await setup();
  const path = `/api/orgs/${org.id}/members`;
  const nobody = `${uniq('nobody')}@example.org`;
  expectError(await api('POST', path, { token: owner.token, body: { email: nobody, role: 'chief' } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { email: nobody } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { email: nobody, role: 'staff', extra: 1 } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { email: nobody.toUpperCase(), role: 7 } }), 404, 'not_found');
});

test('D1a, org members: a missing or malformed email is still 400, and so is a bad role for a real user', async () => {
  const { owner, org, outsider } = await setup();
  const path = `/api/orgs/${org.id}/members`;
  expectError(await api('POST', path, { token: owner.token, body: { role: 'staff' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { email: 'not an address', role: 'staff' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { email: 42, role: 'chief' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: ['x'] }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { email: outsider.email, role: 'chief' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { email: outsider.email, role: 'staff', extra: 1 } }), 400, 'validation_error');
  // Nothing was added by the refused requests, and a valid request still works.
  const ok = await api('POST', path, { token: owner.token, body: { email: outsider.email, role: 'staff' } });
  assert.equal(ok.status, 201, brief(ok));
});

test('D1a, org members: the caller is still checked first', async () => {
  const { org, staff, outsider } = await setup();
  const path = `/api/orgs/${org.id}/members`;
  const nobody = `${uniq('nobody')}@example.org`;
  expectError(await api('POST', path, { body: { email: nobody, role: 'chief' } }), 401, 'unauthenticated');
  expectError(await api('POST', path, { token: staff.token, body: { email: nobody, role: 'chief' } }), 403, 'forbidden');
  expectError(await api('POST', path, { token: outsider.token, body: { email: nobody, role: 'chief' } }), 404, 'not_found');
});

test('D1a, team members: a user who is not an org member and an invalid role is 404', async () => {
  const { owner, org, outsider, team } = await setup();
  const path = `/api/orgs/${org.id}/teams/${team.id}/members`;
  expectError(await api('POST', path, { token: owner.token, body: { user_id: outsider.user.id, role: 'chief' } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: UNKNOWN_ID, role: 'chief' } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: outsider.user.id } }), 404, 'not_found');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: outsider.user.id, role: 'member', extra: 1 } }), 404, 'not_found');
});

test('D1a, team members: a missing or malformed user_id is still 400, and so is a bad role for an org member', async () => {
  const { owner, org, staff, team } = await setup();
  const path = `/api/orgs/${org.id}/teams/${team.id}/members`;
  expectError(await api('POST', path, { token: owner.token, body: { role: 'member' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: 'not-an-id', role: 'member' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: 42, role: 'chief' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: staff.user.id, role: 'chief' } }), 400, 'validation_error');
  expectError(await api('POST', path, { token: owner.token, body: { user_id: staff.user.id, role: 'member', extra: 1 } }), 400, 'validation_error');
  const ok = await api('POST', path, { token: owner.token, body: { user_id: staff.user.id, role: 'member' } });
  assert.equal(ok.status, 201, brief(ok));
});

test('A1, D1a, team members: a user who is not an org member is 404 for every caller; otherwise the caller is checked before the body', async () => {
  const { owner, org, staff, outsider, team } = await setup();
  const path = `/api/orgs/${org.id}/teams/${team.id}/members`;
  const second = await registerUser();
  assert.equal((await addMember(owner.token, org.id, second.email, 'staff')).status, 201);
  expectError(await api('POST', path, { body: { user_id: UNKNOWN_ID, role: 'chief' } }), 401, 'unauthenticated');
  // A caller who is not in the org never gets past the org check.
  expectError(await api('POST', path, { token: outsider.token, body: { user_id: second.user.id, role: 'member' } }), 404, 'not_found');
  // Plain staff: 404 for a target who is not an org member, 403 otherwise, whatever else the body holds.
  expectError(await api('POST', path, { token: staff.token, body: { user_id: UNKNOWN_ID, role: 'member' } }), 404, 'not_found');
  expectError(await api('POST', path, { token: staff.token, body: { user_id: outsider.user.id, role: 'chief' } }), 404, 'not_found');
  expectError(await api('POST', path, { token: staff.token, body: { user_id: second.user.id, role: 'member' } }), 403, 'forbidden');
  expectError(await api('POST', path, { token: staff.token, body: { user_id: second.user.id, role: 'chief' } }), 403, 'forbidden');
  expectError(await api('POST', path, { token: staff.token, body: { role: 'chief' } }), 403, 'forbidden');
  expectError(await api('POST', path, { token: staff.token, body: { user_id: 'not-an-id' } }), 403, 'forbidden');
  expectError(await api('POST', path, { token: staff.token, body: '{"user_id": ' }), 403, 'forbidden');
  // Nothing was added along the way.
  const list = await api('GET', `${path}?limit=100`, { token: owner.token });
  assert.equal(list.body.items.length, 0);
});
