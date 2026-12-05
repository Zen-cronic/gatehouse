// The public routes: GET /api/events and GET /api/events/{eventId}.
// No token is needed, and only published events are shown.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { registerUser, createOrg, createEvent, createTicketType, publishEvent } from '../helpers/fixtures.mjs';
import {
  setupTeam, getEvent, cancelEvent, listAll, assertEventShape, assertTicketTypeShape, UNKNOWN_ID,
} from '../helpers/events.mjs';

let team;
let first;
let second;
let draft;
let cancelled;
let firstTicketTypes;

before(async () => {
  team = await setupTeam();
  const { owner, org } = team;
  first = await createEvent(owner.token, org.id, { title: 'Spring Plant Swap' });
  draft = await createEvent(owner.token, org.id, { title: 'Unannounced Plant Swap' });
  second = await createEvent(owner.token, org.id, { title: 'Autumn Plant Swap' });
  cancelled = await createEvent(owner.token, org.id, { title: 'Frosted Plant Swap' });
  firstTicketTypes = [
    await createTicketType(owner.token, org.id, first.id, { name: 'Table', price_cents: 4000, quantity: 12 }),
    await createTicketType(owner.token, org.id, first.id, { name: 'Browser', price_cents: 0, quantity: 300 }),
  ];
  await createTicketType(owner.token, org.id, draft.id);
  await createTicketType(owner.token, org.id, second.id);
  await createTicketType(owner.token, org.id, cancelled.id);
  first = await publishEvent(owner.token, org.id, first.id);
  second = await publishEvent(owner.token, org.id, second.id);
  await publishEvent(owner.token, org.id, cancelled.id);
  const res = await cancelEvent(owner.token, org.id, cancelled.id);
  assert.equal(res.status, 200, 'cancelling the fourth event');
});

test('the public list needs no token and returns { items, next_cursor }', async () => {
  const res = await api('GET', '/api/events');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.items));
  assert.ok(res.body.next_cursor === null || typeof res.body.next_cursor === 'string');
  assert.ok(res.body.items.length >= 1);
});

test('every event in the public list is published', async () => {
  const res = await api('GET', '/api/events?limit=100');
  assert.equal(res.status, 200);
  for (const item of res.body.items) {
    assertEventShape(item);
    assert.equal(item.status, 'published');
  }
});

test('?org={slug} limits the public list to that org\'s published events, oldest first', async () => {
  const res = await api('GET', `/api/events?org=${team.org.slug}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((e) => e.id), [first.id, second.id]);
  assert.equal(res.body.next_cursor, null);
  for (const item of res.body.items) {
    assertEventShape(item);
    assert.equal(item.org_id, team.org.id);
    assert.equal(item.status, 'published');
  }
});

test('the public list item is the event object members see', async () => {
  const res = await api('GET', `/api/events?org=${team.org.slug}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items[0], first);
});

test('?org with an unknown slug gives an empty list, not an error', async () => {
  const res = await api('GET', `/api/events?org=${uniq('no-such-org')}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
  assert.equal(res.body.next_cursor, null);
});

test('?org for an org that has only drafts gives an empty list', async () => {
  const founder = await registerUser({ name: 'Isidore Vanterpool' });
  const quiet = await createOrg(founder.token, { name: 'Backroom Rehearsal Club' });
  await createEvent(founder.token, quiet.id, { title: 'Not Yet Announced' });
  const res = await api('GET', `/api/events?org=${quiet.slug}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items, []);
});

test('the public list also answers a signed-in user who is not a member', async () => {
  const res = await api('GET', `/api/events?org=${team.org.slug}`, { token: team.outsider.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map((e) => e.id), [first.id, second.id]);
});

test('D2: an unknown query parameter on the public list is ignored', async () => {
  const res = await api('GET', `/api/events?org=${team.org.slug}&colour=blue`);
  assert.equal(res.status, 200);
  assert.equal(res.body.items.length, 2);
});

test('the public detail needs no token and returns { event, ticket_types }', async () => {
  const res = await api('GET', `/api/events/${first.id}`);
  assert.equal(res.status, 200);
  assertEventShape(res.body.event);
  assert.deepEqual(res.body.event, first);
  assert.ok(Array.isArray(res.body.ticket_types));
  assert.equal(res.body.ticket_types.length, 2);
  for (const tt of res.body.ticket_types) {
    assertTicketTypeShape(tt);
    assert.equal(tt.event_id, first.id);
  }
});

test('the public detail shows each ticket type with its price, quantity and remaining', async () => {
  const res = await api('GET', `/api/events/${first.id}`);
  assert.equal(res.status, 200);
  const byId = new Map(res.body.ticket_types.map((t) => [t.id, t]));
  for (const made of firstTicketTypes) {
    const shown = byId.get(made.id);
    assert.equal(shown.name, made.name);
    assert.equal(shown.price_cents, made.price_cents);
    assert.equal(shown.quantity, made.quantity);
    assert.equal(shown.remaining, made.quantity);
    assert.equal(shown.max_per_order, 10);
  }
});

test('the public detail matches what a member reads', async () => {
  const member = await getEvent(team.staff.token, team.org.id, first.id);
  const pub = await api('GET', `/api/events/${first.id}`);
  assert.deepEqual(pub.body.event, member.event);
  const byId = (a, b) => a.id.localeCompare(b.id);
  assert.deepEqual([...pub.body.ticket_types].sort(byId), [...member.ticket_types].sort(byId));
});

test('the public detail also answers signed-in users, member or not', async () => {
  for (const token of [team.outsider.token, team.rival.token, team.owner.token]) {
    const res = await api('GET', `/api/events/${first.id}`, { token });
    assert.equal(res.status, 200);
    assert.equal(res.body.event.id, first.id);
  }
});

test('a draft returns 404 not_found on the public detail', async () => {
  expectError(await api('GET', `/api/events/${draft.id}`), 404, 'not_found');
});

test('a cancelled event returns 404 not_found on the public detail', async () => {
  expectError(await api('GET', `/api/events/${cancelled.id}`), 404, 'not_found');
  expectError(await api('GET', `/api/events/${cancelled.id}`, { token: team.owner.token }), 404, 'not_found');
});

test('an unknown event returns 404 not_found on the public detail', async () => {
  expectError(await api('GET', `/api/events/${UNKNOWN_ID}`), 404, 'not_found');
  expectError(await api('GET', '/api/events/not-an-id'), 404, 'not_found');
});

test('the public responses carry no member-only data', async () => {
  const res = await api('GET', `/api/events/${first.id}`);
  assert.ok(!res.text.includes(team.owner.email));
  assert.ok(!res.text.includes(team.staff.email));
});

test('D5: the public routes are read-only', async () => {
  expectError(
    await api('PATCH', `/api/events/${first.id}`, { token: team.owner.token, body: { title: 'Through the side door' } }),
    404, 'not_found',
  );
  expectError(await api('DELETE', `/api/events/${first.id}`, { token: team.owner.token }), 404, 'not_found');
  const res = await api('GET', `/api/events/${first.id}`);
  assert.equal(res.body.event.title, first.title);
});
