// Check-in by ticket code: who may check in, repeats, void tickets, wrong event.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { buyTickets, createEvent, createTicketType, publishEvent, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { TICKET_KEYS, TS, allAttendees, assertKeys, brief, cancelEvent, checkIn, eventPath, refundTickets, setupDoor } from '../helpers/door.mjs';

describe('check-in', () => {
  let ctx;
  let buyer;
  let order;
  let tickets;

  before(async () => {
    ctx = await setupDoor({ quantity: 40 });
    buyer = await registerUser({ name: 'Marisol Etxeberria' });
    ({ order, tickets } = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 8));
  });

  test('an owner checks in a valid ticket: 200 {ticket} with status checked_in', async () => {
    const t = tickets[0];
    const started = Date.now();
    const res = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, t.code);
    assert.equal(res.status, 200, brief(res));
    const ticket = res.body.ticket;
    assertKeys(ticket, TICKET_KEYS, 'ticket');
    if ('seat' in ticket) assert.equal(ticket.seat, null, 'an ordinary ticket has no seat');
    assert.equal(ticket.id, t.id);
    assert.equal(ticket.event_id, ctx.event.id);
    assert.equal(ticket.ticket_type_id, ctx.ticketType.id);
    assert.equal(ticket.status, 'checked_in');
    assert.equal(ticket.holder_email, buyer.email);
    assert.match(ticket.checked_in_at, TS, 'D3: checked_in_at is UTC with whole seconds');
    const at = Date.parse(ticket.checked_in_at);
    assert.ok(at >= started - 5000 && at <= Date.now() + 5000, `checked_in_at ${ticket.checked_in_at} is not now`);
  });

  test('a staff member may check in a ticket', async () => {
    const res = await checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, tickets[1].code);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.ticket.status, 'checked_in');
    assert.equal(res.body.ticket.id, tickets[1].id);
  });

  test('a second check-in of the same ticket: 409 already_checked_in', async () => {
    const first = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[2].code);
    assert.equal(first.status, 200, brief(first));
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[2].code), 409, 'already_checked_in');
    expectError(await checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, tickets[2].code), 409, 'already_checked_in');
  });

  test('the first checked_in_at is kept after a refused second check-in', async () => {
    const first = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[3].code);
    assert.equal(first.status, 200, brief(first));
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[3].code), 409, 'already_checked_in');
    const listed = (await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id)).find((a) => a.id === tickets[3].id);
    assert.equal(listed.status, 'checked_in');
    assert.equal(listed.checked_in_at, first.body.ticket.checked_in_at);
  });

  test('a refunded ticket is void: 409 ticket_void', async () => {
    const refund = await refundTickets(ctx.owner.token, ctx.org.id, order.id, [tickets[4].id]);
    assert.equal(refund.status, 201, brief(refund));
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[4].code), 409, 'ticket_void');
  });

  test('an unknown code: 404 not_found', async () => {
    const unknown = tickets[5].code.split('').reverse().join('') + 'zz';
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, unknown), 404, 'not_found');
  });

  test('a code from another event of the same org: 404, and the ticket stays valid', async () => {
    const other = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Lakeside Folk Night' });
    await createTicketType(ctx.owner.token, ctx.org.id, other.id);
    await publishEvent(ctx.owner.token, ctx.org.id, other.id);
    expectError(await checkIn(ctx.owner.token, ctx.org.id, other.id, tickets[5].code), 404, 'not_found');
    const res = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[5].code);
    assert.equal(res.status, 200, brief(res));
  });

  test('a code from another org is a 404 at this door, and this org cannot be used at theirs', async () => {
    const rival = await setupPublishedEvent();
    const guest = await registerUser();
    const theirs = await buyTickets(guest.token, rival.event.id, rival.ticketType.id, 1);
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, theirs.tickets[0].code), 404, 'not_found');
    expectError(await checkIn(rival.owner.token, rival.org.id, rival.event.id, tickets[6].code), 404, 'not_found');
    expectError(await checkIn(rival.owner.token, ctx.org.id, ctx.event.id, tickets[6].code), 404, 'not_found');
    const still = (await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id)).find((a) => a.id === tickets[6].id);
    assert.equal(still.status, 'valid');
  });

  test('the buyer sees the check-in on the order', async () => {
    const res = await checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, tickets[7].code);
    assert.equal(res.status, 200, brief(res));
    const seen = await api('GET', `/api/orders/${order.id}`, { token: buyer.token });
    assert.equal(seen.status, 200, brief(seen));
    const mine = seen.body.tickets.find((t) => t.id === tickets[7].id);
    assert.equal(mine.status, 'checked_in');
    assert.equal(mine.checked_in_at, res.body.ticket.checked_in_at);
  });

  test('a missing code: 400 validation_error', async () => {
    const res = await api('POST', `${eventPath(ctx.org.id, ctx.event.id)}/check-in`, { token: ctx.owner.token, body: {} });
    expectError(res, 400, 'validation_error');
  });

  test('a code that is not a string: 400 validation_error', async () => {
    for (const code of [12345, true, null, ['a'], { code: 'a' }]) {
      expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, code), 400, 'validation_error');
    }
  });

  test('D2: an unknown field in the body: 400 validation_error', async () => {
    const res = await api('POST', `${eventPath(ctx.org.id, ctx.event.id)}/check-in`, {
      token: ctx.owner.token,
      body: { code: 'whatever', force: true },
    });
    expectError(res, 400, 'validation_error');
  });
});

describe('check-in after an event is cancelled', () => {
  test('every ticket of a cancelled event is void: 409 ticket_void, checked-in tickets included', async () => {
    const ctx = await setupDoor();
    const buyer = await registerUser();
    const { tickets } = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 2);
    const first = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[0].code);
    assert.equal(first.status, 200, brief(first));
    const cancelled = await cancelEvent(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[1].code), 409, 'ticket_void');
    expectError(await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, tickets[0].code), 409, 'ticket_void');
  });
});
