// Webhooks: create, the secret shown once, list, delete and the deliveries list.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expectError, uniq } from '../helpers/api.mjs';
import {
  EVENT_TYPES, HOOK_URL, TS, WEBHOOK_KEYS, assertEmptyList, brief, deleteWebhook, hookUrl, listDeliveries, listWebhooks, mustRegister,
  registerWebhook, resolvesInward, setupOrg,
} from '../helpers/webhooks.mjs';

describe('webhook registration', () => {
  let ctx;

  before(async () => {
    ctx = await setupOrg();
  });

  test('an owner registers a webhook: 201 {webhook, secret}', async () => {
    const res = await registerWebhook(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid', 'order.refunded']);
    assert.equal(res.status, 201, brief(res));
    const { webhook, secret } = res.body;
    for (const key of WEBHOOK_KEYS) assert.ok(key in webhook, `webhook is missing "${key}"`);
    assert.equal(typeof webhook.id, 'string');
    assert.equal(webhook.org_id, ctx.org.id);
    assert.equal(webhook.url, HOOK_URL);
    assert.deepEqual([...webhook.events].sort(), ['order.paid', 'order.refunded']);
    assert.match(webhook.created_at, TS);
    assert.equal(typeof secret, 'string');
  });

  test('D39: the secret holds 32 random bytes and differs for every webhook', async () => {
    const a = await mustRegister(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    const b = await mustRegister(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    assert.ok(a.secret.length >= 40, `32 bytes need at least 40 printable characters, got ${a.secret.length}`);
    assert.ok(a.secret !== b.secret, 'two webhooks got the same secret');
    assert.notEqual(a.webhook.id, b.webhook.id);
  });

  test('the webhook object itself never carries the secret', async () => {
    const res = await registerWebhook(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    assert.equal(res.status, 201, brief(res));
    assert.ok(!('secret' in res.body.webhook));
    assert.ok(!JSON.stringify(res.body.webhook).includes(res.body.secret));
  });

  test('the list shows the webhooks without their secrets', async () => {
    const own = await setupOrg();
    const one = await mustRegister(own.owner.token, own.org.id, HOOK_URL, ['order.paid']);
    const secondUrl = hookUrl('/second', 'http');
    const two = await mustRegister(own.owner.token, own.org.id, secondUrl, ['event.cancelled']);
    const res = await listWebhooks(own.owner.token, own.org.id);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.next_cursor, null);
    assert.deepEqual(res.body.items.map((w) => w.id), [one.webhook.id, two.webhook.id], 'oldest first');
    for (const item of res.body.items) {
      for (const key of WEBHOOK_KEYS) assert.ok(key in item, `webhook is missing "${key}"`);
      assert.ok(!('secret' in item));
    }
    assert.deepEqual(res.body.items[1].events, ['event.cancelled']);
    assert.equal(res.body.items[1].url, secondUrl);
    assert.ok(!res.text.includes(one.secret) && !res.text.includes(two.secret), 'a secret leaked into the list');
  });

  test('an org with no webhooks lists nothing', async () => {
    const own = await setupOrg();
    const res = await listWebhooks(own.owner.token, own.org.id);
    assertEmptyList(res);
  });

  test('every event type can be subscribed, alone or all together', async () => {
    for (const type of EVENT_TYPES) {
      const res = await registerWebhook(ctx.owner.token, ctx.org.id, HOOK_URL, [type]);
      assert.equal(res.status, 201, `${type}: ${brief(res)}`);
      assert.deepEqual(res.body.webhook.events, [type]);
    }
    const all = await registerWebhook(ctx.owner.token, ctx.org.id, HOOK_URL, EVENT_TYPES);
    assert.equal(all.status, 201, brief(all));
    assert.deepEqual([...all.body.webhook.events].sort(), [...EVENT_TYPES].sort());
  });

  test('D39: duplicate event types collapse into one', async () => {
    const res = await registerWebhook(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid', 'order.paid', 'event.cancelled', 'order.paid']);
    assert.equal(res.status, 201, brief(res));
    assert.deepEqual([...res.body.webhook.events].sort(), ['event.cancelled', 'order.paid']);
  });

  test('http and https URLs are accepted, with a port, a path and a query', async () => {
    const host = `hooks-${uniq('wh')}.invalid`;
    for (const url of [`http://${host}/hook`, `https://${host}:8443/hooks/in?source=gatehouse`, `HTTPS://${host}/upper-case-scheme`]) {
      const res = await registerWebhook(ctx.owner.token, ctx.org.id, url, ['order.paid']);
      assert.equal(res.status, 201, `${url}: ${brief(res)}`);
    }
  });

  // The only tests here that depend on real DNS: each skips when this machine
  // resolves the name to a loopback or private address.
  for (const host of ['example.com', 'example.org']) {
    test(`a real public name that resolves to a public address is accepted (${host})`, async (t) => {
      const inward = await resolvesInward(host);
      if (inward) {
        return t.skip(`the DNS of this machine resolves ${host} to ${inward}, so the API rightly refuses it; run with normal DNS`);
      }
      const res = await registerWebhook(ctx.owner.token, ctx.org.id, `https://${host}/hooks/gatehouse`, ['order.paid']);
      assert.equal(res.status, 201, brief(res));
    });
  }

  test('D40: a host that does not resolve is accepted at registration', async () => {
    const res = await registerWebhook(ctx.owner.token, ctx.org.id, 'https://receiver.gatehouse-tests.invalid/hook', ['order.paid']);
    assert.equal(res.status, 201, brief(res));
  });

  test('deleting a webhook: 204 with no body, and it leaves the list', async () => {
    const own = await setupOrg();
    const keep = await mustRegister(own.owner.token, own.org.id, HOOK_URL, ['order.paid']);
    const drop = await mustRegister(own.owner.token, own.org.id, HOOK_URL, ['order.paid']);
    const res = await deleteWebhook(own.owner.token, own.org.id, drop.webhook.id);
    assert.equal(res.status, 204, brief(res));
    assert.equal(res.text.length, 0, 'a 204 has no body');
    const list = await listWebhooks(own.owner.token, own.org.id);
    assert.deepEqual(list.body.items.map((w) => w.id), [keep.webhook.id]);
  });

  test('deleting a webhook twice, or one that never existed: 404 not_found', async () => {
    const made = await mustRegister(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    assert.equal((await deleteWebhook(ctx.owner.token, ctx.org.id, made.webhook.id)).status, 204);
    expectError(await deleteWebhook(ctx.owner.token, ctx.org.id, made.webhook.id), 404, 'not_found');
    expectError(await deleteWebhook(ctx.owner.token, ctx.org.id, randomUUID()), 404, 'not_found');
  });

  test('a new webhook has an empty deliveries list', async () => {
    const made = await mustRegister(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    const res = await listDeliveries(ctx.owner.token, ctx.org.id, made.webhook.id);
    assertEmptyList(res);
  });

  test('deliveries of an unknown or deleted webhook: 404 not_found', async () => {
    expectError(await listDeliveries(ctx.owner.token, ctx.org.id, randomUUID()), 404, 'not_found');
    const made = await mustRegister(ctx.owner.token, ctx.org.id, HOOK_URL, ['order.paid']);
    assert.equal((await deleteWebhook(ctx.owner.token, ctx.org.id, made.webhook.id)).status, 204);
    expectError(await listDeliveries(ctx.owner.token, ctx.org.id, made.webhook.id), 404, 'not_found');
  });
});

describe('webhook list pagination', () => {
  let own;
  let ids;

  before(async () => {
    own = await setupOrg();
    ids = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push((await mustRegister(own.owner.token, own.org.id, hookUrl(`/hooks/${i}`), ['order.paid'])).webhook.id);
    }
  });

  test('limit and cursor walk the list oldest first', async () => {
    const first = await listWebhooks(own.owner.token, own.org.id, '?limit=2');
    assert.equal(first.status, 200, brief(first));
    assert.deepEqual(first.body.items.map((w) => w.id), ids.slice(0, 2));
    assert.equal(typeof first.body.next_cursor, 'string');
    const second = await listWebhooks(own.owner.token, own.org.id, `?limit=2&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    assert.deepEqual(second.body.items.map((w) => w.id), ids.slice(2, 4));
    const third = await listWebhooks(own.owner.token, own.org.id, `?limit=2&cursor=${encodeURIComponent(second.body.next_cursor)}`);
    assert.deepEqual(third.body.items.map((w) => w.id), ids.slice(4));
    assert.equal(third.body.next_cursor, null);
  });

  test('a limit over 100 is treated as 100', async () => {
    const res = await listWebhooks(own.owner.token, own.org.id, '?limit=5000');
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.items.length, 5);
  });

  test('D8: a limit under 1, a decimal or a word: 400 validation_error', async () => {
    for (const limit of ['0', '-3', '2.5', 'ten']) {
      expectError(await listWebhooks(own.owner.token, own.org.id, `?limit=${limit}`), 400, 'validation_error');
      expectError(await listDeliveries(own.owner.token, own.org.id, ids[0], `?limit=${limit}`), 400, 'validation_error');
    }
  });

  test('D7: a cursor the server did not issue, or issued for another route: 400 validation_error', async () => {
    expectError(await listWebhooks(own.owner.token, own.org.id, '?cursor=made-up'), 400, 'validation_error');
    expectError(await listDeliveries(own.owner.token, own.org.id, ids[0], '?cursor=made-up'), 400, 'validation_error');
    const first = await listWebhooks(own.owner.token, own.org.id, '?limit=1');
    const borrowed = encodeURIComponent(first.body.next_cursor);
    expectError(await listDeliveries(own.owner.token, own.org.id, ids[0], `?cursor=${borrowed}`), 400, 'validation_error');
  });
});
