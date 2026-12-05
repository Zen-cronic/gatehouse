// D41: the payload of each event type, and no ticket code in any of them.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { buyTickets, createOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { cancelEvent, checkIn, refundTickets } from '../helpers/door.mjs';
import {
  EVENT_KEYS, EVENT_TYPES, ORDER_KEYS, REFUND_KEYS, TICKET_KEYS_NO_CODE, TS, assertEnvelope, assertKeys, assertSigned, brief, delivery,
  mustRegister, sleep, startReceiver, waitUntil,
} from '../helpers/webhooks.mjs';

describe('webhook payloads', { ...delivery, concurrency: true }, () => {
  let rx;

  async function setup(label, opts) {
    const ctx = await setupPublishedEvent(opts);
    const path = `/hooks/${uniq(label)}`;
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), EVENT_TYPES);
    const ofType = (type, count = 1, timeoutMs = 15_000) =>
      waitUntil(() => {
        const found = rx.at(path).filter((h) => h.json?.type === type);
        return found.length >= count ? found : null;
      }, timeoutMs, `${count} ${type} on ${path}`);
    return { ...ctx, path, hook, ofType };
  }
  const noCodes = (hit, tickets) => {
    const text = hit.raw.toString('utf8');
    for (const t of tickets) assert.ok(!text.includes(t.code), `a ticket code is in the ${hit.json.type} body`);
  };

  before(async () => {
    rx = await startReceiver();
  });

  after(() => rx?.close());

  test('D41: order.refunded carries {order, refund}', async () => {
    const s = await setup('refunded');
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 2);
    const refund = await refundTickets(s.owner.token, s.org.id, bought.order.id, [bought.tickets[0].id]);
    assert.equal(refund.status, 201, brief(refund));
    const [hit] = await s.ofType('order.refunded');
    const body = assertEnvelope(hit, 'order.refunded');
    assert.deepEqual(Object.keys(body.data).sort(), ['order', 'refund']);
    assertKeys(body.data.order, ORDER_KEYS, 'order');
    assertKeys(body.data.refund, REFUND_KEYS, 'refund');
    assert.equal(body.data.order.id, bought.order.id);
    assert.equal(body.data.order.status, 'partially_refunded');
    assert.deepEqual(body.data.refund, refund.body.refund);
    assert.equal(body.data.refund.amount_cents, 2500);
    assert.deepEqual(body.data.refund.ticket_ids, [bought.tickets[0].id]);
    assertSigned(hit, s.hook.secret);
    noCodes(hit, bought.tickets);
    await sleep(1500);
    assert.equal((await s.ofType('order.refunded')).length, 1, 'one refund, one event');
  });

  test('D41: ticket.checked_in carries {ticket} without its code', async () => {
    const s = await setup('checkedin');
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
    const door = await checkIn(s.owner.token, s.org.id, s.event.id, bought.tickets[0].code);
    assert.equal(door.status, 200, brief(door));
    const [hit] = await s.ofType('ticket.checked_in');
    const body = assertEnvelope(hit, 'ticket.checked_in');
    assert.deepEqual(Object.keys(body.data), ['ticket']);
    const ticket = body.data.ticket;
    assertKeys(ticket, TICKET_KEYS_NO_CODE, 'ticket');
    assert.ok(!('code' in ticket), 'the ticket in a webhook has no code');
    assert.equal(ticket.id, bought.tickets[0].id);
    assert.equal(ticket.status, 'checked_in');
    assert.equal(ticket.checked_in_at, door.body.ticket.checked_in_at);
    assert.equal(ticket.holder_email, buyer.email);
    assertSigned(hit, s.hook.secret);
    noCodes(hit, bought.tickets);
  });

  test('a refused second check-in sends no second ticket.checked_in', async () => {
    const s = await setup('doubledoor');
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
    const scans = await Promise.all(Array.from({ length: 8 }, () => checkIn(s.owner.token, s.org.id, s.event.id, bought.tickets[0].code)));
    assert.equal(scans.filter((r) => r.status === 200).length, 1);
    await s.ofType('ticket.checked_in');
    await sleep(2000);
    assert.equal((await s.ofType('ticket.checked_in')).length, 1);
  });

  test('D41: event.cancelled carries {event}; each paid order also gets order.refunded', async () => {
    const s = await setup('cancelled');
    const buyerA = await registerUser();
    const buyerB = await registerUser();
    const a = await buyTickets(buyerA.token, s.event.id, s.ticketType.id, 2);
    const b = await buyTickets(buyerB.token, s.event.id, s.ticketType.id, 1);
    const cancelled = await cancelEvent(s.owner.token, s.org.id, s.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    const [hit] = await s.ofType('event.cancelled');
    const body = assertEnvelope(hit, 'event.cancelled');
    assert.deepEqual(Object.keys(body.data), ['event']);
    assertKeys(body.data.event, EVENT_KEYS, 'event');
    assert.equal(body.data.event.id, s.event.id);
    assert.equal(body.data.event.status, 'cancelled');
    assert.deepEqual(body.data.event, cancelled.body.event);
    assertSigned(hit, s.hook.secret);
    const refunds = await s.ofType('order.refunded', 2);
    await sleep(1500);
    assert.equal((await s.ofType('event.cancelled')).length, 1);
    assert.equal((await s.ofType('order.refunded', 2)).length, 2, 'D33: one order.refunded per paid order');
    assert.deepEqual(refunds.map((h) => h.json.data.order.id).sort(), [a.order.id, b.order.id].sort());
    for (const r of refunds) {
      assertEnvelope(r, 'order.refunded');
      assert.equal(r.json.data.order.status, 'refunded');
      assertKeys(r.json.data.refund, REFUND_KEYS, 'refund');
      noCodes(r, [...a.tickets, ...b.tickets]);
    }
  });

  test('D41: waitlist.promoted carries {order}, the pending order of the promoted user', async () => {
    const s = await setup('promoted', { quantity: 1 });
    const holder = await registerUser();
    const waiting = await registerUser();
    const held = await createOrder(holder.token, s.event.id, [{ ticket_type_id: s.ticketType.id, quantity: 1 }]);
    assert.equal(held.status, 201, brief(held));
    const joined = await api('POST', `/api/events/${s.event.id}/ticket-types/${s.ticketType.id}/waitlist`, { token: waiting.token });
    assert.equal(joined.status, 201, brief(joined));
    const released = await api('POST', `/api/orders/${held.body.order.id}/cancel`, { token: holder.token });
    assert.equal(released.status, 200, brief(released));
    const [hit] = await s.ofType('waitlist.promoted');
    const body = assertEnvelope(hit, 'waitlist.promoted');
    assert.deepEqual(Object.keys(body.data), ['order']);
    assertKeys(body.data.order, ORDER_KEYS, 'order');
    assert.equal(body.data.order.user_id, waiting.user.id);
    assert.equal(body.data.order.status, 'pending');
    assert.equal(body.data.order.event_id, s.event.id);
    assert.equal(body.data.order.total_cents, 2500);
    assert.match(body.data.order.expires_at, TS);
    assertSigned(hit, s.hook.secret);
    await sleep(1500);
    assert.equal(rx.at(s.path).filter((h) => h.json.type === 'order.paid').length, 0, 'a pending order is not order.paid');
  });

  test('every event of one org has its own id and a created_at in UTC', async () => {
    const s = await setup('ids');
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 2);
    await checkIn(s.owner.token, s.org.id, s.event.id, bought.tickets[0].code);
    await refundTickets(s.owner.token, s.org.id, bought.order.id, [bought.tickets[1].id]);
    await rx.waitFor(s.path, 3);
    await sleep(1500);
    const hits = rx.at(s.path);
    assert.deepEqual(hits.map((h) => h.json.type).sort(), ['order.paid', 'order.refunded', 'ticket.checked_in']);
    assert.equal(new Set(hits.map((h) => h.json.id)).size, 3);
    for (const h of hits) {
      assert.match(h.json.created_at, TS);
      assertSigned(h, s.hook.secret);
      noCodes(h, bought.tickets);
    }
  });
});
