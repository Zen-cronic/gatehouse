// Renaming and moving teams: PATCH /api/orgs/{orgId}/teams/{teamId} is for org owners only
// (Addendum A route table, A1, A2, A4, A15).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, teamsPath, createTeam, patchTeam, mustAddToTeam, orgWithStaff, assertTeam, teamTree, listAll,
} from './_teams.mjs';

let owner;
let org;
let leadP;
let leadT;
let memberT;
let plain;
let outsider;
let P;
let T;
let other;
let foreignTeam;
let foreignOwner;

// Tree: P > T, and a root `other`. leadP leads P, leadT leads T, memberT is a member of T.
before(async () => {
  const setup = await orgWithStaff(4, 'Cabbagetown Chorus');
  ({ owner, org } = setup);
  [leadP, leadT, memberT, plain] = setup.staff;
  outsider = await registerUser();
  P = await createTeam(owner.token, org.id, 'Toronto');
  T = await createTeam(owner.token, org.id, 'Music', P.id);
  other = await createTeam(owner.token, org.id, 'Ottawa');
  await mustAddToTeam(owner.token, org.id, P.id, leadP.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, T.id, leadT.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, T.id, memberT.user.id, 'member');
  foreignOwner = await registerUser();
  const otherOrg = await createOrg(foreignOwner.token, { name: 'Yorkville Quartet' });
  foreignTeam = await createTeam(foreignOwner.token, otherOrg.id, 'Elsewhere');
});

async function nameOf(teamId) {
  const all = await listAll(teamsPath(org.id), owner.token);
  return all.find((t) => t.id === teamId)?.name;
}

test('owner renames a team: 200 {team}, and the parent is unchanged (A15)', async () => {
  const team = await createTeam(owner.token, org.id, 'Draft Name', P.id);
  const res = await patchTeam(owner.token, org.id, team.id, { name: 'Final Name' });
  assert.equal(res.status, 200, brief(res));
  assert.deepEqual(Object.keys(res.body).sort(), ['team'], brief(res));
  assertTeam(res, res.body.team, { name: 'Final Name', parent_team_id: P.id });
  assert.equal(res.body.team.id, team.id, brief(res));
  assert.equal(res.body.team.created_at, team.created_at, brief(res));
  assert.equal(await nameOf(team.id), 'Final Name', 'the list shows the new name');
});

test('owner renames and moves in one PATCH', async () => {
  const team = await createTeam(owner.token, org.id, 'Mover', P.id);
  const res = await patchTeam(owner.token, org.id, team.id, { name: 'Moved', parent_team_id: other.id });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { name: 'Moved', parent_team_id: other.id });
});

test('a move alone keeps the name', async () => {
  const team = await createTeam(owner.token, org.id, 'Keeper', P.id);
  const res = await patchTeam(owner.token, org.id, team.id, { parent_team_id: other.id });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { name: 'Keeper', parent_team_id: other.id });
});

test('A2: a renamed name is trimmed', async () => {
  const team = await createTeam(owner.token, org.id, 'Untrimmed');
  const res = await patchTeam(owner.token, org.id, team.id, { name: '  Trimmed  ' });
  assert.equal(res.status, 200, brief(res));
  assertTeam(res, res.body.team, { name: 'Trimmed' });
});

test('A2: an empty, blank, too long or non-string name is 400, and nothing changes', async () => {
  for (const name of ['', '   ', 'N'.repeat(201), 7, null, ['Music']]) {
    expectError(await patchTeam(owner.token, org.id, T.id, { name }), 400, 'validation_error');
  }
  assert.equal(await nameOf(T.id), 'Music', 'name unchanged');
});

test('D2: unknown fields are 400 validation_error', async () => {
  expectError(await patchTeam(owner.token, org.id, T.id, { name: 'Music', id: MISSING_ID }), 400, 'validation_error');
  expectError(await patchTeam(owner.token, org.id, T.id, { org_id: org.id }), 400, 'validation_error');
});

test('a parent_team_id that is not a string or null is 400 validation_error', async () => {
  for (const parent of [5, true, [P.id], { id: P.id }]) {
    expectError(await patchTeam(owner.token, org.id, T.id, { parent_team_id: parent }), 400, 'validation_error');
  }
});

test('plain staff cannot rename or move: 403 forbidden', async () => {
  expectError(await patchTeam(plain.token, org.id, T.id, { name: 'Hijacked' }), 403, 'forbidden');
  expectError(await patchTeam(plain.token, org.id, T.id, { parent_team_id: null }), 403, 'forbidden');
});

test('the lead of the team cannot rename or move it: 403 forbidden', async () => {
  expectError(await patchTeam(leadT.token, org.id, T.id, { name: 'Hijacked' }), 403, 'forbidden');
  expectError(await patchTeam(leadT.token, org.id, T.id, { parent_team_id: other.id }), 403, 'forbidden');
});

test('the lead of the parent team cannot rename or move a child: 403 forbidden', async () => {
  expectError(await patchTeam(leadP.token, org.id, T.id, { name: 'Hijacked' }), 403, 'forbidden');
  expectError(await patchTeam(leadP.token, org.id, T.id, { parent_team_id: null }), 403, 'forbidden');
  expectError(await patchTeam(leadP.token, org.id, P.id, { name: 'Hijacked' }), 403, 'forbidden');
});

test('a team member cannot rename: 403 forbidden', async () => {
  expectError(await patchTeam(memberT.token, org.id, T.id, { name: 'Hijacked' }), 403, 'forbidden');
});

test('after the refused attempts the team is unchanged', async () => {
  const tree = await teamTree(org.id, owner.token);
  assert.equal(tree.get(T.id), P.id, 'parent unchanged');
  assert.equal(await nameOf(T.id), 'Music', 'name unchanged');
});

test('D1: 403 comes before 400, team_cycle included', async () => {
  expectError(await patchTeam(plain.token, org.id, T.id, {}), 403, 'forbidden');
  expectError(await patchTeam(leadT.token, org.id, T.id, { name: '' }), 403, 'forbidden');
  expectError(await patchTeam(leadP.token, org.id, P.id, { parent_team_id: P.id }), 403, 'forbidden');
});

test('a non-member gets 404, also with a bad body; no token gets 401', async () => {
  expectError(await patchTeam(outsider.token, org.id, T.id, { name: 'Hijacked' }), 404, 'not_found');
  expectError(await patchTeam(outsider.token, org.id, T.id, {}), 404, 'not_found');
  expectError(await api('PATCH', teamsPath(org.id, T.id), { body: { name: 'Hijacked' } }), 401, 'unauthenticated');
});

test("another org's team, or a team that does not exist, is 404 not_found", async () => {
  expectError(await patchTeam(owner.token, org.id, foreignTeam.id, { name: 'Hijacked' }), 404, 'not_found');
  expectError(await patchTeam(owner.token, org.id, MISSING_ID, { name: 'Ghost' }), 404, 'not_found');
  expectError(await patchTeam(foreignOwner.token, org.id, T.id, { name: 'Hijacked' }), 404, 'not_found');
});
