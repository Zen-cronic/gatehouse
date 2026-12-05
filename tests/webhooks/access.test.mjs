// Who may manage webhooks: owners only. Staff get 403, everyone else 404.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { api, expectError } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  PUBLIC_URL, deleteWebhook, listDeliveries, listWebhooks, mustRegister, registerWebhook, setupOrg,
} from '../helpers/webhooks.mjs';

describe('webhook routes: access', () => {
  let ctx;
  let rival;
  let hook;
  let theirs;
  let stranger;

  const routes = (orgId, webhookId) => [
    ['create', (token) => registerWebhook(token, orgId, PUBLIC_URL, ['order.paid'])],
    ['list', (token) => listWebhooks(token, orgId)],
    ['deliveries', (token) => listDeliveries(token, orgId, webhookId)],
    ['delete', (token) => deleteWebhook(token, orgId, webhookId)],
  ];
  const each = async (token, orgId, webhookId, status, code) => {
    for (const [name, call] of routes(orgId, webhookId)) {
      const res = await call(token);
      assert.equal(res.status, status, `${name}: ${res.status} ${res.text}`);
      expectError(res, status, code);
    }
  };

  before(async () => {
    ctx = await setupOrg();
    rival = await setupOrg();
    stranger = await registerUser();
    hook = (await mustRegister(ctx.owner.token, ctx.org.id, PUBLIC_URL, ['order.paid'])).webhook;
    theirs = (await mustRegister(rival.owner.token, rival.org.id, PUBLIC_URL, ['order.paid'])).webhook;
  });

  test('no token: 401 unauthenticated on every route', async () => {
    await each(undefined, ctx.org.id, hook.id, 401, 'unauthenticated');
  });

  test('a token the server never issued: 401 unauthenticated', async () => {
    await each(`${randomUUID()}.${randomUUID()}`, ctx.org.id, hook.id, 401, 'unauthenticated');
  });

  test('a user who is not a member: 404 not_found on every route', async () => {
    await each(stranger.token, ctx.org.id, hook.id, 404, 'not_found');
  });

  test('the owner of another org: 404 not_found on every route, never 403', async () => {
    await each(rival.owner.token, ctx.org.id, hook.id, 404, 'not_found');
    await each(rival.staff.token, ctx.org.id, hook.id, 404, 'not_found');
  });

  test('a staff member of the org: 403 forbidden on every route', async () => {
    await each(ctx.staff.token, ctx.org.id, hook.id, 403, 'forbidden');
  });

  test('another org\'s webhook under your own org id: 404 not_found, and it is untouched', async () => {
    expectError(await deleteWebhook(ctx.owner.token, ctx.org.id, theirs.id), 404, 'not_found');
    expectError(await listDeliveries(ctx.owner.token, ctx.org.id, theirs.id), 404, 'not_found');
    const still = await listWebhooks(rival.owner.token, rival.org.id);
    assert.deepEqual(still.body.items.map((w) => w.id), [theirs.id]);
  });

  test('the list holds only this org\'s webhooks', async () => {
    const mine = await listWebhooks(ctx.owner.token, ctx.org.id);
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual(mine.body.items.map((w) => w.id), [hook.id], 'nothing was created or deleted by a refused caller');
    assert.ok(mine.body.items.every((w) => w.org_id === ctx.org.id));
  });

  test('an owner may use every route', async () => {
    const made = await registerWebhook(ctx.owner.token, ctx.org.id, PUBLIC_URL, ['order.paid']);
    assert.equal(made.status, 201, made.text);
    assert.equal((await listWebhooks(ctx.owner.token, ctx.org.id)).status, 200);
    assert.equal((await listDeliveries(ctx.owner.token, ctx.org.id, made.body.webhook.id)).status, 200);
    assert.equal((await deleteWebhook(ctx.owner.token, ctx.org.id, made.body.webhook.id)).status, 204);
  });

  test('a staff member promoted to owner may manage webhooks; a demoted owner may not', async () => {
    const own = await setupOrg();
    const path = `/api/orgs/${own.org.id}/members`;
    const up = await api('PATCH', `${path}/${own.staff.user.id}`, { token: own.owner.token, body: { role: 'owner' } });
    assert.equal(up.status, 200, up.text);
    assert.equal((await registerWebhook(own.staff.token, own.org.id, PUBLIC_URL, ['order.paid'])).status, 201);
    const down = await api('PATCH', `${path}/${own.owner.user.id}`, { token: own.staff.token, body: { role: 'staff' } });
    assert.equal(down.status, 200, down.text);
    expectError(await listWebhooks(own.owner.token, own.org.id), 403, 'forbidden');
  });
});

describe('webhook routes: order of checks', () => {
  let ctx;
  let stranger;
  let hook;

  before(async () => {
    ctx = await setupOrg();
    stranger = await registerUser();
    hook = (await mustRegister(ctx.owner.token, ctx.org.id, PUBLIC_URL, ['order.paid'])).webhook;
  });

  test('D1: no token wins over an unknown org, an unknown webhook and a bad body: 401', async () => {
    const org = randomUUID();
    expectError(await api('POST', `/api/orgs/${org}/webhooks`, { body: { url: 'ftp://127.0.0.1', events: [] } }), 401, 'unauthenticated');
    expectError(await api('DELETE', `/api/orgs/${org}/webhooks/${randomUUID()}`), 401, 'unauthenticated');
    expectError(await api('GET', `/api/orgs/${ctx.org.id}/webhooks/${randomUUID()}/deliveries?limit=0`), 401, 'unauthenticated');
    expectError(await api('POST', `/api/orgs/${ctx.org.id}/webhooks`, { body: '{broken' }), 401, 'unauthenticated');
  });

  test('D1: a non-member with a bad body gets 404, not 400', async () => {
    const path = `/api/orgs/${ctx.org.id}/webhooks`;
    expectError(await api('POST', path, { token: stranger.token, body: { url: 'http://127.0.0.1/', events: [] } }), 404, 'not_found');
    expectError(await api('POST', path, { token: stranger.token, body: '{broken' }), 404, 'not_found');
    expectError(await api('GET', `${path}?limit=0`, { token: stranger.token }), 404, 'not_found');
    expectError(await api('GET', `${path}/${hook.id}/deliveries?cursor=nope`, { token: stranger.token }), 404, 'not_found');
  });

  test('D1: a staff member with a bad body gets 403, not 400', async () => {
    const path = `/api/orgs/${ctx.org.id}/webhooks`;
    expectError(await api('POST', path, { token: ctx.staff.token, body: { url: 'http://127.0.0.1/', events: [] } }), 403, 'forbidden');
    expectError(await api('POST', path, { token: ctx.staff.token, body: '{broken' }), 403, 'forbidden');
    expectError(await api('GET', `${path}?limit=0`, { token: ctx.staff.token }), 403, 'forbidden');
    expectError(await api('GET', `${path}/${hook.id}/deliveries?limit=abc`, { token: ctx.staff.token }), 403, 'forbidden');
  });

  test('D1: a staff member naming a webhook that does not exist gets 404 before 403', async () => {
    expectError(await deleteWebhook(ctx.staff.token, ctx.org.id, randomUUID()), 404, 'not_found');
    expectError(await listDeliveries(ctx.staff.token, ctx.org.id, randomUUID()), 404, 'not_found');
  });

  test('D1: an owner naming an unknown webhook with a bad query gets 404, not 400', async () => {
    expectError(await listDeliveries(ctx.owner.token, ctx.org.id, randomUUID(), '?limit=0'), 404, 'not_found');
  });

  test('invalid ids in the path are a 4xx with the standard error body', async () => {
    const ids = ['not-an-id', '0', '%00', 'a'.repeat(5000), "1'%20OR%201=1--", '00000000-0000-0000-0000-000000000000'];
    for (const id of ids) {
      const calls = [
        await deleteWebhook(ctx.owner.token, ctx.org.id, id),
        await listDeliveries(ctx.owner.token, ctx.org.id, id),
        await listWebhooks(ctx.owner.token, id),
        await registerWebhook(ctx.owner.token, id, PUBLIC_URL, ['order.paid']),
      ];
      for (const res of calls) {
        assert.ok(res.status >= 400 && res.status < 500, `${id.slice(0, 30)}: ${res.status} ${res.text.slice(0, 200)}`);
        assert.equal(typeof res.body?.error?.code, 'string');
        assert.equal(typeof res.body?.error?.message, 'string');
      }
    }
  });

  test('D5: a wrong method on a webhook route: 404 not_found', async () => {
    const path = `/api/orgs/${ctx.org.id}/webhooks`;
    expectError(await api('PATCH', `${path}/${hook.id}`, { token: ctx.owner.token, body: { url: PUBLIC_URL } }), 404, 'not_found');
    expectError(await api('GET', `${path}/${hook.id}`, { token: ctx.owner.token }), 404, 'not_found');
    expectError(await api('POST', `${path}/${hook.id}/deliveries`, { token: ctx.owner.token, body: {} }), 404, 'not_found');
  });
});
