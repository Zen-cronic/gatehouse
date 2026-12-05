// Who may use the door routes: no token, non-members, another org's owner, staff, owner.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, expectError } from '../helpers/api.mjs';
import { buyTickets, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { HEADER, allAttendees, brief, checkIn, eventPath, fileForm, guestRow, setupDoor, tinyPng, toCsv } from '../helpers/door.mjs';

describe('door routes: access', () => {
  let ctx;
  let rival;
  let buyer;
  let tickets;
  let next = 0;

  // One call per door route. A check-in moves on to the next ticket once it succeeds.
  const routes = (orgId, eventId) => [
    ['check-in', 200, async (token) => {
      const res = await checkIn(token, orgId, eventId, tickets[next].code);
      if (res.status === 200) next += 1;
      return res;
    }],
    ['attendees', 200, (token) => api('GET', `${eventPath(orgId, eventId)}/attendees`, { token })],
    ['attendees import', 200, (token) => api('POST', `${eventPath(orgId, eventId)}/attendees/import`, {
      token, form: fileForm(toCsv([HEADER, guestRow('Philippa Onyango')])),
    })],
    ['attendees.csv', 200, (token) => api('GET', `${eventPath(orgId, eventId)}/attendees.csv`, { token })],
    ['cover upload', 200, (token) => api('PUT', `${eventPath(orgId, eventId)}/cover`, {
      token, form: fileForm(tinyPng(), { filename: 'cover.png', type: 'image/png' }),
    })],
  ];

  before(async () => {
    ctx = await setupDoor({ quantity: 60 });
    rival = await setupPublishedEvent();
    buyer = await registerUser();
    ({ tickets } = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 10));
  });

  test('no token: 401 unauthenticated on every route', async () => {
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(undefined);
      assert.equal(res.status, 401, `${name}: ${brief(res)}`);
      expectError(res, 401, 'unauthenticated');
    }
  });

  test('a token the server never issued: 401 unauthenticated', async () => {
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(`${randomUUID()}${randomUUID()}`);
      assert.equal(res.status, 401, `${name}: ${brief(res)}`);
      expectError(res, 401, 'unauthenticated');
    }
  });

  test('a token after logout: 401 unauthenticated', async () => {
    const leaver = await registerUser();
    assert.equal((await api('POST', '/api/auth/logout', { token: leaver.token })).status, 204);
    expectError(await api('GET', `${eventPath(ctx.org.id, ctx.event.id)}/attendees`, { token: leaver.token }), 401, 'unauthenticated');
  });

  test('a user who is not a member: 404 not_found on every route', async () => {
    const stranger = await registerUser();
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(stranger.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
      expectError(res, 404, 'not_found');
    }
  });

  test('the buyer of a ticket is not a member: 404 not_found on every route', async () => {
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(buyer.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
      expectError(res, 404, 'not_found');
    }
  });

  test('the owner of another org: 404 not_found on every route, never 403', async () => {
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(rival.owner.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
      expectError(res, 404, 'not_found');
    }
  });

  test('another org\'s event under your own org id: 404 not_found', async () => {
    for (const [name, , call] of routes(rival.org.id, ctx.event.id)) {
      const res = await call(rival.owner.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
      expectError(res, 404, 'not_found');
    }
    for (const [name, , call] of routes(ctx.org.id, rival.event.id)) {
      const res = await call(ctx.owner.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
      expectError(res, 404, 'not_found');
    }
  });

  test('refused callers changed nothing', async () => {
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(items.length, 10, 'no ticket was imported by a refused caller');
    assert.ok(items.every((a) => a.status === 'valid'), 'no ticket was checked in by a refused caller');
    const event = await api('GET', eventPath(ctx.org.id, ctx.event.id), { token: ctx.owner.token });
    assert.equal(event.body.event.cover_url, null, 'no cover was set by a refused caller');
  });

  test('a staff member may use every route', async () => {
    for (const [name, ok, call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(ctx.staff.token);
      assert.equal(res.status, ok, `${name}: ${brief(res)}`);
    }
  });

  test('an owner may use every route', async () => {
    for (const [name, ok, call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(ctx.owner.token);
      assert.equal(res.status, ok, `${name}: ${brief(res)}`);
    }
  });

  test('a member who was removed loses access: 404 not_found', async () => {
    const removed = await api('DELETE', `/api/orgs/${ctx.org.id}/members/${ctx.staff.user.id}`, { token: ctx.owner.token });
    assert.equal(removed.status, 204, brief(removed));
    for (const [name, , call] of routes(ctx.org.id, ctx.event.id)) {
      const res = await call(ctx.staff.token);
      assert.equal(res.status, 404, `${name}: ${brief(res)}`);
    }
  });
});
