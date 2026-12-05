// Addendum A: a change to a team membership, an org role or the tree takes
// effect on the very next request, with the same token.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { addMember } from '../helpers/fixtures.mjs';
import { eventPath } from '../helpers/door.mjs';
import {
  EVENT_KEYS, addOrgUser, createTeam, mustAddTeamMember, removeTeamMember, setupTeamOrg, teamMembersPath, teamPath,
} from '../helpers/teams.mjs';
import { eventDetail, expectNotFound, expectStatus, namesOf, walkOrgEvents } from '../helpers/team-access.mjs';

describe('team access: changes take effect at once', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  // Asserts that the user sees exactly these fixture events: by detail (200 or
  // 404 for each of the six) and by the list.
  async function expectSees(person, keys, label) {
    for (const key of EVENT_KEYS) {
      const res = await eventDetail(person.token, fx.org.id, fx.events[key].event.id);
      if (keys.includes(key)) expectStatus(res, 200, `${label}: detail of ${key}`);
      else expectNotFound(res, `${label}: detail of ${key}`);
    }
    const { ids } = await walkOrgEvents(person.token, fx.org.id);
    const want = EVENT_KEYS.filter((k) => keys.includes(k)).map((k) => fx.events[k].event.id);
    const fixtureIds = new Set(EVENT_KEYS.map((k) => fx.events[k].event.id));
    const got = ids.filter((id) => fixtureIds.has(id));
    assert.ok(
      got.length === want.length && got.every((id, i) => id === want[i]),
      `${label}: the list holds ${keys.join(', ') || 'nothing'}; got ${namesOf(fx, got)}`,
    );
  }

  const ALL = EVENT_KEYS;
  const setRole = (userId, role) => api('PATCH', `/api/orgs/${fx.org.id}/members/${userId}`, { token: fx.owner.token, body: { role } });
  const removeFromOrg = (userId) => api('DELETE', `/api/orgs/${fx.org.id}/members/${userId}`, { token: fx.owner.token });

  test('rule 3, stated as intended: a member removed from their only team by an owner sees every event again', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Florian Achebe');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.music.id, person.id, 'member');
    await expectSees(person, ['music', 'jazz', 'none'], 'in Music');
    expectStatus(await removeTeamMember(fx.owner.token, fx.org.id, fx.teams.music.id, person.id), 204, 'owner removes them from Music');
    await expectSees(person, ALL, 'in no team again');
  });

  test('rule 4: a staff member added to their first team loses sight of the events outside it', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Marguerite Tanaka');
    await expectSees(person, ALL, 'in no team');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.jazz.id, person.id, 'member');
    await expectSees(person, ['jazz', 'none'], 'in Jazz');
    expectNotFound(
      await api('GET', `${eventPath(fx.org.id, fx.events.music.event.id)}/attendees`, { token: person.token }),
      'the door of the Music event',
    );
    expectNotFound(
      await api('PATCH', `/api/orgs/${fx.org.id}/events/${fx.events.toronto.event.id}`, { token: person.token, body: { title: 'Renamed After Joining Jazz' } }),
      'an update of the Toronto event',
    );
  });

  test('covers: a second team adds its subtree, and leaving it takes that subtree away again', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Anselm Kovalenko');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.jazz.id, person.id, 'member');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.sports.id, person.id, 'member');
    await expectSees(person, ['sports', 'jazz', 'none'], 'in Jazz and Sports');
    expectStatus(await removeTeamMember(fx.owner.token, fx.org.id, fx.teams.sports.id, person.id), 204, 'owner removes them from Sports');
    await expectSees(person, ['jazz', 'none'], 'in Jazz only');
  });

  test('covers: the role in a team does not widen what is seen: a lead of Jazz sees what a member of Jazz sees', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Beatrix Olawale');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.jazz.id, person.id, 'lead');
    await expectSees(person, ['jazz', 'none'], 'lead of Jazz');
  });

  test('A14: an owner in a team sees everything; demoted to staff they are restricted from that moment; promoted again they see everything', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'owner', 'Casimir Aldana');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.sports.id, person.id, 'member');
    await expectSees(person, ALL, 'owner in Sports');
    expectStatus(await setRole(person.id, 'staff'), 200, 'demote to staff');
    await expectSees(person, ['sports', 'none'], 'staff in Sports');
    expectNotFound(
      await api('GET', `${eventPath(fx.org.id, fx.events.music.event.id)}/attendees.csv`, { token: person.token }),
      'the export of the Music event',
    );
    expectStatus(await setRole(person.id, 'owner'), 200, 'promote to owner');
    await expectSees(person, ALL, 'owner in Sports again');
  });

  test('a user removed from the org loses their team memberships: added back as staff, they are in no team and see every event', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Rosalind Imanov');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.music.id, person.id, 'member');
    await mustAddTeamMember(fx.owner.token, fx.org.id, fx.teams.ottawa.id, person.id, 'lead');
    await expectSees(person, ['music', 'jazz', 'ottawa', 'none'], 'in Music and Ottawa');

    expectStatus(await removeFromOrg(person.id), 204, 'owner removes them from the org');
    expectNotFound(await eventDetail(person.token, fx.org.id, fx.events.music.event.id), 'detail after removal');
    expectNotFound(await api('GET', `/api/orgs/${fx.org.id}/events`, { token: person.token }), 'list after removal');

    for (const teamKey of ['music', 'ottawa']) {
      const members = await api('GET', `${teamMembersPath(fx.org.id, fx.teams[teamKey].id)}?limit=100`, { token: fx.owner.token });
      expectStatus(members, 200, `members of ${teamKey}`);
      assert.ok(!members.body.items.some((m) => m.user?.id === person.id), `they are no longer a member of ${teamKey}`);
    }

    const back = await addMember(fx.owner.token, fx.org.id, person.email, 'staff');
    expectStatus(back, 201, 'owner adds them back as staff');
    await expectSees(person, ALL, 'back in the org, in no team');
  });

  test('deleting a team removes its memberships: its only member is in no team again and sees every event', async () => {
    const person = await addOrgUser(fx.owner.token, fx.org.id, 'staff', 'Leontyne Bergstrom');
    const team = await createTeam(fx.owner.token, fx.org.id, 'Kingston Pop-ups');
    await mustAddTeamMember(fx.owner.token, fx.org.id, team.id, person.id, 'member');
    await expectSees(person, ['none'], 'in a team with no events');
    const gone = await api('DELETE', teamPath(fx.org.id, team.id), { token: fx.owner.token });
    expectStatus(gone, 204, 'owner deletes the team');
    await expectSees(person, ALL, 'after the team is deleted');
  });

  test('covers: moving a team moves what its members and its old and new ancestors see, at once', async () => {
    const move = (parent) => api('PATCH', teamPath(fx.org.id, fx.teams.jazz.id), { token: fx.owner.token, body: { parent_team_id: parent } });
    const jazzEvent = fx.events.jazz.event.id;
    expectStatus(await move(fx.teams.ottawa.id), 200, 'move Jazz under Ottawa');
    try {
      expectNotFound(await eventDetail(fx.users.memberMusic.token, fx.org.id, jazzEvent), 'member of Music');
      expectNotFound(await eventDetail(fx.users.leadMusic.token, fx.org.id, jazzEvent), 'lead of Music');
      expectNotFound(await eventDetail(fx.users.leadToronto.token, fx.org.id, jazzEvent), 'lead of Toronto');
      expectStatus(await eventDetail(fx.users.leadOttawaMemberMusic.token, fx.org.id, jazzEvent), 200, 'lead of Ottawa');
      expectStatus(await eventDetail(fx.users.memberJazz.token, fx.org.id, jazzEvent), 200, 'member of Jazz');
      expectNotFound(await eventDetail(fx.users.memberJazz.token, fx.org.id, fx.events.ottawa.event.id), 'member of Jazz on the Ottawa event (no access upward)');
    } finally {
      const back = await move(fx.teams.music.id);
      assert.ok(back.status === 200, `moving Jazz back under Music: ${brief(back)}`);
    }
    expectStatus(await eventDetail(fx.users.memberMusic.token, fx.org.id, jazzEvent), 200, 'member of Music after the move back');
  });
});
