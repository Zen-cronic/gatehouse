// Team helpers for the Addendum A scenarios (C14 to C20) and the team seed.
// Everything goes through the public API.

import { api, code, registerUsers, show } from './lib.mjs';

export const ZERO = '00000000-0000-4000-8000-000000000000';
export const teamsPath = (orgId) => `/api/orgs/${orgId}/teams`;
export const teamPath = (orgId, teamId) => `${teamsPath(orgId)}/${teamId}`;
export const teamMembersPath = (orgId, teamId) => `${teamPath(orgId, teamId)}/members`;

export const TEAM_ROUTES = [['POST', teamsPath(ZERO)], ['POST', teamMembersPath(ZERO, ZERO)]];

const PLACES = ['Toronto', 'Ottawa', 'Montreal', 'Hamilton', 'Kingston', 'London', 'Guelph', 'Waterloo'];
const KINDS = ['Music', 'Sports', 'Theatre', 'Comedy', 'Film', 'Food', 'Family', 'Talks', 'Markets', 'Dance', 'Jazz', 'Folk', 'Classical', 'Outdoor', 'Late Night', 'Youth'];
let nameSeq = 0;
export function teamName(level) {
  nameSeq += 1;
  return level === 1 ? `${PLACES[nameSeq % PLACES.length]} Programming` : `${KINDS[nameSeq % KINDS.length]} ${['Desk', 'Crew', 'Unit', 'Group'][nameSeq % 4]}`;
}

export async function createTeam(token, orgId, name, parentTeamId) {
  const body = { name };
  if (parentTeamId) body.parent_team_id = parentTeamId;
  const res = await api('POST', teamsPath(orgId), { token, body });
  if (res.status !== 201) throw new Error(`create team failed: ${show(res, body)}`);
  return res.body.team;
}

export function addTeamMember(token, orgId, teamId, userId, role = 'member') {
  return api('POST', teamMembersPath(orgId, teamId), { token, body: { user_id: userId, role } });
}

export async function mustAddTeamMember(token, orgId, teamId, userId, role = 'member') {
  const res = await addTeamMember(token, orgId, teamId, userId, role);
  if (res.status !== 201) throw new Error(`add team member failed: ${show(res)}`);
  return res.body;
}

export function removeTeamMember(token, orgId, teamId, userId) {
  return api('DELETE', `${teamMembersPath(orgId, teamId)}/${userId}`, { token });
}

export function moveTeam(token, orgId, teamId, parentTeamId) {
  return api('PATCH', teamPath(orgId, teamId), { token, body: { parent_team_id: parentTeamId } });
}

export function setEventTeam(token, orgId, eventId, teamId) {
  return api('PATCH', `/api/orgs/${orgId}/events/${eventId}`, { token, body: { team_id: teamId } });
}

/** Registers `n` users and adds them to the org with `role`. */
export async function addOrgUsers(ownerToken, orgId, n, role = 'staff') {
  const users = await registerUsers(n, 8);
  for (const u of users) {
    const res = await api('POST', `/api/orgs/${orgId}/members`, { token: ownerToken, body: { email: u.email, role } });
    if (res.status !== 201) throw new Error(`add org member failed: ${show(res)}`);
    u.id = u.user.id;
  }
  return users;
}

/** Every team of the org, through the paged list. */
export async function allTeams(token, orgId) {
  const out = [];
  let cursor = null;
  do {
    const res = await api('GET', `${teamsPath(orgId)}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    if (res.status !== 200) throw new Error(`team list failed: ${show(res)}`);
    out.push(...res.body.items);
    cursor = res.body.next_cursor;
  } while (cursor);
  return out;
}

/** The team ids a user belongs to, read from every team's member list. */
export async function teamsOf(token, orgId, userId) {
  const teams = await allTeams(token, orgId);
  const mine = [];
  for (const t of teams) {
    const res = await api('GET', `${teamMembersPath(orgId, t.id)}?limit=100`, { token });
    if (res.body?.items?.some((m) => m.user.id === userId)) mine.push(t.id);
  }
  return mine;
}

/** Checks a team list is a valid tree: no cycle, no level over 5, no missing parent. */
export function treeProblems(teams) {
  const byId = new Map(teams.map((t) => [t.id, t]));
  const problems = [];
  for (const t of teams) {
    let level = 1;
    let cur = t;
    const seen = new Set([t.id]);
    while (cur.parent_team_id) {
      const parent = byId.get(cur.parent_team_id);
      if (!parent) { problems.push(`team ${t.id} has a parent ${cur.parent_team_id} that is not in the list`); break; }
      if (seen.has(parent.id)) { problems.push(`cycle through team ${t.id}`); break; }
      seen.add(parent.id);
      level += 1;
      cur = parent;
    }
    if (level > 5) problems.push(`team ${t.id} is at level ${level}`);
  }
  return problems;
}

export { code };
