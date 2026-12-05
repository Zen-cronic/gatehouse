// Addendum A, "covers": for every fixture user and every fixture event, the
// org event detail is 200 or 404. No team means every member; down the tree
// yes; up and sideways no.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { brief } from '../helpers/api.mjs';
import { EVENT_KEYS, SEES, USER_KEYS, setupTeamOrg } from '../helpers/teams.mjs';
import { eventDetail, expectNotFound, expectStatus } from '../helpers/team-access.mjs';

// Why each user sees what they see.
const WHY = {
  owner: 'rule 2: an owner in no team',
  ownerInSports: 'rule 2: an owner who is a member of Sports',
  leadToronto: 'rule 4: lead of Toronto',
  leadMusic: 'rule 4: lead of Music',
  memberMusic: 'rule 7: member of Music',
  memberSports: 'rule 7: member of Sports',
  memberJazz: 'rule 7: member of Jazz',
  staffNoTeam: 'rule 3: staff in no team',
  leadOttawaMemberMusic: 'rule 4: lead of Ottawa and member of Music',
};

const EVENT_LABEL = {
  toronto: 'the Toronto event',
  music: 'the Music event',
  sports: 'the Sports event',
  jazz: 'the Jazz event',
  ottawa: 'the Ottawa event',
  none: 'the event with no team',
};

describe('team access: who sees which event', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  for (const userKey of USER_KEYS) {
    for (const eventKey of EVENT_KEYS) {
      const visible = SEES[userKey].includes(eventKey);
      const title = visible
        ? `${WHY[userKey]} reads ${EVENT_LABEL[eventKey]}: 200`
        : `${WHY[userKey]} cannot see ${EVENT_LABEL[eventKey]}: 404 not_found`;
      test(title, async () => {
        const target = fx.events[eventKey];
        const res = await eventDetail(fx.users[userKey].token, fx.org.id, target.event.id);
        if (!visible) {
          expectNotFound(res, `${userKey} on ${eventKey}`);
          return;
        }
        expectStatus(res, 200, `${userKey} on ${eventKey}`);
        assert.ok(res.body.event && res.body.event.id === target.event.id, `the answer holds the event: ${brief(res)}`);
        assert.ok(Array.isArray(res.body.ticket_types) && res.body.ticket_types.length === 1, `the answer holds the ticket types: ${brief(res)}`);
        const expectedTeam = target.teamKey ? fx.teams[target.teamKey].id : null;
        assert.ok(res.body.event.team_id === expectedTeam, `team_id on the event is the event's team: ${brief(res)}`);
      });
    }
  }

  test('rule 7: the member of Music sees the Music and Jazz events, not the Toronto or Sports events', async () => {
    const { token } = fx.users.memberMusic;
    expectStatus(await eventDetail(token, fx.org.id, fx.events.music.event.id), 200, 'Music');
    expectStatus(await eventDetail(token, fx.org.id, fx.events.jazz.event.id), 200, 'Jazz');
    expectNotFound(await eventDetail(token, fx.org.id, fx.events.toronto.event.id), 'Toronto');
    expectNotFound(await eventDetail(token, fx.org.id, fx.events.sports.event.id), 'Sports');
  });

  test('covers: an event with no team is seen by every member of the org', async () => {
    for (const userKey of USER_KEYS) {
      expectStatus(await eventDetail(fx.users[userKey].token, fx.org.id, fx.events.none.event.id), 200, userKey);
    }
  });

  test('covers: a second root is a separate tree: the lead of Toronto cannot see the Ottawa event', async () => {
    expectNotFound(await eventDetail(fx.users.leadToronto.token, fx.org.id, fx.events.ottawa.event.id), 'lead of Toronto');
    expectStatus(await eventDetail(fx.users.leadOttawaMemberMusic.token, fx.org.id, fx.events.ottawa.event.id), 200, 'lead of Ottawa');
  });

  test('covers: a user in two teams sees the events of both subtrees and nothing else', async () => {
    const { token } = fx.users.leadOttawaMemberMusic;
    for (const key of ['ottawa', 'music', 'jazz', 'none']) {
      expectStatus(await eventDetail(token, fx.org.id, fx.events[key].event.id), 200, key);
    }
    for (const key of ['toronto', 'sports']) {
      expectNotFound(await eventDetail(token, fx.org.id, fx.events[key].event.id), key);
    }
  });

  test('a hidden event answers exactly like an event that does not exist', async () => {
    const { token } = fx.users.memberSports;
    const hidden = await eventDetail(token, fx.org.id, fx.events.music.event.id);
    const missing = await eventDetail(token, fx.org.id, '00000000-0000-4000-8000-000000000000');
    expectNotFound(hidden, 'hidden event');
    expectNotFound(missing, 'missing event');
    assert.ok(hidden.body.error.message === missing.body.error.message, `the two messages are the same: ${brief(hidden)}`);
  });

  test('tenancy is unchanged: the other org and a user in no org get 404 on every fixture event', async () => {
    for (const eventKey of EVENT_KEYS) {
      const id = fx.events[eventKey].event.id;
      expectNotFound(await eventDetail(fx.other.owner.token, fx.org.id, id), `other owner on ${eventKey}`);
      expectNotFound(await eventDetail(fx.buyer.token, fx.org.id, id), `non-member on ${eventKey}`);
    }
  });

  test('tenancy is unchanged: no member of this org reads the other org\'s event, under either org id', async () => {
    for (const userKey of USER_KEYS) {
      const { token } = fx.users[userKey];
      expectNotFound(await eventDetail(token, fx.other.org.id, fx.other.event.id), `${userKey} under the other org`);
      expectNotFound(await eventDetail(token, fx.org.id, fx.other.event.id), `${userKey} under this org`);
    }
  });

  test('no token: 401 unauthenticated before any team rule', async () => {
    const res = await eventDetail(undefined, fx.org.id, fx.events.music.event.id);
    assert.ok(res.status === 401 && res.body?.error?.code === 'unauthenticated', `expected 401 unauthenticated, got ${brief(res)}`);
  });
});
