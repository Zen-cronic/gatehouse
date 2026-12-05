// Who may call each route in this area: no token, a user who is not a member,
// the owner of another org, staff and owner. Cross-tenant access is always 404.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, addMember, createEvent, createTicketType } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventBody, ticketTypeBody, eventsPath, eventPath, ticketTypesPath, ticketTypePath, getEvent,
} from '../helpers/events.mjs';

let team;
// One draft with one ticket type that nobody is allowed to change.
let event;
let ticketType;
// The rival's own event, for paths that mix two orgs.
let rivalEvent;

before(async () => {
  team = await setupTeam();
  event = await createEvent(team.owner.token, team.org.id, { title: 'Members Only Preview' });
  ticketType = await createTicketType(team.owner.token, team.org.id, event.id, { name: 'Preview pass' });
  rivalEvent = await createEvent(team.rival.token, team.rivalOrg.id, { title: 'Rival Showcase' });
});

// Each route takes a token and the ids to put in the path.
// `staff` and `owner` are the statuses a staff member and an owner get on a fresh draft.
const routes = [
  {
    name: 'POST /orgs/{orgId}/events',
    call: (token, c) => api('POST', eventsPath(c.orgId), { token, body: eventBody() }),
    staff: 201, owner: 201, usesEvent: false,
  },
  {
    name: 'GET /orgs/{orgId}/events',
    call: (token, c) => api('GET', eventsPath(c.orgId), { token }),
    staff: 200, owner: 200, usesEvent: false,
  },
  {
    name: 'GET /orgs/{orgId}/events/{eventId}',
    call: (token, c) => api('GET', eventPath(c.orgId, c.eventId), { token }),
    staff: 200, owner: 200, usesEvent: true,
  },
  {
    name: 'PATCH /orgs/{orgId}/events/{eventId}',
    call: (token, c) => api('PATCH', eventPath(c.orgId, c.eventId), { token, body: { title: 'Taken Over' } }),
    staff: 200, owner: 200, usesEvent: true,
  },
  {
    name: 'POST .../ticket-types',
    call: (token, c) => api('POST', ticketTypesPath(c.orgId, c.eventId), { token, body: ticketTypeBody({ name: 'Slipped in' }) }),
    staff: 201, owner: 201, usesEvent: true,
  },
  {
    name: 'PATCH .../ticket-types/{ttId}',
    call: (token, c) => api('PATCH', ticketTypePath(c.orgId, c.eventId, c.ttId), { token, body: { price_cents: 1 } }),
    staff: 200, owner: 200, usesEvent: true,
  },
  {
    name: 'POST .../publish',
    call: (token, c) => api('POST', `${eventPath(c.orgId, c.eventId)}/publish`, { token }),
    staff: 200, owner: 200, usesEvent: true,
  },
  {
    name: 'POST .../cancel',
    call: (token, c) => api('POST', `${eventPath(c.orgId, c.eventId)}/cancel`, { token }),
    staff: 403, owner: 200, usesEvent: true,
  },
];

const shared = () => ({ orgId: team.org.id, eventId: event.id, ttId: ticketType.id });

// A fresh draft with a ticket type, for the calls that are allowed to change it.
async function freshIds() {
  const made = await createEvent(team.owner.token, team.org.id, { title: 'Working Draft' });
  const tt = await createTicketType(team.owner.token, team.org.id, made.id);
  return { orgId: team.org.id, eventId: made.id, ttId: tt.id };
}

for (const route of routes) {
  test(`${route.name}: no token returns 401 unauthenticated`, async () => {
    expectError(await route.call(undefined, shared()), 401, 'unauthenticated');
  });

  test(`${route.name}: a token the server never issued returns 401 unauthenticated`, async () => {
    expectError(await route.call('not-a-real-token', shared()), 401, 'unauthenticated');
  });

  test(`${route.name}: a user who is not a member gets 404 not_found`, async () => {
    expectError(await route.call(team.outsider.token, shared()), 404, 'not_found');
  });

  test(`${route.name}: the owner of another org gets 404 not_found, never 403`, async () => {
    expectError(await route.call(team.rival.token, shared()), 404, 'not_found');
  });

  if (route.usesEvent) {
    test(`${route.name}: another org's event under the caller's own org path is 404 not_found`, async () => {
      // The rival owns rivalOrg, so the org in the path is visible; the event is not theirs.
      const mixed = { orgId: team.rivalOrg.id, eventId: event.id, ttId: ticketType.id };
      expectError(await route.call(team.rival.token, mixed), 404, 'not_found');
    });

    test(`${route.name}: the caller's own event under another org's path is 404 not_found`, async () => {
      const mixed = { orgId: team.org.id, eventId: rivalEvent.id, ttId: ticketType.id };
      expectError(await route.call(team.rival.token, mixed), 404, 'not_found');
    });
  }

  test(`${route.name}: staff get ${route.staff}`, async () => {
    const res = await route.call(team.staff.token, await freshIds());
    if (route.staff === 403) expectError(res, 403, 'forbidden');
    else assert.equal(res.status, route.staff);
  });

  test(`${route.name}: an owner gets ${route.owner}`, async () => {
    const res = await route.call(team.owner.token, await freshIds());
    assert.equal(res.status, route.owner);
  });
}

test('another org\'s ticket type under the caller\'s own event is 404 not_found', async () => {
  const path = ticketTypePath(team.rivalOrg.id, rivalEvent.id, ticketType.id);
  expectError(await api('PATCH', path, { token: team.rival.token, body: { price_cents: 1 } }), 404, 'not_found');
});

test('a user removed from the org loses access with 404 not_found', async () => {
  const leaver = await registerUser({ name: 'Evander Whitlock' });
  const added = await addMember(team.owner.token, team.org.id, leaver.email, 'staff');
  assert.equal(added.status, 201);
  assert.equal((await api('GET', eventPath(team.org.id, event.id), { token: leaver.token })).status, 200);
  const removed = await api('DELETE', `/api/orgs/${team.org.id}/members/${leaver.user.id}`, { token: team.owner.token });
  assert.equal(removed.status, 204);
  expectError(await api('GET', eventPath(team.org.id, event.id), { token: leaver.token }), 404, 'not_found');
  expectError(
    await api('PATCH', eventPath(team.org.id, event.id), { token: leaver.token, body: { title: 'One Last Edit' } }),
    404, 'not_found',
  );
});

// Runs last in this file: nothing above was allowed to change the shared event.
test('the refused calls changed nothing', async () => {
  const read = await getEvent(team.owner.token, team.org.id, event.id);
  assert.deepEqual(read.event, event);
  assert.deepEqual(read.ticket_types, [ticketType]);
  const rivalList = await api('GET', eventsPath(team.rivalOrg.id), { token: team.rival.token });
  assert.deepEqual(rivalList.body.items.map((e) => e.id), [rivalEvent.id]);
});
