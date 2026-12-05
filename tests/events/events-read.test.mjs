// Reading events as a member: the org's list and the event detail.
// Drafts are invisible outside the org.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser, createOrg, createEvent, createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import {
  setupTeam, eventsPath, eventPath, cancelEvent, listAll,
  assertEventShape, assertTicketTypeShape, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
let draft;
let published;
let cancelled;
let draftTicketType;

before(async () => {
  team = await setupTeam();
  const { owner, org } = team;
  draft = await createEvent(owner.token, org.id, { title: 'Draft: Rooftop Film Night' });
  published = await createEvent(owner.token, org.id, { title: 'Open: Rooftop Film Night' });
  cancelled = await createEvent(owner.token, org.id, { title: 'Called off: Rooftop Film Night' });
  draftTicketType = await createTicketType(owner.token, org.id, draft.id, { name: 'Balcony seat' });
  await createTicketType(owner.token, org.id, published.id, { name: 'Floor seat' });
  published = await publishEvent(owner.token, org.id, published.id);
  const res = await cancelEvent(owner.token, org.id, cancelled.id);
  assert.equal(res.status, 200, 'cancelling the third event');
  cancelled = res.body.event;
});

test('the org list returns { items, next_cursor } with events of every status', async () => {
  const res = await api('GET', eventsPath(team.org.id), { token: team.owner.token });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.items));
  assert.equal(res.body.next_cursor, null);
  const byId = new Map(res.body.items.map((e) => [e.id, e]));
  assert.equal(byId.get(draft.id)?.status, 'draft');
  assert.equal(byId.get(published.id)?.status, 'published');
  assert.equal(byId.get(cancelled.id)?.status, 'cancelled');
  for (const item of res.body.items) assertEventShape(item);
});

test('the org list holds only that org\'s events, oldest first', async () => {
  const res = await api('GET', eventsPath(team.org.id), { token: team.staff.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.slice(0, 3).map((e) => e.id), [draft.id, published.id, cancelled.id]);
  for (const item of res.body.items) assert.equal(item.org_id, team.org.id);
});

test('an org with no events lists an empty page', async () => {
  const founder = await registerUser({ name: 'Rosalind Achterberg' });
  const emptyOrg = await createOrg(founder.token, { name: 'Quiet Harbour Recitals' });
  const res = await api('GET', eventsPath(emptyOrg.id), { token: founder.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
  assert.equal(res.body.next_cursor, null);
});

test('the detail of a draft returns { event, ticket_types } to a member', async () => {
  const res = await api('GET', eventPath(team.org.id, draft.id), { token: team.staff.token });
  assert.equal(res.status, 200);
  assertEventShape(res.body.event);
  assert.equal(res.body.event.id, draft.id);
  assert.equal(res.body.event.status, 'draft');
  assert.ok(Array.isArray(res.body.ticket_types));
  assert.equal(res.body.ticket_types.length, 1);
  assertTicketTypeShape(res.body.ticket_types[0]);
  assert.equal(res.body.ticket_types[0].id, draftTicketType.id);
  assert.equal(res.body.ticket_types[0].event_id, draft.id);
  assert.equal(res.body.ticket_types[0].name, 'Balcony seat');
});

test('the detail of a published event is readable by a member', async () => {
  const res = await api('GET', eventPath(team.org.id, published.id), { token: team.owner.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'published');
  assert.equal(res.body.ticket_types.length, 1);
});

test('D23: the detail of a cancelled event is still readable by a member', async () => {
  const res = await api('GET', eventPath(team.org.id, cancelled.id), { token: team.staff.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.event.status, 'cancelled');
  assert.deepEqual(res.body.ticket_types, []);
});

test('an event with no ticket types has ticket_types: []', async () => {
  const bare = await createEvent(team.owner.token, team.org.id, { title: 'Bare Stage Rehearsal' });
  const res = await api('GET', eventPath(team.org.id, bare.id), { token: team.owner.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_types, []);
});

test('an event detail lists every ticket type of the event and no others', async () => {
  const event = await createEvent(team.owner.token, team.org.id, { title: 'Three Tier Gala' });
  const made = [];
  for (const name of ['Stalls', 'Circle', 'Gallery']) {
    made.push(await createTicketType(team.owner.token, team.org.id, event.id, { name }));
  }
  const res = await api('GET', eventPath(team.org.id, event.id), { token: team.owner.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.ticket_types.map((t) => t.id).sort(), made.map((t) => t.id).sort());
  assert.ok(!res.body.ticket_types.some((t) => t.id === draftTicketType.id));
});

test('a draft is 404 for a user who is not a member, on the org route', async () => {
  expectError(await api('GET', eventPath(team.org.id, draft.id), { token: team.outsider.token }), 404, 'not_found');
});

test('a draft is 404 on the public detail route, with or without a token', async () => {
  expectError(await api('GET', `/api/events/${draft.id}`), 404, 'not_found');
  expectError(await api('GET', `/api/events/${draft.id}`, { token: team.outsider.token }), 404, 'not_found');
});

test('a draft is 404 on the public detail route even for the org owner', async () => {
  expectError(await api('GET', `/api/events/${draft.id}`, { token: team.owner.token }), 404, 'not_found');
});

test('drafts and cancelled events are not in the public list of the org', async () => {
  const items = await listAll(`/api/events?org=${team.org.slug}`);
  const ids = items.map((e) => e.id);
  assert.ok(ids.includes(published.id));
  assert.ok(!ids.includes(draft.id));
  assert.ok(!ids.includes(cancelled.id));
});

test('an unknown event id returns 404 not_found', async () => {
  expectError(await api('GET', eventPath(team.org.id, UNKNOWN_ID), { token: team.owner.token }), 404, 'not_found');
});

test('an event id that is not an id at all returns 404 not_found', async () => {
  expectError(await api('GET', eventPath(team.org.id, 'not-an-id'), { token: team.owner.token }), 404, 'not_found');
  expectError(await api('GET', eventPath(team.org.id, "1' OR '1'='1"), { token: team.owner.token }), 404, 'not_found');
});

test('an unknown org id returns 404 not_found', async () => {
  expectError(await api('GET', eventsPath(UNKNOWN_ID), { token: team.owner.token }), 404, 'not_found');
  expectError(await api('GET', eventsPath('not-an-id'), { token: team.owner.token }), 404, 'not_found');
});

test('an event read through another org\'s path returns 404 not_found', async () => {
  // The rival owns rivalOrg, and the event belongs to org.
  expectError(await api('GET', eventPath(team.rivalOrg.id, draft.id), { token: team.rival.token }), 404, 'not_found');
  expectError(await api('GET', eventPath(team.rivalOrg.id, published.id), { token: team.rival.token }), 404, 'not_found');
});

test('the rival org\'s list does not show this org\'s events', async () => {
  const res = await api('GET', eventsPath(team.rivalOrg.id), { token: team.rival.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
});
