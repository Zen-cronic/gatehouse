// Adding team members: POST /api/orgs/{orgId}/teams/{teamId}/members
// (Addendum A rule 1, "Managing teams", A1, A15, A17, A18).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, membersPath, createTeam, addToTeam, addToTeamRaw, mustAddToTeam, orgWithStaff,
  assertTeamUser, teamMemberIds,
} from './_teams.mjs';

let owner;
let org;
let leadL;
let leadC;
let memberL;
let plain;
let outsider;
let R;
let L;
let C;
let G;
let S;
let foreignTeam;

// Tree: R > L > C > G, and R > S. leadL leads L, leadC leads C, memberL is a member of L.
before(async () => {
  const setup = await orgWithStaff(4, 'Distillery District Live');
  ({ owner, org } = setup);
  [leadL, leadC, memberL, plain] = setup.staff;
  outsider = await registerUser();
  R = await createTeam(owner.token, org.id, 'Toronto');
  L = await createTeam(owner.token, org.id, 'Music', R.id);
  C = await createTeam(owner.token, org.id, 'Jazz', L.id);
  G = await createTeam(owner.token, org.id, 'Bebop', C.id);
  S = await createTeam(owner.token, org.id, 'Sports', R.id);
  await mustAddToTeam(owner.token, org.id, L.id, leadL.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, C.id, leadC.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, L.id, memberL.user.id, 'member');
  const other = await registerUser();
  const otherOrg = await createOrg(other.token, { name: 'Ossington Sound' });
  foreignTeam = await createTeam(other.token, otherOrg.id, 'Elsewhere');
});

// A new org staff member who is in the given teams (added by the owner).
async function staffIn(...teams) {
  const person = await registerUser();
  const res = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(res.status, 201, brief(res));
  for (const t of teams) await mustAddToTeam(owner.token, org.id, t.id, person.user.id, 'member');
  return person;
}

test('owner adds staff in no team: 201 {team_id, user, role} (A15)', async () => {
  const person = await staffIn();
  const res = await addToTeam(owner.token, org.id, S.id, person.user.id, 'member');
  assert.equal(res.status, 201, brief(res));
  assert.deepEqual(Object.keys(res.body).sort(), ['role', 'team_id', 'user'], brief(res));
  assert.equal(res.body.team_id, S.id, brief(res));
  assert.equal(res.body.role, 'member', brief(res));
  await assertTeamUser(res, res.body.user, person, org.id, owner.token);
  assert.ok((await teamMemberIds(org.id, S.id, owner.token)).includes(person.user.id), brief(res));
});

test('owner adds a lead to any team, a root included', async () => {
  const person = await staffIn();
  const res = await addToTeam(owner.token, org.id, R.id, person.user.id, 'lead');
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.role, 'lead', brief(res));
});

test('rule 2: an owner can also join a team', async () => {
  const res = await addToTeam(owner.token, org.id, G.id, owner.user.id, 'lead');
  assert.equal(res.status, 201, brief(res));
  await assertTeamUser(res, res.body.user, owner, org.id, owner.token);
});

test('a user may belong to several teams with one role in each', async () => {
  const person = await staffIn(S);
  const res = await addToTeam(owner.token, org.id, G.id, person.user.id, 'lead');
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.role, 'lead', brief(res));
});

test('a role other than lead or member is 400 validation_error', async () => {
  const person = await staffIn();
  for (const role of ['owner', 'staff', 'admin', 'Lead', 'MEMBER', '', null, 1]) {
    expectError(await addToTeam(owner.token, org.id, S.id, person.user.id, role), 400, 'validation_error');
  }
  expectError(await addToTeamRaw(owner.token, org.id, S.id, { user_id: person.user.id }), 400, 'validation_error');
});

test('a missing or non-string user_id, or an unknown field, is 400 validation_error', async () => {
  const person = await staffIn();
  expectError(await addToTeamRaw(owner.token, org.id, S.id, { role: 'member' }), 400, 'validation_error');
  for (const id of [42, null, true, [person.user.id]]) {
    expectError(await addToTeamRaw(owner.token, org.id, S.id, { user_id: id, role: 'member' }), 400, 'validation_error');
  }
  expectError(
    await addToTeamRaw(owner.token, org.id, S.id, { user_id: person.user.id, role: 'member', team_id: L.id }),
    400, 'validation_error',
  );
});

test('rule 1: a user who is not an org member is 404 not_found', async () => {
  expectError(await addToTeam(owner.token, org.id, S.id, outsider.user.id, 'member'), 404, 'not_found');
  expectError(await addToTeam(owner.token, org.id, S.id, MISSING_ID, 'member'), 404, 'not_found');
});

test('adding someone already in the team is 409 already_member, whatever the role', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(owner.token, org.id, S.id, person.user.id, 'member'), 409, 'already_member');
  expectError(await addToTeam(owner.token, org.id, S.id, person.user.id, 'lead'), 409, 'already_member');
  expectError(await addToTeam(leadL.token, org.id, L.id, leadL.user.id, 'member'), 409, 'already_member');
});

test('A17: a lead adds a user who is already in a team of their subtree', async () => {
  const person = await staffIn(G);
  const res = await addToTeam(leadL.token, org.id, L.id, person.user.id, 'member');
  assert.equal(res.status, 201, brief(res));
  await assertTeamUser(res, res.body.user, person, org.id, owner.token);
});

test('A17: a lead adds a subtree user to a descendant team', async () => {
  const person = await staffIn(L);
  const res = await addToTeam(leadL.token, org.id, G.id, person.user.id, 'member');
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.team_id, G.id, brief(res));
});

test('a lead can add another lead', async () => {
  const person = await staffIn(C);
  const res = await addToTeam(leadL.token, org.id, G.id, person.user.id, 'lead');
  assert.equal(res.status, 201, brief(res));
  assert.equal(res.body.role, 'lead', brief(res));
  // The new lead of G can now create a team under it.
  const child = await api('POST', `/api/orgs/${org.id}/teams`, { token: person.token, body: { name: 'Hard Bop', parent_team_id: G.id } });
  assert.equal(child.status, 201, brief(child));
});

test("A18: a lead cannot add a user's first team: 403, and nothing is added", async () => {
  const person = await staffIn();
  expectError(await addToTeam(leadL.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
  expectError(await addToTeam(leadL.token, org.id, G.id, person.user.id, 'lead'), 403, 'forbidden');
  assert.ok(!(await teamMemberIds(org.id, L.id, owner.token)).includes(person.user.id), 'the user was not added');
});

test('A17: a lead cannot add a user who is only in a team outside their subtree: 403', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(leadL.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
});

test('A17: a lead of a child team cannot add a user who is only in the parent team: 403', async () => {
  const person = await staffIn(L);
  expectError(await addToTeam(leadC.token, org.id, C.id, person.user.id, 'member'), 403, 'forbidden');
});

test('a lead cannot add to the parent or a sibling of their team: 403', async () => {
  const person = await staffIn(G);
  expectError(await addToTeam(leadC.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
  expectError(await addToTeam(leadC.token, org.id, R.id, person.user.id, 'member'), 403, 'forbidden');
  expectError(await addToTeam(leadL.token, org.id, S.id, person.user.id, 'member'), 403, 'forbidden');
});

test('a team member who is not a lead cannot add: 403', async () => {
  const person = await staffIn(L);
  expectError(await addToTeam(memberL.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
  expectError(await addToTeam(memberL.token, org.id, C.id, person.user.id, 'member'), 403, 'forbidden');
});

test('plain staff cannot add: 403 forbidden', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(plain.token, org.id, S.id, plain.user.id, 'member'), 403, 'forbidden');
  expectError(await addToTeam(plain.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
});

test('a user who is not an org member gets 404; no token gets 401', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(outsider.token, org.id, S.id, person.user.id, 'member'), 404, 'not_found');
  expectError(await api('POST', membersPath(org.id, S.id), { body: { user_id: person.user.id, role: 'member' } }), 401, 'unauthenticated');
});

test("another org's team, or a team that does not exist, is 404 not_found", async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(owner.token, org.id, foreignTeam.id, person.user.id, 'member'), 404, 'not_found');
  expectError(await addToTeam(owner.token, org.id, MISSING_ID, person.user.id, 'member'), 404, 'not_found');
});

test('A1: plain staff with a bad body gets 403; a non-member gets 404', async () => {
  expectError(await addToTeamRaw(plain.token, org.id, S.id, { role: 'chief' }), 403, 'forbidden');
  expectError(await addToTeamRaw(outsider.token, org.id, S.id, { role: 'chief' }), 404, 'not_found');
});

test('A1: a target user who is not an org member is 404 before a lead\'s 403', async () => {
  expectError(await addToTeam(leadL.token, org.id, L.id, outsider.user.id, 'member'), 404, 'not_found');
});

test('A1, D1a: a well-formed user_id who is not an org member is 404 before a bad role', async () => {
  expectError(await addToTeam(owner.token, org.id, S.id, outsider.user.id, 'chief'), 404, 'not_found');
  expectError(await addToTeam(leadL.token, org.id, L.id, outsider.user.id, 'chief'), 404, 'not_found');
  expectError(await addToTeam(owner.token, org.id, S.id, MISSING_ID, 'chief'), 404, 'not_found');
});

test('A1, D1a: a user_id who is not an org member is 404 for every caller, before their own 403', async () => {
  expectError(await addToTeam(plain.token, org.id, S.id, outsider.user.id, 'member'), 404, 'not_found');
  expectError(await addToTeam(plain.token, org.id, S.id, outsider.user.id, 'chief'), 404, 'not_found');
  expectError(await addToTeam(memberL.token, org.id, L.id, outsider.user.id, 'member'), 404, 'not_found');
  expectError(await addToTeam(leadC.token, org.id, S.id, outsider.user.id, 'member'), 404, 'not_found');
});

test('A1, D1a: a malformed or missing user_id is still 400 for the owner', async () => {
  expectError(await addToTeamRaw(owner.token, org.id, S.id, { role: 'chief' }), 400, 'validation_error');
  expectError(await addToTeamRaw(owner.token, org.id, S.id, { user_id: 42, role: 'chief' }), 400, 'validation_error');
});

test('A1: plain staff adding a user who is an org member is still 403', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(plain.token, org.id, G.id, person.user.id, 'member'), 403, 'forbidden');
});

test('a lead cannot make themselves org owner: 403, and the role stays staff', async () => {
  const res = await api('PATCH', `/api/orgs/${org.id}/members/${leadL.user.id}`, { token: leadL.token, body: { role: 'owner' } });
  expectError(res, 403, 'forbidden');
  const list = await api('GET', `/api/orgs/${org.id}/members?limit=100`, { token: owner.token });
  assert.equal(list.status, 200, brief(list));
  const me = list.body.items.find((m) => m.user.id === leadL.user.id);
  assert.equal(me?.role, 'staff', brief(list));
});

test('A1: 400 comes before 409 already_member', async () => {
  const person = await staffIn(S);
  expectError(await addToTeam(owner.token, org.id, S.id, person.user.id, 'chief'), 400, 'validation_error');
});

test('A1: a lead outside the team gets 403 before 400 and before 409', async () => {
  const person = await staffIn(S);
  expectError(await addToTeamRaw(leadL.token, org.id, S.id, { role: 'chief' }), 403, 'forbidden');
  expectError(await addToTeam(leadL.token, org.id, S.id, person.user.id, 'member'), 403, 'forbidden');
});
