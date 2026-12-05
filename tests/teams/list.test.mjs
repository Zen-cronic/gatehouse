// Listing teams and team members: GET /api/orgs/{orgId}/teams and
// GET /api/orgs/{orgId}/teams/{teamId}/members (Addendum A, A3, A15, D7, D8).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, teamsPath, membersPath, createTeam, mustAddToTeam, orgWithStaff, assertTeam,
  assertTeamUser, assertList, listAll,
} from './_teams.mjs';

let owner;
let org;
let plain;
let teamMember;
let lead;
let outsider;
let teams;
let otherOwner;
let otherOrg;
let otherTeam;
let people;

// Five teams in a known order; T1 has three members added in a known order.
before(async () => {
  const setup = await orgWithStaff(3, 'Roncesvalles Arts Club');
  ({ owner, org } = setup);
  [plain, teamMember, lead] = setup.staff;
  outsider = await registerUser();
  teams = [];
  teams.push(await createTeam(owner.token, org.id, 'Toronto'));
  teams.push(await createTeam(owner.token, org.id, 'Music', teams[0].id));
  teams.push(await createTeam(owner.token, org.id, 'Sports', teams[0].id));
  teams.push(await createTeam(owner.token, org.id, 'Jazz', teams[1].id));
  teams.push(await createTeam(owner.token, org.id, 'Ottawa'));
  people = [lead, teamMember];
  await mustAddToTeam(owner.token, org.id, teams[1].id, lead.user.id, 'lead');
  await mustAddToTeam(owner.token, org.id, teams[1].id, teamMember.user.id, 'member');
  const third = await registerUser();
  const added = await addMember(owner.token, org.id, third.email, 'staff');
  assert.equal(added.status, 201, brief(added));
  await mustAddToTeam(owner.token, org.id, teams[1].id, third.user.id, 'member');
  people.push(third);
  otherOwner = await registerUser();
  otherOrg = await createOrg(otherOwner.token, { name: 'Parkdale Players' });
  otherTeam = await createTeam(otherOwner.token, otherOrg.id, 'Elsewhere');
  await createTeam(otherOwner.token, otherOrg.id, 'Elsewhere Too');
  await mustAddToTeam(otherOwner.token, otherOrg.id, otherTeam.id, otherOwner.user.id, 'lead');
});

const list = (token, query = '') => api('GET', `${teamsPath(org.id)}${query}`, { token });
const listMembers = (token, teamId, query = '') => api('GET', `${membersPath(org.id, teamId)}${query}`, { token });

test('A3: staff in no team list every team, oldest first, with the team shape', async () => {
  const res = await list(plain.token);
  assertList(res);
  assert.deepEqual(res.body.items.map((t) => t.id), teams.map((t) => t.id), brief(res));
  assert.equal(res.body.next_cursor, null, brief(res));
  res.body.items.forEach((t, i) => assertTeam(res, t, { name: teams[i].name, parent_team_id: teams[i].parent_team_id }));
});

test('A3: owners, leads and team members see the same full list', async () => {
  for (const who of [owner, lead, teamMember]) {
    const res = await list(who.token);
    assertList(res);
    assert.deepEqual(res.body.items.map((t) => t.id), teams.map((t) => t.id), brief(res));
  }
});

test('an org with no teams lists an empty page', async () => {
  const fresh = await createOrg(otherOwner.token, { name: 'Empty Rooms Company' });
  const empty = await api('GET', teamsPath(fresh.id), { token: otherOwner.token });
  assertList(empty);
  assert.deepEqual(empty.body.items, [], brief(empty));
  assert.equal(empty.body.next_cursor, null, brief(empty));
});

test('pagination: limit=2 walks every team once, in creation order', async () => {
  const pages = [];
  let cursor = null;
  do {
    const res = await list(plain.token, `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assertList(res);
    pages.push(res.body.items.map((t) => t.id));
    cursor = res.body.next_cursor;
  } while (cursor !== null && pages.length < 10);
  assert.deepEqual(pages.map((p) => p.length), [2, 2, 1], 'page sizes');
  assert.deepEqual(pages.flat(), teams.map((t) => t.id), 'order');
});

test('D8: a limit over 100 is treated as 100', async () => {
  const res = await list(plain.token, '?limit=1000');
  assertList(res);
  assert.equal(res.body.items.length, teams.length, brief(res));
});

test('D8: a limit under 1 or not a whole number is 400 validation_error', async () => {
  for (const q of ['?limit=0', '?limit=-1', '?limit=1.5', '?limit=ten']) {
    expectError(await list(plain.token, q), 400, 'validation_error');
  }
});

test('D7: a cursor the server did not issue is 400 validation_error', async () => {
  expectError(await list(plain.token, '?cursor=not-a-cursor'), 400, 'validation_error');
  expectError(await list(plain.token, `?cursor=${teams[1].id}`), 400, 'validation_error');
});

test("D7: a cursor from another org's team list is 400 validation_error", async () => {
  const foreign = await api('GET', `${teamsPath(otherOrg.id)}?limit=1`, { token: otherOwner.token });
  assertList(foreign);
  assert.equal(typeof foreign.body.next_cursor, 'string', brief(foreign));
  expectError(await list(owner.token, `?limit=1&cursor=${encodeURIComponent(foreign.body.next_cursor)}`), 400, 'validation_error');
});

test('D7: a cursor from a team member list is 400 on the team list, and the other way round', async () => {
  const members = await listMembers(owner.token, teams[1].id, '?limit=1');
  assertList(members);
  assert.equal(typeof members.body.next_cursor, 'string', brief(members));
  expectError(await list(owner.token, `?limit=1&cursor=${encodeURIComponent(members.body.next_cursor)}`), 400, 'validation_error');
  const page = await list(owner.token, '?limit=1');
  assertList(page);
  expectError(await listMembers(owner.token, teams[1].id, `?limit=1&cursor=${encodeURIComponent(page.body.next_cursor)}`), 400, 'validation_error');
});

test('a non-member gets 404 on the team list; no token gets 401', async () => {
  expectError(await list(outsider.token), 404, 'not_found');
  expectError(await api('GET', teamsPath(org.id)), 401, 'unauthenticated');
});

test('A15: team members list {user, role} with the org members list user, oldest first', async () => {
  const res = await listMembers(plain.token, teams[1].id);
  assertList(res);
  assert.equal(res.body.next_cursor, null, brief(res));
  assert.deepEqual(res.body.items.map((m) => m.user.id), people.map((p) => p.user.id), brief(res));
  assert.deepEqual(res.body.items.map((m) => m.role), ['lead', 'member', 'member'], brief(res));
  for (const [i, m] of res.body.items.entries()) {
    assert.deepEqual(Object.keys(m).sort(), ['role', 'user'], brief(res));
    await assertTeamUser(res, m.user, people[i], org.id, owner.token);
  }
});

test('team members page with limit and cursor', async () => {
  const first = await listMembers(owner.token, teams[1].id, '?limit=2');
  assertList(first);
  assert.equal(first.body.items.length, 2, brief(first));
  assert.equal(typeof first.body.next_cursor, 'string', brief(first));
  const second = await listMembers(owner.token, teams[1].id, `?limit=2&cursor=${encodeURIComponent(first.body.next_cursor)}`);
  assertList(second);
  assert.deepEqual(second.body.items.map((m) => m.user.id), [people[2].user.id], brief(second));
  assert.equal(second.body.next_cursor, null, brief(second));
  expectError(await listMembers(owner.token, teams[1].id, '?limit=0'), 400, 'validation_error');
  expectError(await listMembers(owner.token, teams[1].id, '?cursor=not-a-cursor'), 400, 'validation_error');
});

test("D7: a cursor from one team's member list is 400 on another team's list", async () => {
  await mustAddToTeam(owner.token, org.id, teams[2].id, lead.user.id, 'member');
  const first = await listMembers(owner.token, teams[1].id, '?limit=1');
  assertList(first);
  expectError(await listMembers(owner.token, teams[2].id, `?limit=1&cursor=${encodeURIComponent(first.body.next_cursor)}`), 400, 'validation_error');
});

test('a team with no members lists an empty page', async () => {
  const res = await listMembers(teamMember.token, teams[4].id);
  assertList(res);
  assert.deepEqual(res.body.items, [], brief(res));
  assert.equal(res.body.next_cursor, null, brief(res));
});

test('a non-member gets 404 on a team member list; no token gets 401', async () => {
  expectError(await listMembers(outsider.token, teams[1].id), 404, 'not_found');
  expectError(await api('GET', membersPath(org.id, teams[1].id)), 401, 'unauthenticated');
});

test("another org's team, or a team that does not exist, is 404 not_found", async () => {
  expectError(await listMembers(owner.token, otherTeam.id), 404, 'not_found');
  expectError(await listMembers(owner.token, MISSING_ID), 404, 'not_found');
  // Its own owner cannot reach it through this org's path either.
  expectError(await api('GET', membersPath(org.id, otherTeam.id), { token: otherOwner.token }), 404, 'not_found');
});

test('the member list matches what listAll collects', async () => {
  const all = await listAll(membersPath(org.id, teams[1].id), plain.token);
  assert.deepEqual(all.map((m) => m.user.id), people.map((p) => p.user.id), 'all members');
});
