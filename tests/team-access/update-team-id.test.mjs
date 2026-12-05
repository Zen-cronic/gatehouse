// Addendum A, "Events and teams": changing an event's team_id needs the org
// owner role, or leading both the current team and the new one. Leads cannot
// move an event to no team, and only an owner gives a team to an event that
// has none (A8).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief, uniq } from '../helpers/api.mjs';
import { createEvent, createTicketType } from '../helpers/fixtures.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import {
  UNKNOWN_ID, eventDetail, expectCode, expectForbidden, expectNotFound, expectStatus, orgEventPath, patchEvent, readEvent,
} from '../helpers/team-access.mjs';

describe('team access: changing team_id on update, owners and leads', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  // A fresh draft on a team (or on none), made by the owner.
  const draftOn = (teamKey) => createEvent(fx.owner.token, fx.org.id, {
    title: `Gallery Late Opening ${uniq('ev')}`,
    ...(teamKey ? { team_id: fx.teams[teamKey].id } : {}),
  });
  const teamId = (teamKey) => (teamKey ? fx.teams[teamKey].id : null);

  async function expectTeam(eventId, teamKey, label) {
    const event = await readEvent(fx.owner.token, fx.org.id, eventId);
    assert.ok(event.team_id === teamId(teamKey), `${label}: the event's team is ${teamKey ?? 'none'}`);
  }

  // [user, from, to, why]. `null` is "no team".
  const ALLOWED = [
    ['owner', 'music', 'sports', 'the owner moves an event to a sibling team'],
    ['owner', 'jazz', 'ottawa', 'the owner moves an event to another root'],
    ['owner', 'music', null, 'the owner takes the team away'],
    ['owner', null, 'ottawa', 'the owner gives a team to an event that has none'],
    ['ownerInSports', 'ottawa', 'music', 'rule 2: an owner who is a member of Sports moves an event between teams they are not in'],
    ['ownerInSports', 'sports', null, 'rule 2: an owner who is a member of Sports takes the team away'],
    ['leadToronto', 'music', 'sports', 'a lead of the parent of both teams'],
    ['leadToronto', 'jazz', 'toronto', 'a lead moves an event up to their own team'],
    ['leadToronto', 'toronto', 'jazz', 'a lead moves an event two levels down'],
    ['leadMusic', 'music', 'jazz', 'a lead moves an event to a child of their team'],
    ['leadMusic', 'jazz', 'music', 'a lead moves an event from a child team to their own'],
  ];

  for (const [userKey, from, to, why] of ALLOWED) {
    test(`${why} (${userKey}: ${from ?? 'no team'} to ${to ?? 'no team'}): 200`, async () => {
      const draft = await draftOn(from);
      const res = await patchEvent(fx.users[userKey].token, fx.org.id, draft.id, { team_id: teamId(to) });
      expectStatus(res, 200, why);
      assert.ok(res.body.event.team_id === teamId(to), `team_id in the answer: ${brief(res)}`);
      await expectTeam(draft.id, to, why);
    });
  }

  // [user, from, to, why]: the caller can see the event and may not move it.
  const FORBIDDEN = [
    ['leadMusic', 'music', 'sports', 'a lead of the current team only (new team is a sibling)'],
    ['leadMusic', 'music', 'toronto', 'a lead of the current team only (new team is the parent)'],
    ['leadMusic', 'jazz', 'ottawa', 'a lead of the current team only (new team is another root)'],
    ['leadOttawaMemberMusic', 'music', 'ottawa', 'a lead of the new team only, who sees the event as a member'],
    ['leadOttawaMemberMusic', 'ottawa', 'music', 'a lead of the current team who is only a member of the new team'],
    ['leadOttawaMemberMusic', 'ottawa', 'jazz', 'a lead of the current team who only covers the new team'],
    ['leadToronto', 'music', null, 'A8: a lead moves an event to no team'],
    ['leadMusic', 'jazz', null, 'A8: a lead of the parent team moves an event to no team'],
    ['leadOttawaMemberMusic', 'ottawa', null, 'A8: a lead of a root moves an event to no team'],
    ['leadMusic', null, 'music', 'A8: a lead gives their team to an event that has none'],
    ['leadToronto', null, 'jazz', 'A8: a lead gives a team they lead to an event that has none'],
  ];

  for (const [userKey, from, to, why] of FORBIDDEN) {
    test(`${why} (${userKey}: ${from ?? 'no team'} to ${to ?? 'no team'}): 403 forbidden, and the team is unchanged`, async () => {
      const draft = await draftOn(from);
      expectStatus(await eventDetail(fx.users[userKey].token, fx.org.id, draft.id), 200, 'the caller can see the event');
      const res = await patchEvent(fx.users[userKey].token, fx.org.id, draft.id, { team_id: teamId(to) });
      expectForbidden(res, why);
      await expectTeam(draft.id, from, why);
    });
  }

  test('rule 8: a lead changing the team of an event they cannot see gets 404, also when the new team is one they lead', async () => {
    const onSports = await draftOn('sports');
    expectNotFound(await patchEvent(fx.users.leadMusic.token, fx.org.id, onSports.id, { team_id: fx.teams.music.id }), 'lead of Music on a Sports event');
    await expectTeam(onSports.id, 'sports', 'Sports event');
    const onOttawa = await draftOn('ottawa');
    expectNotFound(await patchEvent(fx.users.leadToronto.token, fx.org.id, onOttawa.id, { team_id: fx.teams.toronto.id }), 'lead of Toronto on an Ottawa event');
    await expectTeam(onOttawa.id, 'ottawa', 'Ottawa event');
  });

  test('the owner sets a team of another org, or one that does not exist: 404 not_found, and the team is unchanged', async () => {
    const draft = await draftOn('music');
    expectNotFound(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: fx.other.team.id }), 'team of another org');
    expectNotFound(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: UNKNOWN_ID }), 'unknown team');
    await expectTeam(draft.id, 'music', 'after both refusals');
  });

  test('a move takes effect at once: the old team loses sight of the event and the new team gains it', async () => {
    const draft = await draftOn('music');
    expectStatus(await eventDetail(fx.users.memberMusic.token, fx.org.id, draft.id), 200, 'member of Music before');
    expectNotFound(await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id), 'member of Sports before');
    expectStatus(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id }), 200, 'the move');
    expectNotFound(await eventDetail(fx.users.memberMusic.token, fx.org.id, draft.id), 'member of Music after');
    expectNotFound(await eventDetail(fx.users.leadMusic.token, fx.org.id, draft.id), 'lead of Music after');
    expectStatus(await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id), 200, 'member of Sports after');
    expectStatus(await eventDetail(fx.users.leadToronto.token, fx.org.id, draft.id), 200, 'lead of Toronto after');
  });

  test('taking the team away shows the event to every member; giving one hides it from those outside', async () => {
    const draft = await draftOn('jazz');
    expectNotFound(await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id), 'member of Sports before');
    expectStatus(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: null }), 200, 'to no team');
    expectStatus(await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id), 200, 'member of Sports, no team');
    expectStatus(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: fx.teams.ottawa.id }), 200, 'to Ottawa');
    expectNotFound(await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id), 'member of Sports, Ottawa');
    expectNotFound(await eventDetail(fx.users.memberJazz.token, fx.org.id, draft.id), 'member of Jazz, Ottawa');
    expectStatus(await eventDetail(fx.users.leadOttawaMemberMusic.token, fx.org.id, draft.id), 200, 'lead of Ottawa');
  });

  test('a lead who moves an event inside their subtree changes the team and the other fields sent with it', async () => {
    const draft = await draftOn('music');
    const res = await patchEvent(fx.users.leadToronto.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id, title: 'Gallery Late Opening, Moved' });
    expectStatus(res, 200, 'move with a new title');
    assert.ok(res.body.event.team_id === fx.teams.sports.id && res.body.event.title === 'Gallery Late Opening, Moved', `both fields changed: ${brief(res)}`);
  });

  test('a refused move changes none of the other fields sent with it', async () => {
    const draft = await draftOn('music');
    expectForbidden(
      await patchEvent(fx.users.leadMusic.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id, title: 'Should Not Be Saved' }),
      'lead of Music moving to Sports',
    );
    const event = await readEvent(fx.owner.token, fx.org.id, draft.id);
    assert.ok(event.title === draft.title && event.team_id === fx.teams.music.id, 'title and team are unchanged');
  });

  test('PATCH changes only the fields sent: an update without team_id keeps the team', async () => {
    const draft = await draftOn('jazz');
    const res = await patchEvent(fx.users.memberJazz.token, fx.org.id, draft.id, { title: 'Gallery Late Opening, Second Night' });
    expectStatus(res, 200, 'member of Jazz renames the event');
    assert.ok(res.body.event.team_id === fx.teams.jazz.id, `team_id is kept: ${brief(res)}`);
  });

  test('a published event can be moved by the owner, and its ticket types move with it', async () => {
    const draft = await draftOn('music');
    await createTicketType(fx.owner.token, fx.org.id, draft.id);
    expectStatus(await api('POST', `${orgEventPath(fx.org.id, draft.id)}/publish`, { token: fx.owner.token }), 200, 'publish');
    expectStatus(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id }), 200, 'move');
    const seen = await eventDetail(fx.users.memberSports.token, fx.org.id, draft.id);
    expectStatus(seen, 200, 'member of Sports');
    assert.ok(seen.body.ticket_types.length === 1, 'the ticket type is listed');
    const pub = await api('GET', `/api/events/${draft.id}`);
    expectStatus(pub, 200, 'public detail');
    assert.ok(pub.body.event.team_id === fx.teams.sports.id, 'A13: the public event shows the new team');
  });

  test('D22: changing the team of a cancelled event is 409 event_cancelled, for the owner too', async () => {
    const draft = await draftOn('music');
    expectStatus(await api('POST', `${orgEventPath(fx.org.id, draft.id)}/cancel`, { token: fx.owner.token }), 200, 'cancel');
    expectCode(await patchEvent(fx.owner.token, fx.org.id, draft.id, { team_id: fx.teams.sports.id }), 409, 'event_cancelled');
    await expectTeam(draft.id, 'music', 'cancelled event');
  });
});
