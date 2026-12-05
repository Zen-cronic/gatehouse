// Delivery of order.paid to a local receiver: method, body, signature, one delivery per payment.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { buyTickets, createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import {
  ATTEMPT_KEYS, ORDER_KEYS, TS, WEBHOOK_TEST_HOST, allDeliveries, assertEnvelope, assertKeys, assertSigned, brief, delivery, mustRegister,
  signatureFor, sleep, startReceiver, waitUntil,
} from '../helpers/webhooks.mjs';

describe('order.paid delivery', delivery, () => {
  let rx;
  let ctx;
  let hook;
  let buyer;
  let bought;
  let hit;
  const path = `/hooks/${uniq('paid')}`;

  before(async () => {
    rx = await startReceiver();
    ctx = await setupPublishedEvent({ quantity: 50 });
    hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    buyer = await registerUser({ name: 'Florentyna Achieng' });
    bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 2);
    [hit] = await rx.waitFor(path, 1);
  });

  after(() => rx?.close());

  test('a paid order is sent to the receiver as a POST with a JSON body', () => {
    assert.equal(hit.method, 'POST');
    assert.match(hit.headers['content-type'], /^application\/json\b/);
    assert.ok(hit.json, 'the body parses as JSON');
  });

  test('the body is {id, type, created_at, data}', () => {
    const body = assertEnvelope(hit, 'order.paid');
    assert.match(body.created_at, TS, 'D3: created_at is UTC with whole seconds');
  });

  test('D41: data is {order}, the same order object the API returns', async () => {
    assert.deepEqual(Object.keys(hit.json.data), ['order']);
    const order = hit.json.data.order;
    assertKeys(order, ORDER_KEYS, 'order');
    assert.equal(order.id, bought.order.id);
    assert.equal(order.status, 'paid');
    assert.equal(order.total_cents, 5000);
    assert.equal(order.user_id, buyer.user.id);
    assert.equal(order.event_id, ctx.event.id);
    const now = await api('GET', `/api/orders/${bought.order.id}`, { token: buyer.token });
    assert.deepEqual(order, now.body.order);
  });

  test('ticket codes are never sent', () => {
    const text = hit.raw.toString('utf8');
    assert.equal(bought.tickets.length, 2);
    for (const t of bought.tickets) assert.ok(!text.includes(t.code), 'a ticket code is in the webhook body');
    assert.ok(!('tickets' in hit.json.data));
  });

  test('the signature is HMAC-SHA256 of timestamp + "." + raw body, keyed with the secret', () => {
    assertSigned(hit, hook.secret);
    const ts = hit.headers['x-gatehouse-timestamp'];
    assert.ok(hit.headers['x-gatehouse-signature'] !== signatureFor(`${hook.secret}x`, ts, hit.raw), 'another key gives another signature');
    assert.ok(hit.headers['x-gatehouse-signature'] !== signatureFor(hook.secret, String(Number(ts) + 1), hit.raw), 'the timestamp is signed');
  });

  test('X-Gatehouse-Timestamp is the send time in Unix seconds', () => {
    const ts = Number(hit.headers['x-gatehouse-timestamp']);
    assert.ok(Math.abs(ts * 1000 - hit.at) < 60_000, `timestamp ${ts} is not close to ${Math.round(hit.at / 1000)}`);
  });

  test('one payment produces exactly one delivery', async () => {
    await sleep(1500);
    assert.equal(rx.at(path).length, 1);
  });

  test('D42: the deliveries list shows the attempt with its status code', async () => {
    const items = await waitUntil(async () => {
      const list = await allDeliveries(ctx.owner.token, ctx.org.id, hook.webhook.id);
      return list.length >= 1 && list[0].status_code !== null ? list : null;
    }, 10_000, 'the delivery attempt to be listed');
    assert.equal(items.length, 1);
    assertKeys(items[0], ATTEMPT_KEYS, 'delivery attempt');
    assert.equal(items[0].webhook_id, hook.webhook.id);
    assert.equal(items[0].event_type, 'order.paid');
    assert.equal(items[0].attempt, 1);
    assert.equal(items[0].status_code, 200);
    assert.match(items[0].created_at, TS);
  });

  test('a declined card sends nothing; the payment that succeeds sends one event; paying again sends none', async () => {
    const own = await setupPublishedEvent();
    const p = `/hooks/${uniq('declined')}`;
    await mustRegister(own.owner.token, own.org.id, rx.url(p), ['order.paid']);
    const guest = await registerUser();
    const order = await createOrder(guest.token, own.event.id, [{ ticket_type_id: own.ticketType.id, quantity: 1 }]);
    assert.equal(order.status, 201, brief(order));
    assert.equal((await payOrder(guest.token, order.body.order.id, '4000000000000002')).status, 402);
    await sleep(1500);
    assert.equal(rx.at(p).length, 0, 'nothing is sent for a pending or declined order');
    assert.equal((await payOrder(guest.token, order.body.order.id)).status, 200);
    assert.equal((await payOrder(guest.token, order.body.order.id)).status, 409);
    const [first] = await rx.waitFor(p, 1);
    assert.equal(first.json.data.order.id, order.body.order.id);
    await sleep(1500);
    assert.equal(rx.at(p).length, 1);
  });

  test('D24: a free order is created paid and fires order.paid', async () => {
    const own = await setupPublishedEvent({ price_cents: 0 });
    const p = `/hooks/${uniq('free')}`;
    const made = await mustRegister(own.owner.token, own.org.id, rx.url(p), ['order.paid']);
    const guest = await registerUser();
    const order = await createOrder(guest.token, own.event.id, [{ ticket_type_id: own.ticketType.id, quantity: 1 }]);
    assert.equal(order.status, 201, brief(order));
    assert.equal(order.body.order.status, 'paid');
    const [free] = await rx.waitFor(p, 1);
    const body = assertEnvelope(free, 'order.paid');
    assert.equal(body.data.order.id, order.body.order.id);
    assert.equal(body.data.order.total_cents, 0);
    assertSigned(free, made.secret);
    assert.ok(!free.raw.toString('utf8').includes(order.body.tickets[0].code));
  });

  test('the allowed host is matched ignoring case', async () => {
    const own = await setupPublishedEvent();
    const p = `/hooks/${uniq('upper')}`;
    await mustRegister(own.owner.token, own.org.id, rx.url(p, WEBHOOK_TEST_HOST.toUpperCase()), ['order.paid']);
    const guest = await registerUser();
    await buyTickets(guest.token, own.event.id, own.ticketType.id, 1);
    const [seen] = await rx.waitFor(p, 1);
    assertEnvelope(seen, 'order.paid');
  });
});
