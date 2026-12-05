// Addendum A rule 9: buyers' access to their own orders and tickets is not
// affected by teams. A staff member who cannot see an event as staff still
// buys for it and reads their own order and tickets.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, brief } from '../helpers/api.mjs';
import { buyTickets, createOrder, payOrder } from '../helpers/fixtures.mjs';
import {
  HEADER, allAttendees, checkIn, eventPath, importCsv, toCsv,
} from '../helpers/door.mjs';
import { EVENT_KEYS, setupTeamOrg } from '../helpers/teams.mjs';
import { eventDetail, expectCode, expectNotFound, expectStatus } from '../helpers/team-access.mjs';

// Every item of one of the caller's own lists, following the cursor.
async function mine(token, path) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const res = await api('GET', `${path}?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    expectStatus(res, 200, path);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (cursor === null) return items;
  }
  throw new Error(`${path} never ended`);
}

// [user, event they cannot see as staff].
const CASES = [
  ['memberMusic', 'sports'],
  ['memberJazz', 'toronto'],
  ['memberSports', 'ottawa'],
  ['leadMusic', 'sports'],
];

describe('team access: buyers are unaffected', () => {
  let fx;
  // Per case: what the restricted staff member bought.
  const bought = {};

  before(async () => {
    fx = await setupTeamOrg({ tickets: 1 });
    for (const [userKey, eventKey] of CASES) {
      const target = fx.events[eventKey];
      bought[`${userKey}:${eventKey}`] = await buyTickets(fx.users[userKey].token, target.event.id, target.ticketType.id, 2);
    }
  });

  for (const [userKey, eventKey] of CASES) {
    const key = `${userKey}:${eventKey}`;

    test(`rule 9: ${userKey} cannot see the ${eventKey} event as staff, and still reads their own order for it: 200 with the tickets`, async () => {
      const { token } = fx.users[userKey];
      expectNotFound(await eventDetail(token, fx.org.id, fx.events[eventKey].event.id), 'the org event route');
      const res = await api('GET', `/api/orders/${bought[key].order.id}`, { token });
      expectStatus(res, 200, 'their own order');
      assert.ok(res.body.order.id === bought[key].order.id && res.body.order.status === 'paid', `the paid order: ${brief(res)}`);
      assert.ok(res.body.order.event_id === fx.events[eventKey].event.id, `the order is for the hidden event: ${brief(res)}`);
      assert.ok(Array.isArray(res.body.tickets) && res.body.tickets.length === 2, `both tickets are returned: ${brief(res)}`);
      assert.ok(res.body.tickets.every((t) => typeof t.code === 'string' && t.code.length > 0), `each ticket has its code: ${brief(res)}`);
    });

    test(`rule 9: ${userKey} finds that order in their own order list`, async () => {
      const orders = await mine(fx.users[userKey].token, '/api/me/orders');
      assert.ok(orders.some((o) => o.id === bought[key].order.id), 'the order is in /api/me/orders');
    });

    test(`rule 9: ${userKey} finds those tickets in their own ticket list`, async () => {
      const tickets = await mine(fx.users[userKey].token, '/api/me/tickets');
      const ids = new Set(tickets.map((t) => t.id));
      assert.ok(bought[key].tickets.every((t) => ids.has(t.id)), 'both tickets are in /api/me/tickets');
    });

    test(`rule 8: holding a ticket gives ${userKey} no door access: scanning their own ticket at the ${eventKey} event is 404`, async () => {
      const res = await checkIn(fx.users[userKey].token, fx.org.id, fx.events[eventKey].event.id, bought[key].tickets[0].code);
      expectNotFound(res, 'check-in of their own ticket');
      const list = await api('GET', `${eventPath(fx.org.id, fx.events[eventKey].event.id)}/attendees`, { token: fx.users[userKey].token });
      expectNotFound(list, 'the attendee list');
    });
  }

  test('rule 9: a restricted staff member pays, is declined on, and cancels their own pending orders for an event they cannot see', async () => {
    const { token } = fx.users.memberJazz;
    const target = fx.events.sports;
    const line = [{ ticket_type_id: target.ticketType.id, quantity: 1 }];

    const first = await createOrder(token, target.event.id, line);
    expectStatus(first, 201, 'create the first order');
    assert.ok(first.body.order.status === 'pending', `the order is pending: ${brief(first)}`);
    const read = await api('GET', `/api/orders/${first.body.order.id}`, { token });
    expectStatus(read, 200, 'read the pending order');
    expectCode(await payOrder(token, first.body.order.id, '4000000000000002'), 402, 'payment_declined', 'declined card');
    const paid = await payOrder(token, first.body.order.id);
    expectStatus(paid, 200, 'pay');
    assert.ok(paid.body.order.status === 'paid' && paid.body.tickets.length === 1, `paid with one ticket: ${brief(paid)}`);

    const second = await createOrder(token, target.event.id, line);
    expectStatus(second, 201, 'create the second order');
    const cancelled = await api('POST', `/api/orders/${second.body.order.id}/cancel`, { token });
    expectStatus(cancelled, 200, 'cancel');
    assert.ok(cancelled.body.order.status === 'cancelled', `the order is cancelled: ${brief(cancelled)}`);
  });

  test('rule 9: a ticket imported for a restricted staff member on an event they cannot see is in their own ticket list', async () => {
    const person = fx.users.memberMusic;
    const target = fx.events.ottawa;
    const res = await importCsv(fx.owner.token, fx.org.id, target.event.id, toCsv([HEADER, [person.email, person.name, 'General Admission']]));
    expectStatus(res, 200, 'owner imports the guest');
    assert.ok(res.body.imported === 1, `one row imported: ${brief(res)}`);
    const attendees = await allAttendees(fx.owner.token, fx.org.id, target.event.id);
    const ticket = attendees.find((t) => t.holder_email === person.email.toLowerCase());
    assert.ok(ticket, 'the owner sees the imported ticket');
    const tickets = await mine(person.token, '/api/me/tickets');
    assert.ok(tickets.some((t) => t.id === ticket.id), 'the ticket is in /api/me/tickets');
    expectNotFound(await eventDetail(person.token, fx.org.id, target.event.id), 'the org event route stays hidden');
  });

  test('rule 9: a buyer who is in no org reads their own order and tickets for every event, whatever its team', async () => {
    const { token } = fx.buyer;
    const tickets = await mine(token, '/api/me/tickets');
    const orders = await mine(token, '/api/me/orders');
    for (const key of EVENT_KEYS) {
      const { order, tickets: held } = fx.events[key];
      const res = await api('GET', `/api/orders/${order.id}`, { token });
      expectStatus(res, 200, `order for the ${key} event`);
      assert.ok(res.body.tickets.length === 1, `the ticket for the ${key} event: ${brief(res)}`);
      assert.ok(orders.some((o) => o.id === order.id), `the ${key} order is in /api/me/orders`);
      assert.ok(tickets.some((t) => t.id === held[0].id), `the ${key} ticket is in /api/me/tickets`);
    }
  });

  test('rule 9: a staff member in teams buys for an event they do cover, and reads the order as its buyer', async () => {
    const { token } = fx.users.memberMusic;
    const target = fx.events.jazz;
    const { order } = await buyTickets(token, target.event.id, target.ticketType.id, 1);
    const res = await api('GET', `/api/orders/${order.id}`, { token });
    expectStatus(res, 200, 'their own order');
    assert.ok(res.body.order.user_id === fx.users.memberMusic.id, `they are the buyer: ${brief(res)}`);
  });
});
