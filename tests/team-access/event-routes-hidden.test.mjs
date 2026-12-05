// Addendum A rule 8: an event a staff member cannot see is 404, not 403, on
// every org event route: detail, update, publish, cancel and the ticket type
// routes. Nothing changes on the event.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { setupTeamOrg } from '../helpers/teams.mjs';
import { expectNotFound, expectStatus, orgEventPath } from '../helpers/team-access.mjs';

// [user, event they cannot see, why].
const HIDDEN = [
  ['memberMusic', 'toronto', 'up the tree'],
  ['memberMusic', 'sports', 'sideways'],
  ['memberMusic', 'ottawa', 'another root'],
  ['memberJazz', 'music', 'up the tree'],
  ['memberSports', 'jazz', 'sideways and down'],
  ['leadMusic', 'toronto', 'up the tree, for a lead'],
  ['leadToronto', 'ottawa', 'another root, for a lead'],
  ['leadOttawaMemberMusic', 'sports', 'outside both of their teams'],
];

// One call per org event route, each with a body that would be accepted.
const ROUTES = [
  ['detail', (token, base) => api('GET', base, { token })],
  ['update', (token, base) => api('PATCH', base, { token, body: { title: 'Renamed From Outside The Team' } })],
  ['publish', (token, base) => api('POST', `${base}/publish`, { token })],
  ['cancel', (token, base) => api('POST', `${base}/cancel`, { token })],
  ['ticket type create', (token, base) => api('POST', `${base}/ticket-types`, {
    token, body: { name: 'Balcony Row', price_cents: 1500, quantity: 5 },
  })],
  ['ticket type update', (token, base, ttId) => api('PATCH', `${base}/ticket-types/${ttId}`, {
    token, body: { price_cents: 100 },
  })],
];

describe('team access: org event routes for an event the caller cannot see', () => {
  let fx;

  before(async () => {
    fx = await setupTeamOrg({ tickets: 0 });
  });

  for (const [userKey, eventKey, why] of HIDDEN) {
    for (const [routeName, call] of ROUTES) {
      test(`rule 8: ${userKey} on the ${eventKey} event (${why}), ${routeName}: 404 not_found`, async () => {
        const target = fx.events[eventKey];
        const res = await call(fx.users[userKey].token, orgEventPath(fx.org.id, target.event.id), target.ticketType.id);
        expectNotFound(res, `${userKey} ${routeName}`);
      });
    }
  }

  test('rule 8: nothing changed on the hidden events: title, status and ticket types are as they were', async () => {
    for (const eventKey of new Set(HIDDEN.map(([, key]) => key))) {
      const target = fx.events[eventKey];
      const res = await api('GET', orgEventPath(fx.org.id, target.event.id), { token: fx.owner.token });
      expectStatus(res, 200, `owner reads ${eventKey}`);
      assert.ok(res.body.event.title === target.event.title, `${eventKey}: the title is unchanged`);
      assert.ok(res.body.event.status === 'published', `${eventKey}: still published`);
      assert.ok(res.body.ticket_types.length === 1, `${eventKey}: still one ticket type`);
      assert.ok(res.body.ticket_types[0].price_cents === target.ticketType.price_cents, `${eventKey}: the price is unchanged`);
    }
  });

  test('D1: 404 comes before 400: a body that would be refused still answers 404 on a hidden event', async () => {
    const { token } = fx.users.memberMusic;
    const base = orgEventPath(fx.org.id, fx.events.sports.event.id);
    expectNotFound(await api('PATCH', base, { token, body: { title: '' } }), 'update with an empty title');
    expectNotFound(await api('PATCH', base, { token, body: { no_such_field: true } }), 'update with an unknown field');
    expectNotFound(await api('PATCH', base, { token, body: '{not json' }), 'update with malformed JSON');
    expectNotFound(await api('POST', `${base}/ticket-types`, { token, body: { name: 'Balcony Row' } }), 'ticket type with fields missing');
    expectNotFound(
      await api('PATCH', `${base}/ticket-types/${fx.events.sports.ticketType.id}`, { token, body: { quantity: 0 } }),
      'ticket type with quantity 0',
    );
  });

  test('rule 8: 404 comes before 403: a staff member cancelling a hidden event gets 404, and 403 on one they can see', async () => {
    const { token } = fx.users.memberMusic;
    expectNotFound(await api('POST', `${orgEventPath(fx.org.id, fx.events.sports.event.id)}/cancel`, { token }), 'hidden event');
    const seen = await api('POST', `${orgEventPath(fx.org.id, fx.events.music.event.id)}/cancel`, { token });
    assert.ok(seen.status === 403 && seen.body?.error?.code === 'forbidden', `expected 403 forbidden on a visible event, got ${brief(seen)}`);
  });

  test('rule 8: a ticket type of a hidden event is 404 under an event the caller can see', async () => {
    const res = await api(
      'PATCH',
      `${orgEventPath(fx.org.id, fx.events.music.event.id)}/ticket-types/${fx.events.sports.ticketType.id}`,
      { token: fx.users.memberMusic.token, body: { price_cents: 100 } },
    );
    expectNotFound(res, 'ticket type of the Sports event under the Music event');
  });

  test('rule 8: a hidden event answers like one that does not exist, on a write route too', async () => {
    const { token } = fx.users.memberJazz;
    const hidden = await api('PATCH', orgEventPath(fx.org.id, fx.events.music.event.id), { token, body: { title: 'Renamed From Below' } });
    const missing = await api('PATCH', orgEventPath(fx.org.id, '00000000-0000-4000-8000-000000000000'), { token, body: { title: 'Renamed From Below' } });
    expectNotFound(hidden, 'hidden');
    expectNotFound(missing, 'missing');
    assert.ok(hidden.body.error.message === missing.body.error.message, `the two messages are the same: ${brief(hidden)}`);
  });
});
