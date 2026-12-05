// Deleting teams: DELETE /api/orgs/{orgId}/teams/{teamId} is for org owners only
// (Addendum A route table, "Managing teams", "Constraints", A5).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, addMember, createEvent } from '../helpers/fixtures.mjs';
import {
  MISSING_ID, teamsPath, membersPath, createTeam, deleteTeam, patchTeam, addToTeam, mustAddToTeam,
  orgWithStaff, teamTree,
} from './_teams.mjs';

let owner;
let org;
let leadP;
let plain;
let outsider;
let P;
let foreignTeam;
let foreignOwner;

before(async () => {
  const setup = await orgWithStaff(2, 'Little Italy Players');
  ({ owner, org } = setup);
  [leadP, plain] = setup.staff;
  outsider = await registerUser();
  P = await createTeam(owner.token, org.id, 'Toronto');
  await mustAddToTeam(owner.token, org.id, P.id, leadP.user.id, 'lead');
  foreignOwner = await registerUser();
  const otherOrg = await createOrg(foreignOwner.token, { name: 'Corktown Stage' });
  foreignTeam = await createTeam(foreignOwner.token, otherOrg.id, 'Elsewhere');
});

async function exists(teamId) {
  return (await teamTree(org.id, owner.token)).has(teamId);
}

test('owner deletes an empty team: 204 with no body, then it is 404 everywhere', async () => {
  const team = await createTeam(owner.token, org.id, 'Short Lived', P.id);
  const res = await deleteTeam(owner.token, org.id, team.id);
  assert.equal(res.status, 204, brief(res));
  assert.equal(res.text, '', brief(res));
  assert.equal(await exists(team.id), false, 'gone from the list');
  expectError(await deleteTeam(owner.token, org.id, team.id), 404, 'not_found');
  expectError(await patchTeam(owner.token, org.id, team.id, { name: 'Back' }), 404, 'not_found');
  expectError(await api('GET', membersPath(org.id, team.id), { token: owner.token }), 404, 'not_found');
  expectError(await addToTeam(owner.token, org.id, team.id, leadP.user.id, 'member'), 404, 'not_found');
});

test('a deleted team cannot be used as a parent: 404', async () => {
  const team = await createTeam(owner.token, org.id, 'Vanishing');
  const res = await deleteTeam(owner.token, org.id, team.id);
  assert.equal(res.status, 204, brief(res));
  expectError(await api('POST', teamsPath(org.id), { token: owner.token, body: { name: 'Orphan', parent_team_id: team.id } }), 404, 'not_found');
});

test('a team with a child team is 409 team_not_empty; once the child is gone it can be deleted', async () => {
  const parent = await createTeam(owner.token, org.id, 'Parent');
  const child = await createTeam(owner.token, org.id, 'Child', parent.id);
  expectError(await deleteTeam(owner.token, org.id, parent.id), 409, 'team_not_empty');
  assert.equal(await exists(parent.id), true, 'parent kept');
  const gone = await deleteTeam(owner.token, org.id, child.id);
  assert.equal(gone.status, 204, brief(gone));
  const res = await deleteTeam(owner.token, org.id, parent.id);
  assert.equal(res.status, 204, brief(res));
});

test('a team with an event is 409 team_not_empty', async () => {
  const team = await createTeam(owner.token, org.id, 'Booked');
  const event = await createEvent(owner.token, org.id, { title: 'Harbourfront Folk Night', team_id: team.id });
  assert.equal(event.team_id, team.id, 'the event carries the team');
  expectError(await deleteTeam(owner.token, org.id, team.id), 409, 'team_not_empty');
  assert.equal(await exists(team.id), true, 'team kept');
});

test('A5: a cancelled event still blocks deleting its team', async () => {
  const team = await createTeam(owner.token, org.id, 'Cancelled Bookings');
  const event = await createEvent(owner.token, org.id, { title: 'Rained Out Picnic', team_id: team.id });
  const cancelled = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token });
  assert.equal(cancelled.status, 200, brief(cancelled));
  expectError(await deleteTeam(owner.token, org.id, team.id), 409, 'team_not_empty');
});

test('an event moved off the team no longer blocks the delete', async () => {
  const team = await createTeam(owner.token, org.id, 'Temporary Home');
  const event = await createEvent(owner.token, org.id, { title: 'Pop-up Gallery', team_id: team.id });
  const moved = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { team_id: null } });
  assert.equal(moved.status, 200, brief(moved));
  const res = await deleteTeam(owner.token, org.id, team.id);
  assert.equal(res.status, 204, brief(res));
});

test('deleting a team removes its memberships', async () => {
  const child = await createTeam(owner.token, org.id, 'Doomed', P.id);
  const keep = await registerUser();
  const lose = await registerUser();
  for (const person of [keep, lose]) {
    const res = await addMember(owner.token, org.id, person.email, 'staff');
    assert.equal(res.status, 201, brief(res));
    await mustAddToTeam(owner.token, org.id, child.id, person.user.id, 'member');
  }
  // While `keep` is in the child team, the lead of P may add them to P.
  const before = await addToTeam(leadP.token, org.id, P.id, keep.user.id, 'member');
  assert.equal(before.status, 201, brief(before));
  const res = await deleteTeam(owner.token, org.id, child.id);
  assert.equal(res.status, 204, brief(res));
  // `lose` was only in the deleted team, so they are now in no team: P would be their first.
  expectError(await addToTeam(leadP.token, org.id, P.id, lose.user.id, 'member'), 403, 'forbidden');
});

test('plain staff cannot delete: 403, and the team stays', async () => {
  const team = await createTeam(owner.token, org.id, 'Guarded');
  expectError(await deleteTeam(plain.token, org.id, team.id), 403, 'forbidden');
  assert.equal(await exists(team.id), true, 'team kept');
});

test('a lead cannot delete their team or a child of it: 403', async () => {
  const child = await createTeam(owner.token, org.id, 'Leaf', P.id);
  expectError(await deleteTeam(leadP.token, org.id, child.id), 403, 'forbidden');
  expectError(await deleteTeam(leadP.token, org.id, P.id), 403, 'forbidden');
  assert.equal(await exists(child.id), true, 'child kept');
});

test('D1: 403 comes before 409 team_not_empty', async () => {
  expectError(await deleteTeam(plain.token, org.id, P.id), 403, 'forbidden');
});

test('a non-member gets 404; no token gets 401', async () => {
  const team = await createTeam(owner.token, org.id, 'Private');
  expectError(await deleteTeam(outsider.token, org.id, team.id), 404, 'not_found');
  expectError(await api('DELETE', teamsPath(org.id, team.id)), 401, 'unauthenticated');
  assert.equal(await exists(team.id), true, 'team kept');
});

test("another org's team, or a team that does not exist, is 404 not_found", async () => {
  expectError(await deleteTeam(owner.token, org.id, foreignTeam.id), 404, 'not_found');
  expectError(await deleteTeam(owner.token, org.id, MISSING_ID), 404, 'not_found');
  expectError(await deleteTeam(foreignOwner.token, org.id, P.id), 404, 'not_found');
});
