// Retries: a failed delivery is tried again after base x 2^(attempt-1) seconds, 5 attempts at most.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';
import {
  ATTEMPT_KEYS, RETRY_BASE, TS, allDeliveries, assertEnvelope, assertKeys, assertSigned, delivery, mustRegister, sleep, startReceiver,
  status, waitUntil,
} from '../helpers/webhooks.mjs';

const BASE_MS = RETRY_BASE * 1000;
// How far a measured wait may fall short of, or run past, the schedule.
const EARLY_MS = 400;
const LATE_MS = 3500;

function assertGap(hits, attempt) {
  const gap = hits[attempt].at - hits[attempt - 1].at;
  const want = BASE_MS * 2 ** (attempt - 1);
  assert.ok(gap >= want - EARLY_MS, `attempt ${attempt + 1} came ${gap} ms after attempt ${attempt}, sooner than ${want} ms`);
  assert.ok(gap <= want + LATE_MS, `attempt ${attempt + 1} came ${gap} ms after attempt ${attempt}, much later than ${want} ms`);
}

describe('webhook retries', { ...delivery, concurrency: true }, () => {
  let rx;

  // A fresh org with one webhook on its own path, then one paid order.
  async function trigger(label, respond) {
    const ctx = await setupPublishedEvent();
    const path = `/hooks/${uniq(label)}`;
    if (respond) rx.on(path, respond);
    const hook = await mustRegister(ctx.owner.token, ctx.org.id, rx.url(path), ['order.paid']);
    const buyer = await registerUser();
    const bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    return { ctx, path, hook, bought };
  }
  const listed = (t, count) =>
    waitUntil(async () => {
      const items = await allDeliveries(t.ctx.owner.token, t.ctx.org.id, t.hook.webhook.id);
      return items.length >= count && items.every((i) => i.status_code !== undefined) ? items : null;
    }, 10_000, `${count} listed attempt(s)`);

  before(async () => {
    rx = await startReceiver();
  });

  after(() => rx?.close());

  test('a receiver that always fails gets 5 attempts, spaced base x 2^(attempt-1) seconds apart', async (t) => {
    if (RETRY_BASE * 15 > 40) return t.skip(`the full schedule takes ${RETRY_BASE * 15} s with this base`);
    const run = await trigger('always500', status(500));
    const hits = await rx.waitFor(run.path, 5, BASE_MS * 15 + 12_000);
    for (let attempt = 1; attempt <= 4; attempt += 1) assertGap(hits, attempt);
    const ids = new Set(hits.map((h) => h.json.id));
    assert.equal(ids.size, 1, 'the id is the same on every retry');
    for (const h of hits.slice(0, 5)) {
      const body = assertEnvelope(h, 'order.paid');
      assert.equal(body.data.order.id, run.bought.order.id);
      assertSigned(h, run.hook.secret);
    }
    await sleep(Math.min(BASE_MS, 3000) + 500);
    assert.equal(rx.at(run.path).length, 5, 'no attempt after the fifth');
    const items = await listed(run, 5);
    assert.equal(items.length, 5);
    assert.deepEqual(items.map((i) => i.attempt), [1, 2, 3, 4, 5]);
    assert.deepEqual(items.map((i) => i.status_code), [500, 500, 500, 500, 500]);
    assert.equal(new Set(items.map((i) => i.event_id)).size, 1, 'all attempts belong to one event');
    for (const item of items) {
      assertKeys(item, ATTEMPT_KEYS, 'delivery attempt');
      assert.equal(item.webhook_id, run.hook.webhook.id);
      assert.equal(item.event_type, 'order.paid');
      assert.match(item.created_at, TS);
    }
  });

  test('a receiver that fails twice and then answers 200 gets exactly 3 attempts', async () => {
    const run = await trigger('twice503', (res, hit, n) => status(n <= 2 ? 503 : 200)(res));
    const hits = await rx.waitFor(run.path, 3, BASE_MS * 3 + 12_000);
    assertGap(hits, 1);
    assertGap(hits, 2);
    assert.equal(new Set(hits.map((h) => h.json.id)).size, 1, 'the id is the same on every retry');
    await sleep(BASE_MS * 4 + 1500);
    assert.equal(rx.at(run.path).length, 3, 'no retry after a 2xx answer');
    const items = await listed(run, 3);
    assert.deepEqual(items.map((i) => i.status_code), [503, 503, 200]);
    assert.deepEqual(items.map((i) => i.attempt), [1, 2, 3]);
  });

  test('D41: each attempt is signed with its own send time', async () => {
    const run = await trigger('resign', (res, hit, n) => status(n === 1 ? 500 : 200)(res));
    const hits = await rx.waitFor(run.path, 2, BASE_MS + 12_000);
    for (const h of hits) assertSigned(h, run.hook.secret);
    for (const h of hits) {
      const ts = Number(h.headers['x-gatehouse-timestamp']);
      assert.ok(Math.abs(ts * 1000 - h.at) < 60_000, 'the timestamp is the send time of the attempt');
    }
    if (RETRY_BASE >= 2) {
      assert.ok(Number(hits[1].headers['x-gatehouse-timestamp']) > Number(hits[0].headers['x-gatehouse-timestamp']));
    }
    assert.equal(hits[0].json.id, hits[1].json.id, 'the id is the same on a retry');
  });

  test('any 2xx answer counts as delivered: a 204 is not retried', async () => {
    const run = await trigger('ok204', status(204));
    await rx.waitFor(run.path, 1);
    await sleep(BASE_MS + 1500);
    assert.equal(rx.at(run.path).length, 1);
    const items = await listed(run, 1);
    assert.deepEqual(items.map((i) => i.status_code), [204]);
  });

  test('a 4xx answer is a failure and is retried', async () => {
    for (const code of [400, 404, 429]) {
      const run = await trigger(`fail${code}`, (res, hit, n) => status(n === 1 ? code : 200)(res));
      const hits = await rx.waitFor(run.path, 2, BASE_MS + 12_000);
      assertGap(hits, 1);
      const items = await listed(run, 2);
      assert.deepEqual(items.map((i) => i.status_code), [code, 200]);
    }
  });
});
