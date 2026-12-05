// Addendum A rules 2, 3, 4 and 6: on an event they cover, staff in teams keep
// what org staff could always do (edit, publish, ticket types) and nothing
// more (cancel stays with owners).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { createEvent } from '../helpers/fixtures.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import { expectForbidden, expectStatus, orgEventPath, readEvent } from '../helpers/team-access.mjs';

// [user, event they cover, why].
const COVERED = [
  ['memberMusic', 'music', 'rule 6: a member on their own team\'s event'],
  ['memberMusic', 'jazz', 'rule 6: a member on an event further down the tree'],
  ['memberJazz', 'none', 'covers: a member on an event with no team'],
  ['leadToronto', 'sports', 'rule 4: a lead on an event of a child team'],
  ['leadOttawaMemberMusic', 'ottawa', 'rule 4: a lead on their own team\'s event'],
  ['staffNoTeam', 'toronto', 'rule 3: staff in no team'],
];

describe('team access: org event routes for an event the caller covers', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  for (const [userKey, eventKey, why] of COVERED) {
    test(`${why} (${userKey} on ${eventKey}): update, ticket types and publish answer 2xx`, async () => {
      const { token } = fx.users[userKey];
      const target = fx.events[eventKey];
      const base = orgEventPath(fx.org.id, target.event.id);

      const updated = await api('PATCH', base, { token, body: { description: `Doors open one hour early (${userKey}).` } });
      expectStatus(updated, 200, 'update');
      assert.ok(updated.body.event.description === `Doors open one hour early (${userKey}).`, 'the description changed');

      const made = await api('POST', `${base}/ticket-types`, { token, body: { name: 'Balcony Row', price_cents: 1500, quantity: 5 } });
      expectStatus(made, 201, 'ticket type create');

      const edited = await api('PATCH', `${base}/ticket-types/${made.body.ticket_type.id}`, { token, body: { price_cents: 1700 } });
      expectStatus(edited, 200, 'ticket type update');
      assert.ok(edited.body.ticket_type.price_cents === 1700, 'the price changed');

      const published = await api('POST', `${base}/publish`, { token });
      expectStatus(published, 200, 'publish of a published event');
      assert.ok(published.body.event.status === 'published', 'still published');
    });

    test(`${why} (${userKey} on ${eventKey}): cancel is still 403 forbidden for staff`, async () => {
      const res = await api('POST', `${orgEventPath(fx.org.id, fx.events[eventKey].event.id)}/cancel`, { token: fx.users[userKey].token });
      expectForbidden(res, 'cancel');
      const event = await readEvent(fx.owner.token, fx.org.id, fx.events[eventKey].event.id);
      assert.ok(event.status === 'published', 'the event is still published');
    });
  }

  test('rule 5 gives leads refunds, the ledger and webhooks, not cancel: a lead cancelling an event they lead gets 403', async () => {
    expectForbidden(
      await api('POST', `${orgEventPath(fx.org.id, fx.events.jazz.event.id)}/cancel`, { token: fx.users.leadMusic.token }),
      'lead of Music on the Jazz event',
    );
    expectForbidden(
      await api('POST', `${orgEventPath(fx.org.id, fx.events.toronto.event.id)}/cancel`, { token: fx.users.leadToronto.token }),
      'lead of Toronto on the Toronto event',
    );
  });

  test('rule 2: an owner who is a member of Sports edits and cancels an event of another root', async () => {
    const { token } = fx.users.ownerInSports;
    const draft = await createEvent(fx.owner.token, fx.org.id, { title: 'Byward Winter Tasting', team_id: fx.teams.ottawa.id });
    const base = orgEventPath(fx.org.id, draft.id);
    expectStatus(await api('PATCH', base, { token, body: { title: 'Byward Winter Tasting Evening' } }), 200, 'update');
    expectStatus(await api('POST', `${base}/ticket-types`, { token, body: { name: 'Tasting Pass', price_cents: 4000, quantity: 20 } }), 201, 'ticket type');
    expectStatus(await api('POST', `${base}/publish`, { token }), 200, 'publish');
    const cancelled = await api('POST', `${base}/cancel`, { token });
    expectStatus(cancelled, 200, 'cancel');
    assert.ok(cancelled.body.event.status === 'cancelled', `the event is cancelled: ${brief(cancelled)}`);
  });

  test('rule 6: a member takes a draft on a team they cover from creation to published', async () => {
    const { token } = fx.users.memberJazz;
    const created = await api('POST', `/api/orgs/${fx.org.id}/events`, {
      token,
      body: {
        title: 'Quartet in the Greenhouse',
        description: 'Four players among the ferns.',
        timezone: 'America/Toronto',
        starts_at_local: fx.events.jazz.event.starts_at_local,
        ends_at_local: fx.events.jazz.event.ends_at_local,
        team_id: fx.teams.jazz.id,
      },
    });
    expectStatus(created, 201, 'create');
    const base = orgEventPath(fx.org.id, created.body.event.id);
    expectStatus(await api('POST', `${base}/ticket-types`, { token, body: { name: 'Bench Seat', price_cents: 2000, quantity: 12 } }), 201, 'ticket type');
    const published = await api('POST', `${base}/publish`, { token });
    expectStatus(published, 200, 'publish');
    assert.ok(published.body.event.status === 'published', 'published');
    assert.ok(published.body.event.team_id === fx.teams.jazz.id, 'team_id is on the published event');
  });
});
