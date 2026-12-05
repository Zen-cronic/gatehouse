// Review findings on the delivery worker, each reproduced through the API.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, uniq } from '../helpers/api.mjs';
import { buyTickets, createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { allDeliveries, delivery, deleteWebhook, mustRegister, sleep, startReceiver, waitUntil } from '../helpers/webhooks.mjs';

describe('webhook worker: review findings', { ...delivery, concurrency: true }, () => {
  let rx;

  before(async () => {
    rx = await startReceiver();
  });

  after(() => rx?.close());

  test('following the deliveries cursor returns every finished attempt once, even one that finished late', async () => {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq('late')}`;
    rx.on(path, (res, hit, n) => {
      if (n === 1) setTimeout(() => res.writeHead(200).end(), 3000);
      else res.writeHead(200).end();
    });
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await rx.waitFor(path, 1);
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    const hits = await rx.waitFor(path, 3);
    const list = (query) => api('GET', `/api/orgs/${ctx.org.id}/webhooks/${hook.webhook.id}/deliveries${query}`, { token: ctx.owner.token });
    // The two later attempts have finished; the first is still held by the receiver.
    await waitUntil(async () => ((await list('?limit=100')).body?.items?.length ?? 0) >= 2, 2000, 'two finished attempts');
    const first = await list('?limit=1');
    assert.equal(first.status, 200, first.text);
    const seen = [...first.body.items];
    let cursor = first.body.next_cursor;
    await sleep(3500);
    while (cursor) {
      const page = await list(`?limit=1&cursor=${encodeURIComponent(cursor)}`);
      assert.equal(page.status, 200, page.text);
      seen.push(...page.body.items);
      cursor = page.body.next_cursor;
    }
    const expected = hits.map((h) => h.json.id).sort();
    assert.deepEqual(seen.map((i) => i.event_id).sort(), expected, 'every finished attempt, each once');
    for (let k = 1; k < seen.length; k += 1) {
      assert.ok(seen[k - 1].created_at <= seen[k].created_at, 'oldest first');
    }
  });

  test('an HTTP 101 answer is recorded as status 101, not as no response', async () => {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq('upgrade')}`;
    rx.on(path, (res) => {
      res.socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n');
    });
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    const items = await waitUntil(async () => {
      const list = await allDeliveries(ctx.owner.token, ctx.org.id, hook.webhook.id);
      return list.length >= 1 && list[0].status_code !== null ? list : null;
    }, 4000, 'the first attempt to be recorded with a status');
    assert.equal(items[0].status_code, 101);
  });

  test('one hanging webhook gets at most 4 attempts at once and does not hold back another', async () => {
    const ctx = await setupPublishedEvent({ quantity: 20 });
    const hang = `/hooks/${uniq('hang')}`;
    const good = `/hooks/${uniq('good')}`;
    rx.on(hang, () => {});
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(hang), ['order.paid']);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(good), ['order.paid']);
    const buyers = await Promise.all(Array.from({ length: 8 }, () => registerUser()));
    const orders = await Promise.all(buyers.map((b) => createOrder(b.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }])));
    const started = Date.now();
    const paid = await Promise.all(orders.map((o, i) => payOrder(buyers[i].token, o.body.order.id)));
    for (const p of paid) assert.equal(p.status, 200, p.text);
    await rx.waitFor(good, 8, 4000);
    await sleep(Math.max(0, 3500 - (Date.now() - started)));
    // Attempts time out after 5 s, so every request seen so far is still open.
    assert.ok(rx.at(hang).length <= 4, `${rx.at(hang).length} attempts were open at once on one webhook`);
  });

  test('a backlog on one webhook does not delay another webhook\'s delivery', async () => {
    const busy = await setupPublishedEvent({ quantity: 100, max_per_order: 1 });
    const slow = `/hooks/${uniq('backlog')}`;
    rx.on(slow, (res) => setTimeout(() => res.writeHead(200).end(), 400));
    await mustRegister(busy.owner.token, busy.org.id, rx.url(slow), ['order.paid']);
    const buyer = await registerUser();
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let i = 0; i < 10; i += 1) await buyTickets(buyer.token, busy.event.id, busy.ticketType.id, 1);
    }));
    const other = await setupPublishedEvent();
    const quick = `/hooks/${uniq('quick')}`;
    await mustRegister(other.owner.token, other.org.id, rx.url(quick), ['order.paid']);
    const guest = await registerUser();
    const paidAt = Date.now();
    await buyTickets(guest.token, other.event.id, other.ticketType.id, 1);
    const [hit] = await rx.waitFor(quick, 1, 15_000);
    assert.ok(hit.at - paidAt < 1500, `the other webhook waited ${hit.at - paidAt} ms behind the backlog`);
  });

  test('deleting webhooks while orders are paid never fails a payment', async () => {
    for (let round = 0; round < 3; round += 1) {
      const ctx = await setupPublishedEvent({ quantity: 40 });
      const hooks = await Promise.all(
        Array.from({ length: 10 }, () => mustRegister(ctx.owner.token, ctx.org.id, rx.url(`/hooks/${uniq('gone')}`), ['order.paid'])),
      );
      const buyers = await Promise.all(Array.from({ length: 10 }, () => registerUser()));
      const orders = await Promise.all(buyers.map((b) => createOrder(b.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }])));
      const [pays, deletes] = await Promise.all([
        Promise.all(orders.map((o, i) => payOrder(buyers[i].token, o.body.order.id))),
        Promise.all(hooks.map((h) => deleteWebhook(ctx.owner.token, ctx.org.id, h.webhook.id))),
      ]);
      for (const p of pays) assert.equal(p.status, 200, `round ${round}: ${p.status} ${p.text}`);
      for (const d of deletes) assert.equal(d.status, 204, `round ${round}: ${d.status} ${d.text}`);
    }
  });
});
