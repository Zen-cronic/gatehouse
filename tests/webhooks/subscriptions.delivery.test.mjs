// Which webhooks receive which events: subscribed types only, own org only, once each.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { checkIn } from '../helpers/door.mjs';
import {
  EVENT_TYPES, assertEnvelope, assertSigned, brief, deleteWebhook, delivery, mustRegister, signatureFor, sleep, startReceiver,
} from '../helpers/webhooks.mjs';

describe('webhook subscriptions', { ...delivery, concurrency: true }, () => {
  let rx;
  const GRACE_MS = 2000;

  before(async () => {
    rx = await startReceiver();
  });

  after(() => rx?.close());

  test('a webhook receives only the event types it subscribed to', async () => {
    const ctx = await setupPublishedEvent();
    const paidPath = `/hooks/${uniq('onlypaid')}`;
    const doorPath = `/hooks/${uniq('onlydoor')}`;
    const refundPath = `/hooks/${uniq('onlyrefund')}`;
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(paidPath), ['order.paid']);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(doorPath), ['ticket.checked_in']);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(refundPath), ['order.refunded', 'event.cancelled', 'waitlist.promoted']);
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await rx.waitFor(paidPath, 1);
    const door = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, bought.tickets[0].code);
    assert.equal(door.status, 200, brief(door));
    await rx.waitFor(doorPath, 1);
    await sleep(GRACE_MS);
    assert.deepEqual(rx.at(paidPath).map((h) => h.json.type), ['order.paid']);
    assert.deepEqual(rx.at(doorPath).map((h) => h.json.type), ['ticket.checked_in']);
    assert.deepEqual(rx.at(refundPath).map((h) => h.json.type), []);
  });

  test('a webhook subscribed to every type receives each event of its org once', async () => {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq('all')}`;
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), EVENT_TYPES);
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    const door = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, bought.tickets[0].code);
    assert.equal(door.status, 200, brief(door));
    await rx.waitFor(path, 2);
    await sleep(GRACE_MS);
    assert.deepEqual(rx.at(path).map((h) => h.json.type).sort(), ['order.paid', 'ticket.checked_in']);
    assert.equal(new Set(rx.at(path).map((h) => h.json.id)).size, 2, 'each event has its own id');
  });

  test('another org\'s events never arrive', async () => {
    const mine = await setupPublishedEvent();
    const theirs = await setupPublishedEvent();
    const minePath = `/hooks/${uniq('mine')}`;
    const theirPath = `/hooks/${uniq('theirs')}`;
    const myHook = await mustRegister(mine.owner.token, mine.org.id, rx.url(minePath), EVENT_TYPES);
    const theirHook = await mustRegister(theirs.owner.token, theirs.org.id, rx.url(theirPath), EVENT_TYPES);
    const buyer = await registerUser();
    const first = await buyTickets(buyer.token, mine.event.id, mine.ticketType.id, 1);
    await rx.waitFor(minePath, 1);
    await sleep(GRACE_MS);
    assert.equal(rx.at(theirPath).length, 0, 'the other org received an event that is not theirs');
    const second = await buyTickets(buyer.token, theirs.event.id, theirs.ticketType.id, 1);
    await rx.waitFor(theirPath, 1);
    await sleep(GRACE_MS);
    assert.deepEqual(rx.at(minePath).map((h) => h.json.data.order.id), [first.order.id]);
    assert.deepEqual(rx.at(theirPath).map((h) => h.json.data.order.id), [second.order.id]);
    assertSigned(rx.at(minePath)[0], myHook.secret);
    assertSigned(rx.at(theirPath)[0], theirHook.secret);
  });

  test('two webhooks of one org each get the event once, signed with their own secret', async () => {
    const ctx = await setupPublishedEvent();
    const a = `/hooks/${uniq('first')}`;
    const b = `/hooks/${uniq('second')}`;
    const hookA = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(a), ['order.paid']);
    const hookB = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(b), ['order.paid', 'order.refunded']);
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    const [hitA] = await rx.waitFor(a, 1);
    const [hitB] = await rx.waitFor(b, 1);
    await sleep(GRACE_MS);
    assert.equal(rx.at(a).length, 1);
    assert.equal(rx.at(b).length, 1);
    assert.equal(assertEnvelope(hitA, 'order.paid').data.order.id, bought.order.id);
    assert.equal(assertEnvelope(hitB, 'order.paid').data.order.id, bought.order.id);
    assertSigned(hitA, hookA.secret);
    assertSigned(hitB, hookB.secret);
    const ts = hitA.headers['x-gatehouse-timestamp'];
    assert.ok(hitA.headers['x-gatehouse-signature'] !== signatureFor(hookB.secret, ts, hitA.raw), 'each webhook signs with its own secret');
  });

  test('a deleted webhook receives nothing', async () => {
    const ctx = await setupPublishedEvent();
    const gone = `/hooks/${uniq('deleted')}`;
    const kept = `/hooks/${uniq('kept')}`;
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(gone), EVENT_TYPES);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(kept), EVENT_TYPES);
    assert.equal((await deleteWebhook(ctx.owner.token, ctx.org.id, hook.webhook.id)).status, 204);
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await rx.waitFor(kept, 1);
    await sleep(GRACE_MS);
    assert.equal(rx.at(gone).length, 0);
  });

  test('a webhook registered after an event does not receive it', async () => {
    const ctx = await setupPublishedEvent();
    const early = `/hooks/${uniq('early')}`;
    const late = `/hooks/${uniq('late')}`;
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(early), ['order.paid']);
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await rx.waitFor(early, 1);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(late), ['order.paid']);
    await sleep(GRACE_MS);
    assert.equal(rx.at(late).length, 0);
  });

  test('12 orders paid at the same moment: exactly one delivery per order', async () => {
    const ctx = await setupPublishedEvent({ quantity: 40 });
    const path = `/hooks/${uniq('burst')}`;
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    const buyers = await Promise.all(Array.from({ length: 12 }, () => registerUser()));
    const orders = await Promise.all(
      buyers.map((b) => createOrder(b.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }])),
    );
    for (const o of orders) assert.equal(o.status, 201, brief(o));
    // Each order is paid twice at once: one payment wins, one event is sent.
    const pays = await Promise.all(
      orders.flatMap((o, i) => [payOrder(buyers[i].token, o.body.order.id), payOrder(buyers[i].token, o.body.order.id)]),
    );
    assert.equal(pays.filter((p) => p.status === 200).length, 12);
    await rx.waitFor(path, 12, 20_000);
    await sleep(GRACE_MS);
    const hits = rx.at(path);
    assert.equal(hits.length, 12);
    assert.deepEqual(hits.map((h) => h.json.data.order.id).sort(), orders.map((o) => o.body.order.id).sort());
    assert.equal(new Set(hits.map((h) => h.json.id)).size, 12, 'each event has its own id');
  });
});
