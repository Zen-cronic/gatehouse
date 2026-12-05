// Addendum A, "covers" and rule 7 on the deepest tree the addendum allows:
// five levels. Access flows all the way down and never up.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { createEvent, createOrg, registerUser } from '../helpers/fixtures.mjs';
import { eventPath } from '../helpers/door.mjs';
import { addOrgUser, createTeam, mustAddTeamMember } from '../helpers/teams.mjs';
import { eventDetail, expectNotFound, expectStatus, namesOf, walkOrgEvents } from '../helpers/team-access.mjs';

describe('team access: a tree five levels deep', () => {
  let owner;
  let org;
  // levels[0] is the root (level 1), levels[4] is level 5.
  const levels = [];
  // events[n] is the draft on levels[n]; events[5] has no team.
  const events = [];
  let atRoot;
  let atMiddle;
  let atLeaf;
  let leadOfFourth;

  before(async () => {
    owner = await registerUser({ name: 'Wilhelmina Adeyemi' });
    org = await createOrg(owner.token, { name: `Five Storey Productions ${uniq('t')}` });
    const names = ['Ontario', 'Hamilton', 'Theatre', 'Fringe', 'Late Shows'];
    for (let n = 0; n < 5; n += 1) {
      levels.push(await createTeam(owner.token, org.id, names[n], n === 0 ? undefined : levels[n - 1].id));
    }
    for (let n = 0; n < 5; n += 1) {
      events.push(await createEvent(owner.token, org.id, { title: `Level ${n + 1} Showcase`, team_id: levels[n].id }));
    }
    events.push(await createEvent(owner.token, org.id, { title: 'All Hands Picnic' }));
    [atRoot, atMiddle, atLeaf, leadOfFourth] = await Promise.all([
      addOrgUser(owner.token, org.id, 'staff', 'Percival Okoro'),
      addOrgUser(owner.token, org.id, 'staff', 'Giovanna Lindqvist'),
      addOrgUser(owner.token, org.id, 'staff', 'Tavish Moreau'),
      addOrgUser(owner.token, org.id, 'staff', 'Esperanza Whitlock'),
    ]);
    await Promise.all([
      mustAddTeamMember(owner.token, org.id, levels[0].id, atRoot.id, 'member'),
      mustAddTeamMember(owner.token, org.id, levels[2].id, atMiddle.id, 'member'),
      mustAddTeamMember(owner.token, org.id, levels[4].id, atLeaf.id, 'member'),
      mustAddTeamMember(owner.token, org.id, levels[3].id, leadOfFourth.id, 'lead'),
    ]);
  });

  // `seen` holds the indexes into `events` the person must see.
  async function expectSees(person, seen, label) {
    for (let n = 0; n < events.length; n += 1) {
      const res = await eventDetail(person.token, org.id, events[n].id);
      const what = n === 5 ? 'the event with no team' : `the level ${n + 1} event`;
      if (seen.includes(n)) expectStatus(res, 200, `${label}: ${what}`);
      else expectNotFound(res, `${label}: ${what}`);
    }
    const { ids } = await walkOrgEvents(person.token, org.id);
    const want = seen.map((n) => events[n].id);
    const fx = { events: Object.fromEntries(events.map((e, n) => [n, { key: n === 5 ? 'no team' : `level ${n + 1}`, event: e }])) };
    assert.ok(
      ids.length === want.length && ids.every((id, i) => id === want[i]),
      `${label}: the list holds exactly the visible events; got ${namesOf(fx, ids)}`,
    );
  }

  test('covers: a member of the root sees the events of all five levels', async () => {
    await expectSees(atRoot, [0, 1, 2, 3, 4, 5], 'member of level 1');
  });

  test('rule 7: a member of level 3 sees levels 3, 4 and 5, not levels 1 and 2', async () => {
    await expectSees(atMiddle, [2, 3, 4, 5], 'member of level 3');
  });

  test('rule 7: a member of level 5 sees only its own event and the event with no team', async () => {
    await expectSees(atLeaf, [4, 5], 'member of level 5');
  });

  test('rule 7: a lead of level 4 sees levels 4 and 5 only: leading gives nothing upward', async () => {
    await expectSees(leadOfFourth, [3, 4, 5], 'lead of level 4');
  });

  test('rule 8: the door of a level 1 event is 404 for the member of level 5, and the door of the level 5 event answers the member of level 1', async () => {
    expectNotFound(await api('GET', `${eventPath(org.id, events[0].id)}/attendees`, { token: atLeaf.token }), 'level 5 member at the level 1 door');
    expectStatus(await api('GET', `${eventPath(org.id, events[4].id)}/attendees`, { token: atRoot.token }), 200, 'level 1 member at the level 5 door');
  });
});
