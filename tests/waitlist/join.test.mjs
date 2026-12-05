// Waitlist: joining, its errors, the D34 check order, and who may join.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { expectError } from '../helpers/api.mjs';
import {
  registerUser,
  addMember,
  createEvent,
  createTicketType,
  publishEvent,
  setupPublishedEvent,
  localTime,
} from '../helpers/fixtures.mjs';
import { joinWaitlist, waitlistMe, cancelEvent, soldOutSetup } from '../helpers/refunds.mjs';

const UNKNOWN = '00000000-0000-4000-8000-000000000000';
let s; // sold-out event

before(async () => {
  s = await soldOutSetup({ quantity: 1 });
});

test('R-WJ1: joining a sold-out ticket type returns 201 with position 1, then 2', async () => {
  const t = await soldOutSetup({ quantity: 2 });
  const first = await registerUser();
  const second = await registerUser();
  const r1 = await joinWaitlist(first.token, t.event.id, t.ticketType.id);
  assert.equal(r1.status, 201, r1.text);
  assert.deepEqual(r1.body, { position: 1 });
  const r2 = await joinWaitlist(second.token, t.event.id, t.ticketType.id);
  assert.equal(r2.status, 201, r2.text);
  assert.deepEqual(r2.body, { position: 2 });
});

test('R-WJ2: a ticket type held by pending orders counts as sold out', async () => {
  const u = await registerUser();
  const res = await joinWaitlist(u.token, s.event.id, s.ticketType.id);
  assert.equal(res.status, 201, res.text);
  assert.equal(typeof res.body.position, 'number');
});

test('R-WJ3: joining twice returns 409 already_on_waitlist', async () => {
  const u = await registerUser();
  assert.equal((await joinWaitlist(u.token, s.event.id, s.ticketType.id)).status, 201);
  expectError(await joinWaitlist(u.token, s.event.id, s.ticketType.id), 409, 'already_on_waitlist');
});

test('R-WJ4: a ticket type with stock left returns 409 not_sold_out', async () => {
  const t = await setupPublishedEvent({ quantity: 3 });
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, t.event.id, t.ticketType.id), 409, 'not_sold_out');
  expectError(await waitlistMe(u.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

test('R-WJ5: no token returns 401 unauthenticated', async () => {
  expectError(await joinWaitlist(undefined, s.event.id, s.ticketType.id), 401, 'unauthenticated');
});

test('R-WJ6 D1: no token wins over an unknown event (401)', async () => {
  expectError(await joinWaitlist(undefined, UNKNOWN, UNKNOWN), 401, 'unauthenticated');
});

test('R-WJ7: an unknown event or ticket type returns 404', async () => {
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, UNKNOWN, s.ticketType.id), 404, 'not_found');
  expectError(await joinWaitlist(u.token, s.event.id, UNKNOWN), 404, 'not_found');
});

test('R-WJ8: a ticket type of another event returns 404', async () => {
  const other = await soldOutSetup({ quantity: 1 });
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, s.event.id, other.ticketType.id), 404, 'not_found');
});

test('R-WJ9: a draft event returns 404, even for its owner', async () => {
  const t = await setupPublishedEvent({ quantity: 1 });
  const draft = await createEvent(t.owner.token, t.org.id);
  const tt = await createTicketType(t.owner.token, t.org.id, draft.id, { quantity: 1 });
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, draft.id, tt.id), 404, 'not_found');
  expectError(await joinWaitlist(t.owner.token, draft.id, tt.id), 404, 'not_found');
});

test('R-WJ10: a cancelled event returns 404', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  assert.equal((await cancelEvent(t.owner.token, t.org.id, t.event.id)).status, 200);
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, t.event.id, t.ticketType.id), 404, 'not_found');
});

async function startedEvent() {
  const t = await setupPublishedEvent({ quantity: 1 });
  const ev = await createEvent(t.owner.token, t.org.id, {
    starts_at_local: localTime(-2, 10),
    ends_at_local: localTime(-2, 12),
  });
  const tt = await createTicketType(t.owner.token, t.org.id, ev.id, { quantity: 5 });
  await publishEvent(t.owner.token, t.org.id, ev.id);
  return { ...t, event: ev, ticketType: tt };
}

test('R-WJ11 D34: an event that has started returns 409 sales_closed, before not_sold_out', async () => {
  const t = await startedEvent();
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, t.event.id, t.ticketType.id), 409, 'sales_closed');
});

test('R-WJ12 D34: an unknown ticket type on a started event is still a 404', async () => {
  const t = await startedEvent();
  const u = await registerUser();
  expectError(await joinWaitlist(u.token, t.event.id, UNKNOWN), 404, 'not_found');
});

test('R-WJ14: owner and staff of the org may join like anyone else', async () => {
  const t = await soldOutSetup({ quantity: 1 });
  const staff = await registerUser();
  assert.equal((await addMember(t.owner.token, t.org.id, staff.email, 'staff')).status, 201);
  const a = await joinWaitlist(t.owner.token, t.event.id, t.ticketType.id);
  assert.equal(a.status, 201, a.text);
  const b = await joinWaitlist(staff.token, t.event.id, t.ticketType.id);
  assert.equal(b.status, 201, b.text);
  assert.deepEqual(b.body, { position: 2 });
});
