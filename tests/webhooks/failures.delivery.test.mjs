// Delivery failures: redirects are not followed, silence times out, blocked addresses, and none of it slows the API.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { RETRY_BASE, allDeliveries, brief, delivery, mustRegister, sleep, startReceiver, status, waitUntil } from '../helpers/webhooks.mjs';

const BASE_MS = RETRY_BASE * 1000;

describe('webhook delivery failures', { ...delivery, concurrency: true }, () => {
  let rx;

  async function trigger(label, respond, url) {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq(label)}`;
    if (respond) rx.on(path, respond);
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, url ?? rx.url(path), ['order.paid']);
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    return { ctx, path, hook, bought };
  }
  const listed = (t, count, timeoutMs = 10_000) =>
    waitUntil(async () => {
      const items = await allDeliveries(t.ctx.owner.token, t.ctx.org.id, t.hook.webhook.id);
      return items.length >= count ? items : null;
    }, timeoutMs, `${count} listed attempt(s)`);

  before(async () => {
    rx = await startReceiver();
  });

  after(() => rx?.close());

  test('a redirect is a failure and is never followed', async () => {
    await Promise.all([301, 302, 303, 307, 308].map(async (code) => {
      const landing = `/landing/${uniq(`to${code}`)}`;
      const run = await trigger(`redirect${code}`, (res, hit, n) => {
        if (n === 1) status(code, { location: rx.url(landing) })(res);
        else status(200)(res);
      });
      const hits = await rx.waitFor(run.path, 2, BASE_MS + 12_000);
      assert.ok(hits[1].at - hits[0].at >= BASE_MS - 400, `${code}: the retry waited for the backoff`);
      await sleep(500);
      assert.equal(rx.at(landing).length, 0, `${code}: the redirect target was requested`);
      const items = await listed(run, 2);
      assert.deepEqual(items.map((i) => i.status_code), [code, 200], `${code}: the redirect is logged as a failed attempt`);
    }));
  });

  test('a redirect to a relative path is not followed either', async () => {
    const landing = `/landing/${uniq('relative')}`;
    const run = await trigger('redirectrel', (res, hit, n) => {
      if (n === 1) status(302, { location: landing })(res);
      else status(200)(res);
    });
    await rx.waitFor(run.path, 2, BASE_MS + 12_000);
    await sleep(500);
    assert.equal(rx.at(landing).length, 0);
  });

  test('no answer within 5 seconds is a failure: status_code null, then a retry', async () => {
    const run = await trigger('silent', (res, hit, n) => {
      if (n > 1) status(200)(res);
    });
    const hits = await rx.waitFor(run.path, 2, 5000 + BASE_MS + 12_000);
    const gap = hits[1].at - hits[0].at;
    assert.ok(gap >= 5000 + BASE_MS - 500, `the retry came after ${gap} ms, before the 5 s limit plus the backoff`);
    assert.ok(gap <= 5000 + BASE_MS + 4000, `the retry came after ${gap} ms, long after the 5 s limit plus the backoff`);
    const items = await listed(run, 2);
    assert.deepEqual(items.map((i) => i.status_code), [null, 200]);
    assert.deepEqual(items.map((i) => i.attempt), [1, 2]);
  });

  test('a connection closed without an answer: status_code null, then a retry', async () => {
    const run = await trigger('dropped', (res, hit, n) => {
      if (n === 1) res.socket.destroy();
      else status(200)(res);
    });
    await rx.waitFor(run.path, 2, BASE_MS + 12_000);
    const items = await listed(run, 2);
    assert.deepEqual(items.map((i) => i.status_code), [null, 200]);
  });

  test('a receiver that never answers does not slow down or fail the payment', async () => {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq('hang')}`;
    rx.on(path, () => {});
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    const buyer = await registerUser();
    const order = await createOrder(buyer.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }]);
    assert.equal(order.status, 201, brief(order));
    const started = Date.now();
    const paid = await payOrder(buyer.token, order.body.order.id);
    const took = Date.now() - started;
    assert.equal(paid.status, 200, brief(paid));
    assert.ok(took < 2500, `paying took ${took} ms while the receiver hung`);
    await rx.waitFor(path, 1);
  });

  test('D40, D42: a host that does not resolve is blocked at delivery: attempts with status_code null', async () => {
    const run = await trigger('nohost', null, `http://${uniq('receiver')}.gatehouse-tests.invalid/hook`);
    const items = await listed(run, 2, BASE_MS + 20_000);
    assert.equal(items[0].status_code, null);
    assert.equal(items[1].status_code, null);
    assert.deepEqual(items.slice(0, 2).map((i) => i.attempt), [1, 2]);
    assert.equal(items[0].event_type, 'order.paid');
    const gap = Date.parse(items[1].created_at) - Date.parse(items[0].created_at);
    assert.ok(gap >= BASE_MS - 1000, `D42: a blocked attempt follows the normal retry schedule, got ${gap} ms`);
  });

  test('a failing webhook does not hold back a healthy one in the same org', async () => {
    const ctx = await setupPublishedEvent();
    const bad = `/hooks/${uniq('bad')}`;
    const good = `/hooks/${uniq('good')}`;
    rx.on(bad, status(500));
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(bad), ['order.paid']);
    await mustRegister(ctx.owner.token, ctx.org.id, rx.url(good), ['order.paid']);
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    await rx.waitFor(good, 1, 5000);
    await rx.waitFor(bad, 2, BASE_MS + 12_000);
    assert.equal(rx.at(good).length, 1);
  });
});
