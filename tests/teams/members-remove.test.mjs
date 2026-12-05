// Removing team members: DELETE /api/orgs/{orgId}/teams/{teamId}/members/{userId}
// (Addendum A "Managing teams", A1, A18), and leaving the org.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, membersPath, createTeam, addToTeam, mustAddToTeam, removeFromTeam, orgWithStaff,
  teamMemberIds,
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
let foreignOwner;

// Tree: R > L > C > G, and R > S. leadL leads L and is a member of S; leadC leads C only.
before(async () => {
  const setup = await orgWithStaff(4, 'Junction Triangle Hall');
  ({ owner, org } = setup);
  [leadL, leadC, memberL, plain] = setup.staff;
  outsider = await registerUser();
  R = await createTeam(owner.token, org.id, 'Toronto');
  L = await createTeam(owner.token, org.id, 'Music', R.id);
  C = await createTeam(owner.token, org.id, 'Jazz', L.id);
  G = await createTeam(owner.token, org.id, 'Bebop', C.id);
  S = await createTeam(owner.token, org.id, 'Sports', R.id);
  await mustAddToTeam(owner.token, org.id, L.id, leadL.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, S.id, leadL.user.id, 'member');
  await mustAddToTeam(owner.token, org.id, C.id, leadC.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, L.id, memberL.user.id, 'member');
  foreignOwner = await registerUser();
  const otherOrg = await createOrg(foreignOwner.token, { name: 'Leslieville Stage' });
  foreignTeam = await createTeam(foreignOwner.token, otherOrg.id, 'Elsewhere');
});

async function staffIn(teams, role = 'member') {
  const person = await registerUser();
  const res = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(res.status, 201, brief(res));
  for (const t of teams) await mustAddToTeam(owner.token, org.id, t.id, person.user.id, role);
  return person;
}

async function inTeam(team, person) {
  return (await teamMemberIds(org.id, team.id, owner.token)).includes(person.user.id);
}

test('owner removes a member: 204 with no body, and the member is gone', async () => {
  const person = await staffIn([S, G]);
  const res = await removeFromTeam(owner.token, org.id, S.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
  assert.equal(res.text, '', brief(res));
  assert.equal(await inTeam(S, person), false, 'removed from S');
  assert.equal(await inTeam(G, person), true, 'still in G');
});

test("owner removes a user's last team: 204", async () => {
  const person = await staffIn([S]);
  const res = await removeFromTeam(owner.token, org.id, S.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
  assert.equal(await inTeam(S, person), false, 'removed');
});

test('removing a user who is not in the team is 404 not_found', async () => {
  const person = await staffIn([G]);
  expectError(await removeFromTeam(owner.token, org.id, S.id, person.user.id), 404, 'not_found');
  expectError(await removeFromTeam(owner.token, org.id, S.id, outsider.user.id), 404, 'not_found');
  expectError(await removeFromTeam(owner.token, org.id, S.id, MISSING_ID), 404, 'not_found');
});

test('removing twice: the second is 404 not_found', async () => {
  const person = await staffIn([S, G]);
  const first = await removeFromTeam(owner.token, org.id, S.id, person.user.id);
  assert.equal(first.status, 204, brief(first));
  expectError(await removeFromTeam(owner.token, org.id, S.id, person.user.id), 404, 'not_found');
});

test('a lead removes a member from a team in their subtree when the user has another team', async () => {
  const person = await staffIn([L, G]);
  const res = await removeFromTeam(leadL.token, org.id, G.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
  assert.equal(await inTeam(G, person), false, 'removed from G');
});

test('A18: the other team that keeps the user may be outside the lead\'s subtree', async () => {
  const person = await staffIn([C, S]);
  const res = await removeFromTeam(leadL.token, org.id, C.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
});

test('a lead removes another lead from their subtree', async () => {
  const person = await staffIn([C, G], 'lead');
  const res = await removeFromTeam(leadL.token, org.id, C.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
});

test("A18: a lead removing a user's last team gets 403, and the user stays", async () => {
  const person = await staffIn([G]);
  expectError(await removeFromTeam(leadL.token, org.id, G.id, person.user.id), 403, 'forbidden');
  expectError(await removeFromTeam(leadC.token, org.id, G.id, person.user.id), 403, 'forbidden');
  assert.equal(await inTeam(G, person), true, 'still in G');
});

test("A18: a lead removing their own last team gets 403", async () => {
  expectError(await removeFromTeam(leadC.token, org.id, C.id, leadC.user.id), 403, 'forbidden');
  assert.equal(await inTeam(C, leadC), true, 'leadC is still in C');
});

test('a lead may remove themselves when they keep another team', async () => {
  const person = await staffIn([G, S]);
  const promoted = await addToTeam(owner.token, org.id, C.id, person.user.id, 'lead');
  assert.equal(promoted.status, 201, brief(promoted));
  const res = await removeFromTeam(person.token, org.id, C.id, person.user.id);
  assert.equal(res.status, 204, brief(res));
});

test('a lead cannot remove from the parent or a sibling of their team: 403', async () => {
  const person = await staffIn([L, S, G]);
  expectError(await removeFromTeam(leadC.token, org.id, L.id, person.user.id), 403, 'forbidden');
  expectError(await removeFromTeam(leadL.token, org.id, S.id, person.user.id), 403, 'forbidden');
  assert.equal(await inTeam(L, person), true, 'still in L');
  assert.equal(await inTeam(S, person), true, 'still in S');
});

test('A1: a lead removing someone who is not in a team outside their subtree gets 404 before 403', async () => {
  const person = await staffIn([G]);
  expectError(await removeFromTeam(leadC.token, org.id, S.id, person.user.id), 404, 'not_found');
});

test('a team member who is not a lead, and plain staff, get 403', async () => {
  const person = await staffIn([L, G]);
  expectError(await removeFromTeam(memberL.token, org.id, G.id, person.user.id), 403, 'forbidden');
  expectError(await removeFromTeam(plain.token, org.id, G.id, person.user.id), 403, 'forbidden');
  assert.equal(await inTeam(G, person), true, 'still in G');
});

test('a non-member gets 404; no token gets 401', async () => {
  const person = await staffIn([L, G]);
  expectError(await removeFromTeam(outsider.token, org.id, G.id, person.user.id), 404, 'not_found');
  expectError(await api('DELETE', membersPath(org.id, G.id, person.user.id)), 401, 'unauthenticated');
});

test("another org's team is 404 not_found, also for its own owner through this org's path", async () => {
  expectError(await removeFromTeam(owner.token, org.id, foreignTeam.id, foreignOwner.user.id), 404, 'not_found');
  expectError(await removeFromTeam(foreignOwner.token, org.id, G.id, leadL.user.id), 404, 'not_found');
});

test('removing a user from the org removes them from all its teams', async () => {
  const person = await staffIn([S, G]);
  const res = await api('DELETE', `/api/orgs/${org.id}/members/${person.user.id}`, { token: owner.token });
  assert.equal(res.status, 204, brief(res));
  assert.equal(await inTeam(S, person), false, 'gone from S');
  assert.equal(await inTeam(G, person), false, 'gone from G');
  // Back in the org, they are in no team: a lead cannot add them (first team).
  const back = await addMember(owner.token, org.id, person.email, 'staff');
  assert.equal(back.status, 201, brief(back));
  assert.equal(await inTeam(G, person), false, 'not back in G');
  expectError(await addToTeam(leadL.token, org.id, L.id, person.user.id, 'member'), 403, 'forbidden');
});

test('A18: last team is counted per org: a team in another org does not count', async () => {
  const person = await staffIn([G]);
  const elsewhere = await registerUser();
  const otherOrg = await createOrg(elsewhere.token, { name: 'Riverdale Recital Hall' });
  const added = await addMember(elsewhere.token, otherOrg.id, person.email, 'staff');
  assert.equal(added.status, 201, brief(added));
  const otherTeam = await createTeam(elsewhere.token, otherOrg.id, 'Strings');
  await mustAddToTeam(elsewhere.token, otherOrg.id, otherTeam.id, person.user.id, 'member');
  expectError(await removeFromTeam(leadL.token, org.id, G.id, person.user.id), 403, 'forbidden');
  assert.equal(await inTeam(G, person), true, 'still in G');
});
