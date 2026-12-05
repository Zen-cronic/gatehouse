// Helpers used only by the team route tests (Addendum A, DECISIONS.md A1 to A19).
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember } from '../helpers/fixtures.mjs';

export const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const MISSING_ID = '6f1c2d3e-4b5a-4c6d-8e7f-0123456789ab';

export const teamsPath = (orgId, teamId) => `/api/orgs/${orgId}/teams${teamId ? `/${teamId}` : ''}`;
export const membersPath = (orgId, teamId, userId) =>
  `${teamsPath(orgId, teamId)}/members${userId ? `/${userId}` : ''}`;

export function createTeamRaw(token, orgId, body) {
  return api('POST', teamsPath(orgId), { token, body });
}

// Creates a team and returns it, or throws with the response brief.
export async function createTeam(token, orgId, name, parentTeamId) {
  const body = { name };
  if (parentTeamId !== undefined) body.parent_team_id = parentTeamId;
  const res = await createTeamRaw(token, orgId, body);
  if (res.status !== 201) throw new Error(`createTeam failed: ${brief(res)}`);
  return res.body.team;
}

export function patchTeam(token, orgId, teamId, body) {
  return api('PATCH', teamsPath(orgId, teamId), { token, body });
}

export function deleteTeam(token, orgId, teamId) {
  return api('DELETE', teamsPath(orgId, teamId), { token });
}

export function addToTeamRaw(token, orgId, teamId, body) {
  return api('POST', membersPath(orgId, teamId), { token, body });
}

export function addToTeam(token, orgId, teamId, userId, role = 'member') {
  return addToTeamRaw(token, orgId, teamId, { user_id: userId, role });
}

// Adds a team member and throws unless the answer is 201.
export async function mustAddToTeam(token, orgId, teamId, userId, role = 'member') {
  const res = await addToTeam(token, orgId, teamId, userId, role);
  if (res.status !== 201) throw new Error(`addToTeam failed: ${brief(res)}`);
  return res.body;
}

export function removeFromTeam(token, orgId, teamId, userId) {
  return api('DELETE', membersPath(orgId, teamId, userId), { token });
}

// An org with its owner and `staff` registered users who are org staff.
export async function orgWithStaff(staff = 0, orgName = 'Lakeshore Arts Collective') {
  const owner = await registerUser();
  const org = await createOrg(owner.token, { name: orgName });
  const people = [];
  for (let i = 0; i < staff; i += 1) {
    const person = await registerUser();
    const res = await addMember(owner.token, org.id, person.email, 'staff');
    if (res.status !== 201) throw new Error(`addMember failed: ${brief(res)}`);
    people.push(person);
  }
  return { owner, org, staff: people };
}

// A15: team is exactly {id, name, parent_team_id, created_at}.
export function assertTeam(res, team, { name, parent_team_id } = {}) {
  const b = brief(res);
  assert.ok(team && typeof team === 'object', `team is an object: ${b}`);
  assert.deepEqual(Object.keys(team).sort(), ['created_at', 'id', 'name', 'parent_team_id'], `team keys: ${b}`);
  assert.equal(typeof team.id, 'string', `team id: ${b}`);
  assert.match(team.created_at, TIMESTAMP, `team created_at: ${b}`);
  if (name !== undefined) assert.equal(team.name, name, `team name: ${b}`);
  if (parent_team_id !== undefined) assert.equal(team.parent_team_id, parent_team_id, `team parent: ${b}`);
}

// A15: a team member's user has id, email and name, and equals the user object the
// org members list returns for that user.
export async function assertTeamUser(res, user, person, orgId, token) {
  const b = brief(res);
  assert.ok(user && typeof user === 'object', `user is an object: ${b}`);
  for (const key of ['id', 'email', 'name']) assert.ok(key in user, `team member user has ${key}: ${b}`);
  assert.equal(user.id, person.user.id, `user id: ${b}`);
  assert.equal(user.email, person.email, `user email: ${b}`);
  assert.equal(user.name, person.name, `user name: ${b}`);
  const members = await listAll(`/api/orgs/${orgId}/members`, token);
  const inOrg = members.find((m) => m.user.id === person.user.id);
  assert.ok(inOrg, `the user is in the org members list: ${b}`);
  assert.deepEqual(user, inOrg.user, `team member user equals the org members list user: ${b}`);
}

export function assertList(res) {
  const b = brief(res);
  assert.equal(res.status, 200, b);
  assert.ok(res.body && Array.isArray(res.body.items), `items is an array: ${b}`);
  assert.ok(res.body.next_cursor === null || typeof res.body.next_cursor === 'string', `next_cursor: ${b}`);
}

// Follows next_cursor to the end and returns every item.
export async function listAll(path, token) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 100; page += 1) {
    const res = await api('GET', `${path}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    assertList(res);
    items.push(...res.body.items);
    if (res.body.next_cursor === null) return items;
    cursor = res.body.next_cursor;
  }
  throw new Error('list did not end');
}

export async function teamMemberIds(orgId, teamId, token) {
  return (await listAll(membersPath(orgId, teamId), token)).map((m) => m.user.id);
}

// Map of team id to parent id for the org, from the team list.
export async function teamTree(orgId, token) {
  const map = new Map();
  for (const t of await listAll(teamsPath(orgId), token)) map.set(t.id, t.parent_team_id);
  return map;
}

// Level of a team (root is 1), or Infinity when its parent chain loops.
export function levelOf(tree, id) {
  let level = 1;
  let cur = tree.get(id);
  const seen = new Set([id]);
  while (cur !== null && cur !== undefined) {
    if (seen.has(cur)) return Infinity;
    seen.add(cur);
    level += 1;
    cur = tree.get(cur);
  }
  return level;
}
