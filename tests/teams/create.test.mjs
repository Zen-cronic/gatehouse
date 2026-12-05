// Creating teams: POST /api/orgs/{orgId}/teams (Addendum A "Managing teams", A1, A2, A15, A16).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, teamsPath, createTeam, createTeamRaw, mustAddToTeam, orgWithStaff, assertTeam,
} from './_teams.mjs';

let owner;
let org;
let lead;
let member;
let plain;
let outsider;
let root;
let mid;
let deep;
let sibling;
let foreignTeam;

// Tree: root > mid > deep, and root > sibling. `lead` leads mid; `member` is a member of mid.
before(async () => {
  const setup = await orgWithStaff(3, 'Bloor Street Players');
  ({ owner, org } = setup);
  [lead, member, plain] = setup.staff;
  outsider = await registerUser();
  root = await createTeam(owner.token, org.id, 'Toronto');
  mid = await createTeam(owner.token, org.id, 'Music', root.id);
  deep = await createTeam(owner.token, org.id, 'Jazz', mid.id);
  sibling = await createTeam(owner.token, org.id, 'Sports', root.id);
  await mustAddToTeam(owner.token, org.id, mid.id, lead.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, mid.id, member.user.id, 'member');
  const other = await registerUser();
  const otherOrg = await createOrg(other.token, { name: 'Danforth Music Hall' });
  foreignTeam = await createTeam(other.token, otherOrg.id, 'Montreal');
});

test('owner creates a root team: 201 {team} with parent_team_id null (A15)', async () => {
  const res = await createTeamRaw(owner.token, org.id, { name: 'Ottawa' });
  assert.equal(res.status, 201, brief(res));
  assert.deepEqual(Object.keys(res.body).sort(), ['team'], brief(res));
  assertTeam(res, res.body.team, { name: 'Ottawa', parent_team_id: null });
});

test('owner creates a child team: parent_team_id is the parent', async () => {
  const res = await createTeamRaw(owner.token, org.id, { name: 'Theatre', parent_team_id: root.id });
  assert.equal(res.status, 201, brief(res));
  assertTeam(res, res.body.team, { name: 'Theatre', parent_team_id: root.id });
});

test('A2: team names are not unique', async () => {
  const a = await createTeamRaw(owner.token, org.id, { name: 'Box Office' });
  const b = await createTeamRaw(owner.token, org.id, { name: 'Box Office' });
  assert.equal(a.status, 201, brief(a));
  assert.equal(b.status, 201, brief(b));
  assert.notEqual(a.body.team.id, b.body.team.id, brief(b));
});

test('A2: the name is trimmed and may be 200 characters', async () => {
  const res = await createTeamRaw(owner.token, org.id, { name: '  Front of House  ' });
  assert.equal(res.status, 201, brief(res));
  assertTeam(res, res.body.team, { name: 'Front of House' });
  const long = 'N'.repeat(200);
  const res2 = await createTeamRaw(owner.token, org.id, { name: long });
  assert.equal(res2.status, 201, brief(res2));
  assertTeam(res2, res2.body.team, { name: long });
});

test('a lead creates a child under the team they lead', async () => {
  const res = await createTeamRaw(lead.token, org.id, { name: 'Brass', parent_team_id: mid.id });
  assert.equal(res.status, 201, brief(res));
  assertTeam(res, res.body.team, { name: 'Brass', parent_team_id: mid.id });
});

test('a lead creates a child under a descendant of their team', async () => {
  const res = await createTeamRaw(lead.token, org.id, { name: 'Bebop', parent_team_id: deep.id });
  assert.equal(res.status, 201, brief(res));
  assertTeam(res, res.body.team, { name: 'Bebop', parent_team_id: deep.id });
});

test('A16: a lead cannot create a root team: 403 forbidden', async () => {
  expectError(await createTeamRaw(lead.token, org.id, { name: 'Vancouver' }), 403, 'forbidden');
});

test('A16: a lead cannot create a child under a sibling team: 403 forbidden', async () => {
  expectError(await createTeamRaw(lead.token, org.id, { name: 'Hockey', parent_team_id: sibling.id }), 403, 'forbidden');
});

test('A16: a lead cannot create a child under the parent of their team: 403 forbidden', async () => {
  expectError(await createTeamRaw(lead.token, org.id, { name: 'Dance', parent_team_id: root.id }), 403, 'forbidden');
});

test('a team member (not lead) cannot create a child under their own team: 403', async () => {
  expectError(await createTeamRaw(member.token, org.id, { name: 'Strings', parent_team_id: mid.id }), 403, 'forbidden');
});

test('plain staff cannot create a root or a child team: 403 forbidden', async () => {
  expectError(await createTeamRaw(plain.token, org.id, { name: 'Calgary' }), 403, 'forbidden');
  expectError(await createTeamRaw(plain.token, org.id, { name: 'Percussion', parent_team_id: mid.id }), 403, 'forbidden');
});

test('A1: plain staff with a bad body gets 403 before 400', async () => {
  expectError(await createTeamRaw(plain.token, org.id, {}), 403, 'forbidden');
  expectError(await createTeamRaw(plain.token, org.id, { name: 'X', colour: 'red' }), 403, 'forbidden');
});

test('a user who is not an org member gets 404 not_found', async () => {
  expectError(await createTeamRaw(outsider.token, org.id, { name: 'Halifax' }), 404, 'not_found');
});

test('A1: a non-member with a bad body gets 404 before 400', async () => {
  expectError(await createTeamRaw(outsider.token, org.id, {}), 404, 'not_found');
});

test('an org that does not exist is 404 not_found', async () => {
  expectError(await createTeamRaw(owner.token, MISSING_ID, { name: 'Ghost' }), 404, 'not_found');
});

test('no token is 401 unauthenticated', async () => {
  expectError(await api('POST', teamsPath(org.id), { body: { name: 'Anyone' } }), 401, 'unauthenticated');
});

test("a parent from another org is 404 not_found for the owner", async () => {
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Laval', parent_team_id: foreignTeam.id }), 404, 'not_found');
});

test("a parent from another org is 404, not 403, for a lead", async () => {
  expectError(await createTeamRaw(lead.token, org.id, { name: 'Laval', parent_team_id: foreignTeam.id }), 404, 'not_found');
});

test('a parent that does not exist is 404 not_found', async () => {
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Nowhere', parent_team_id: MISSING_ID }), 404, 'not_found');
});

test('A2: a missing, empty, blank, too long or non-string name is 400 validation_error', async () => {
  const bodies = [
    {},
    { parent_team_id: root.id },
    { name: '' },
    { name: '   ' },
    { name: 'N'.repeat(201) },
    { name: 42 },
    { name: null },
    { name: ['Music'] },
  ];
  for (const body of bodies) {
    expectError(await createTeamRaw(owner.token, org.id, body), 400, 'validation_error');
  }
});

test('a parent_team_id that is not a string is 400 validation_error', async () => {
  for (const parent of [42, true, { id: root.id }, [root.id]]) {
    expectError(await createTeamRaw(owner.token, org.id, { name: 'Odd', parent_team_id: parent }), 400, 'validation_error');
  }
});

test('D2: unknown fields are 400 validation_error', async () => {
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Choir', id: MISSING_ID }), 400, 'validation_error');
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Choir', org_id: org.id }), 400, 'validation_error');
  expectError(await createTeamRaw(owner.token, org.id, { name: 'Choir', created_at: '2026-12-05T13:00:00Z' }), 400, 'validation_error');
});

test('D6: a body that is not a JSON object is 400 validation_error', async () => {
  expectError(await createTeamRaw(owner.token, org.id, '{"name":'), 400, 'validation_error');
  expectError(await createTeamRaw(owner.token, org.id, '["Choir"]'), 400, 'validation_error');
});

test('a lead with a bad body under their own team gets 400 validation_error', async () => {
  expectError(await createTeamRaw(lead.token, org.id, { parent_team_id: mid.id }), 400, 'validation_error');
});

test('a failed create leaves no team behind', async () => {
  const before = await api('GET', `${teamsPath(org.id)}?limit=100`, { token: owner.token });
  assert.equal(before.status, 200, brief(before));
  await createTeamRaw(lead.token, org.id, { name: 'Should Not Exist' });
  await createTeamRaw(owner.token, org.id, { name: 'Should Not Exist', parent_team_id: foreignTeam.id });
  const after = await api('GET', `${teamsPath(org.id)}?limit=100`, { token: owner.token });
  assert.equal(after.status, 200, brief(after));
  assert.ok(!after.body.items.some((t) => t.name === 'Should Not Exist'), brief(after));
});
