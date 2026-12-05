import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { createHandler, origin } from '../server.mjs';
import { SessionStore } from '../server-session.mjs';

function browser(handler) {
  const cookies = new Map();
  return async (method, url, { body, headers, raw } = {}) => {
    const req = Readable.from(
      raw ? [raw] : body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    );
    Object.assign(req, {
      method,
      url,
      headers: {
        host: '127.0.0.1:18480',
        origin,
        cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; '),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
    });
    const fields = new Map();
    const chunks = [];
    const res = new Writable({
      write(chunk, _, done) {
        chunks.push(Buffer.from(chunk));
        done();
      },
    });
    Object.assign(res, {
      statusCode: 200,
      setHeader(k, v) {
        fields.set(k.toLowerCase(), v);
      },
      getHeader(k) {
        return fields.get(k.toLowerCase());
      },
    });
    await handler(req, res);
    for (const line of [].concat(fields.get('set-cookie') || [])) {
      const [k, v] = line.split(';')[0].split('=');
      if (v) cookies.set(k, v);
      else cookies.delete(k);
    }
    const bytes = Buffer.concat(chunks);
    return { status: res.statusCode, fields, bytes, json: () => JSON.parse(bytes) };
  };
}
const json = (data, status = 200, headers) => Response.json(data, { status, headers });
function setup(t, dispatch, options = {}) {
  const sessions = new SessionStore(':memory:');
  t.after(() => sessions.close());
  const calls = [];
  const handler = createHandler({
    ...options,
    sessions,
    fetcher: async (url, init) => {
      const target = new URL(url);
      assert.equal(target.origin, 'http://127.0.0.1:18481');
      assert.equal(init.redirect, 'error');
      const call = {
        path: target.pathname.slice(4),
        query: target.search,
        ...init,
        headers: new Headers(init.headers),
      };
      calls.push(call);
      return dispatch(call);
    },
  });
  return { calls, browser: () => browser(handler) };
}
test('registration keeps the bearer server-side, scopes the cookie and preserves empty logout', async (t) => {
  const token = randomUUID();
  const { browser, calls } = setup(t, (c) => {
    if (c.path === '/auth/register') return json({ user: { id: 'one' }, token }, 201);
    if (c.headers.get('authorization') !== 'Bearer ' + token)
      return json({ error: { code: 'unauthenticated', message: 'Sign in.' } }, 401);
    if (c.path === '/auth/logout') return new Response(null, { status: 204 });
    return json({ user: { id: 'one' } });
  });
  const a = browser(),
    b = browser();
  const registered = await a('POST', '/local/api/auth/register', { body: { name: 'One' } });
  assert.equal(registered.status, 201);
  assert.deepEqual(registered.json(), { user: { id: 'one' } });
  const cookie = [].concat(registered.fields.get('set-cookie')).join(';');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.ok(!cookie.includes(token));
  assert.equal((await a('GET', '/local/api/me')).status, 200);
  assert.equal(
    (await b('GET', '/local/api/me', { headers: { authorization: 'Bearer ' + token } })).status,
    401,
  );
  assert.equal(calls.at(-1).headers.get('authorization'), null);
  const out = await a('POST', '/local/api/auth/logout');
  assert.equal(out.status, 204);
  assert.equal(out.bytes.length, 0);
  assert.equal((await a('GET', '/local/api/me')).status, 401);
});

// Request examples from the base spec and Teams addendum. Keep independent from the router.
const contract = `GET /health
POST /auth/register
POST /auth/login
POST /auth/logout
GET /me
POST /orgs
GET /orgs
GET /orgs/orgId
GET /orgs/orgId/members
POST /orgs/orgId/members
PATCH /orgs/orgId/members/userId
DELETE /orgs/orgId/members/userId
POST /orgs/orgId/events
GET /orgs/orgId/events
GET /orgs/orgId/events/eventId
PATCH /orgs/orgId/events/eventId
POST /orgs/orgId/events/eventId/publish
POST /orgs/orgId/events/eventId/cancel
POST /orgs/orgId/events/eventId/ticket-types
PATCH /orgs/orgId/events/eventId/ticket-types/ttId
GET /events
GET /events/eventId
POST /events/eventId/orders
POST /orders/orderId/pay
POST /orders/orderId/cancel
GET /orders/orderId
GET /me/orders
GET /me/tickets
GET /orgs/orgId/orders
POST /orgs/orgId/orders/orderId/refunds
GET /orgs/orgId/ledger
POST /events/eventId/ticket-types/ttId/waitlist
DELETE /events/eventId/ticket-types/ttId/waitlist
GET /events/eventId/ticket-types/ttId/waitlist/me
POST /orgs/orgId/events/eventId/check-in
GET /orgs/orgId/events/eventId/attendees
POST /orgs/orgId/events/eventId/attendees/import
GET /orgs/orgId/events/eventId/attendees.csv
PUT /orgs/orgId/events/eventId/cover
GET /events/eventId/cover
POST /orgs/orgId/webhooks
GET /orgs/orgId/webhooks
DELETE /orgs/orgId/webhooks/webhookId
GET /orgs/orgId/webhooks/webhookId/deliveries
POST /orgs/orgId/teams
GET /orgs/orgId/teams
PATCH /orgs/orgId/teams/teamId
DELETE /orgs/orgId/teams/teamId
GET /orgs/orgId/teams/teamId/members
POST /orgs/orgId/teams/teamId/members
DELETE /orgs/orgId/teams/teamId/members/userId`.split('\n');
test('all 51 official operations reach the dedicated service with their original verb and query', async (t) => {
  const { browser, calls } = setup(t, () =>
    json({ error: { code: 'not_found', message: 'Missing.' } }, 404),
  );
  const request = browser();
  assert.equal(contract.length, 51);
  for (const row of contract) {
    const [method, path] = row.split(' ');
    const reply = await request(method, '/local/api' + path + '?cursor=A%2BB%2FC&limit=2&q=a%26b');
    assert.equal(reply.status, 404, row);
    assert.equal(calls.at(-1).method + ' ' + calls.at(-1).path, row);
    assert.equal(calls.at(-1).query, '?cursor=A%2BB%2FC&limit=2&q=a%26b');
    assert.deepEqual(reply.json(), { error: { code: 'not_found', message: 'Missing.' } });
  }
  assert.equal(calls.length, 51);
});
test('routing and origin checks end at the adapter', async (t) => {
  const { browser, calls } = setup(t, () => json({}));
  const request = browser();
  for (const [method, path] of [
    ['DELETE', '/local/api/events/e'],
    ['POST', '/local/api/orgs/x/teams/t/members/u'],
    ['GET', '/local/api/proxy'],
    ['GET', '/local/api/orgs/%2Ftest'],
    ['GET', '/local/api/orgs/a/../../me'],
    ['GET', '//other.invalid/local/api/me'],
    ['GET', 'http://other.invalid/local/api/me'],
    ['GET', '/local/api/events/e/cover#x'],
    ['GET', '/local/api/orgs/x/attendeesXcsv'],
  ])
    assert.equal((await request(method, path)).status, 404);
  for (const [method, path] of [
    ['POST', '/local/api/auth/login'],
    ['PATCH', '/local/api/orgs/a/teams/b'],
    ['PUT', '/local/api/orgs/a/events/b/cover'],
    ['DELETE', '/local/api/orgs/a/members/b'],
    ['POST', '/local/demo-workspace'],
    ['POST', '/local/orders/o/pay'],
  ]) {
    for (const origin of [undefined, 'null', 'http://localhost:18480', 'http://127.0.0.1:18481']) {
      assert.equal((await request(method, path, { headers: { origin } })).status, 403);
    }
  }
  assert.equal(
    (await request('GET', '/local/api/me', { headers: { host: 'localhost:18480' } })).status,
    403,
  );
  assert.equal(calls.length, 0);
});
test('byte-preserving multipart, safe download types, upload bounds and idempotent writes', async (t) => {
  const payload = Buffer.from([0, 1, 254, 255, 13, 10]);
  const media = 'multipart/form-data; boundary=----demo-test';
  const upload = Buffer.concat([
    Buffer.from(
      '------demo-test\r\nContent-Disposition: form-data; name="file"; filename="sample"\r\n\r\n',
    ),
    payload,
    Buffer.from('\r\n------demo-test--\r\n'),
  ]);
  const csv = Buffer.from('ticket_id,name\r\n1,Sam\r\n');
  const { browser, calls } = setup(t, (c) => {
    if (c.method === 'GET' && c.path.endsWith('cover'))
      return new Response(payload, {
        headers: { 'content-type': 'image/png', 'set-cookie': 'unexpected=1' },
      });
    if (c.path.endsWith('attendees.csv'))
      return new Response(csv, { headers: { 'content-type': 'text/csv' } });
    if (c.path.endsWith('/refunds'))
      return json({ error: { code: 'idempotency_conflict', message: 'Already used.' } }, 409);
    return json({});
  });
  const request = browser();
  for (const [method, route] of [
    ['POST', 'attendees/import'],
    ['PUT', 'cover'],
  ]) {
    const path = '/local/api/orgs/o/events/e/' + route;
    assert.equal(
      (await request(method, path, { raw: upload, headers: { 'content-type': media } })).status,
      200,
    );
    assert.deepEqual(calls.at(-1).body, upload);
    assert.equal(calls.at(-1).headers.get('content-type'), media);
    const count = calls.length;
    assert.equal(
      (
        await request(method, path, {
          raw: Buffer.from('x'),
          headers: { 'content-type': 'text/html' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request(method, path, {
          raw: Buffer.alloc(6 * 1024 * 1024),
          headers: { 'content-type': media },
        })
      ).status,
      413,
    );
    assert.equal(calls.length, count);
  }
  const cover = await request('GET', '/local/api/events/e/cover');
  assert.deepEqual(cover.bytes, payload);
  assert.equal(cover.fields.get('content-type'), 'image/png');
  assert.ok(!cover.fields.has('set-cookie'));
  const download = await request('GET', '/local/api/orgs/o/events/e/attendees.csv');
  assert.deepEqual(download.bytes, csv);
  assert.match(download.fields.get('content-disposition'), /^attachment/);
  const path = '/local/api/orgs/o/orders/a/refunds';
  for (let i = 0; i < 2; i++) {
    const body = { ticket_ids: ['sample'] };
    assert.equal(
      (
        await request('POST', path, {
          body,
          headers: {
            'idempotency-key': 'opaque key',
            'x-forwarded-host': 'other.invalid',
            authorization: 'ignored',
          },
        })
      ).status,
      409,
    );
    const options = calls.at(-1);
    assert.deepEqual([...options.headers.keys()], ['content-type', 'idempotency-key']);
    assert.equal(options.headers.get('idempotency-key'), 'opaque key');
    assert.deepEqual(JSON.parse(options.body), body);
  }
});
test('errors preserve backend retry advice and unapproved response types stay out of the browser', async (t) => {
  const secret = randomUUID();
  const { browser } = setup(t, (c) => {
    if (c.path === '/auth/login')
      return json({ error: { code: 'rate_limited', message: 'Try later.' } }, 429, {
        'retry-after': '13',
      });
    if (c.path === '/orgs/o/webhooks') return json({ webhook: { id: 'w' }, secret }, 201);
    return new Response('<b>unexpected</b>', { headers: { 'content-type': 'text/html' } });
  });
  const request = browser();
  const failed = await request('POST', '/local/api/auth/login', { body: {} });
  assert.equal(failed.status, 429);
  assert.equal(failed.fields.get('retry-after'), '13');
  assert.deepEqual(failed.json(), { error: { code: 'rate_limited', message: 'Try later.' } });
  assert.equal((await request('GET', '/local/api/events/e/cover')).status, 502);
  const subscription = await request('POST', '/local/api/orgs/o/webhooks', {
    body: {
      url: 'http://host.docker.internal:18480/local/demo-webhook',
      events: ['order.paid'],
    },
  });
  assert.equal(subscription.status, 201);
  assert.deepEqual(subscription.json(), { webhook: { id: 'w' }, secret: null });
  assert.ok(!subscription.bytes.includes(Buffer.from(secret)));
  for (const url of ['http://other.invalid', 'http://host.docker.internal:18480/local/api/orgs']) {
    assert.equal(
      (
        await request('POST', '/local/api/orgs/o/webhooks', {
          body: { url, events: ['order.paid'] },
        })
      ).status,
      400,
    );
  }
  assert.equal(
    (
      await request('POST', '/local/demo-webhook', {
        body: {},
        headers: {
          host: 'host.docker.internal:18480',
          origin: undefined,
        },
      })
    ).status,
    204,
  );
  assert.equal(
    (
      await request('POST', '/local/api/orgs', {
        body: {},
        headers: {
          host: 'host.docker.internal:18480',
          origin: undefined,
        },
      })
    ).status,
    403,
  );
});
test('guest continuity, a signed-in switch, checkout and wallet use the correct upstream identity', async (t) => {
  const guest = randomUUID(),
    registered = randomUUID();
  const order = {
    id: 'o',
    event_id: 'e',
    status: 'paid',
    total_cents: 1200,
    expires_at: null,
    items: [{ ticket_type_id: 'tier', quantity: 1, price_cents: 1200 }],
  };
  const { browser, calls } = setup(t, (c) => {
    if (c.path === '/auth/register') return json({ user: { id: 'guest' }, token: guest }, 201);
    if (c.path === '/auth/login') return json({ user: { id: 'named' }, token: registered });
    if (c.path === '/auth/logout') return new Response(null, { status: 204 });
    if (c.path === '/me')
      return json({
        user: { id: c.headers.get('authorization') === 'Bearer ' + guest ? 'guest' : 'named' },
      });
    if (['/me/orders', '/me/tickets', '/events'].includes(c.path)) {
      return json({ items: c.path === '/me/orders' ? [order] : [], next_cursor: null });
    }
    if (c.path.endsWith('/orders') || c.path.endsWith('/pay')) return json({ order, tickets: [] });
    return json({ position: 1 });
  });
  const request = browser();
  assert.equal((await request('GET', '/local/events')).status, 200);
  assert.equal(calls.at(-1).query, '?limit=100');
  const session = await request('POST', '/local/session', { body: {} });
  assert.equal(session.status, 200);
  assert.ok(!JSON.stringify([...session.fields]).includes(guest));
  const attempt = {
    guest: session.json().guest,
    key: 'visitor-1',
    items: [{ ticket_type_id: 'tier', quantity: 1 }],
  };
  assert.equal((await request('POST', '/local/events/e/orders', { body: attempt })).status, 200);
  assert.equal(calls.at(-1).headers.get('idempotency-key'), 'visitor-1');
  assert.equal((await request('POST', '/local/orders/o/pay', { body: {} })).status, 200);
  assert.equal(JSON.parse(calls.at(-1).body).card_number, '4242'.repeat(4));
  assert.equal((await request('GET', '/local/wallet')).json().orders[0].id, order.id);
  await request('GET', '/local/api/events/e/ticket-types/t/waitlist/me');
  assert.equal(calls.at(-1).headers.get('authorization'), 'Bearer ' + guest);
  assert.deepEqual((await request('POST', '/local/api/auth/login', { body: {} })).json(), {
    user: { id: 'named' },
  });
  const named = (await request('POST', '/local/session', { body: {} })).json();
  assert.notEqual(named.guest, attempt.guest);
  assert.equal((await request('POST', '/local/events/e/orders', { body: attempt })).status, 409);
  await request('GET', '/local/wallet');
  assert.equal(calls.at(-1).headers.get('authorization'), 'Bearer ' + registered);
  await request('POST', '/local/api/auth/logout');
  assert.deepEqual((await request('POST', '/local/session', { body: {} })).json(), session.json());
});

// Minimal upstream with independent tenant and role checks. Routes without an
// implementation fail the test; this fixture never discovers an existing org.
function demoBackend({ failPublishOnce = false, expireHoldOnce = false } = {}) {
  const users = new Map(),
    tokens = new Map(),
    orgs = new Map(),
    orders = new Map();
  const reject = (code, status) => json({ error: { code, message: code } }, status);
  function signed(user, status) {
    const token = randomUUID();
    tokens.set(token, user);
    return json({ user: { id: user.id, email: user.email, name: user.name }, token }, status);
  }
  return (c) => {
    const data = c.body ? JSON.parse(c.body) : {};
    const user = tokens.get(c.headers.get('authorization')?.slice(7));
    const [, root, id, section, item, action] = c.path.split('/');
    if (c.path === '/auth/register') {
      assert.equal(c.method, 'POST');
      assert.ok(!users.has(data.email));
      const user = { ...data, id: randomUUID() };
      users.set(data.email, user);
      return signed(user, 201);
    }
    if (c.path === '/auth/login') {
      const user = users.get(data.email);
      if (!user || user.password !== data.password) return reject('unauthenticated', 401);
      return signed(user, 200);
    }
    if (!user) return reject('unauthenticated', 401);
    if (c.path === '/me') return json({ user: { id: user.id, email: user.email } });
    if (c.path === '/orgs') {
      if (c.method === 'GET')
        return json({
          items: [...orgs.values()]
            .filter((o) => o.owner === user.id || o.staff === user.id)
            .map((o) => ({
              id: o.id,
              slug: o.slug,
              role: o.owner === user.id ? 'owner' : o.staffRole,
            })),
          next_cursor: null,
        });
      const org = { id: randomUUID(), owner: user.id, slug: data.slug };
      orgs.set(org.id, org);
      return json({ org: { id: org.id } }, 201);
    }
    if (root === 'orgs') {
      const org = orgs.get(id);
      if (!org || (org.owner !== user.id && org.staff !== user.id)) return reject('not_found', 404);
      if (org.owner !== user.id && ['ledger', 'members'].includes(section))
        return reject('forbidden', 403);
      if (section === 'members') {
        if (c.method === 'PATCH' && item === org.staff) {
          org.staffRole = data.role;
          return json({ role: data.role, user: { id: item } });
        }
        if (c.method === 'GET')
          return json({
            items: org.staff ? [{ user: { id: org.staff }, role: 'staff' }] : [],
            next_cursor: null,
          });
        assert.equal(data.role, 'staff');
        org.staff = users.get(data.email).id;
        org.staffRole = 'staff';
        return json({ role: 'staff' }, 201);
      }
      if (section === 'events' && !item) {
        if (c.method === 'GET')
          return json({
            items: org.event ? [{ id: org.event, title: org.title }] : [],
            next_cursor: null,
          });
        assert.ok(!org.event);
        org.title = data.title;
        org.event = randomUUID();
        return json({ event: { id: org.event } }, 201);
      }
      if (section === 'events') {
        assert.equal(item, org.event);
        if (c.method === 'GET' && !action)
          return json({ ticket_types: org.tier ? [{ id: org.tier, name: org.tierName }] : [] });
        if (action === 'ticket-types') {
          org.tierName = data.name;
          org.tier = randomUUID();
          return json({ ticket_type: { id: org.tier } }, 201);
        }
        assert.equal(action, 'publish');
        if (failPublishOnce) {
          failPublishOnce = false;
          return reject('unavailable', 503);
        }
        org.published = true;
        return json({ event: { id: item } });
      }
      if (section === 'ledger') return json({ items: [], next_cursor: null });
      return json({ org: { id } });
    }
    if (root === 'events' && section === 'orders') {
      const org = [...orgs.values()].find((o) => o.event === id);
      assert.ok(org.published);
      assert.equal(org.staff, user.id);
      assert.equal(data.items[0].ticket_type_id, org.tier);
      assert.ok(c.headers.get('idempotency-key'));
      const key = c.headers.get('idempotency-key');
      const prior = [...orders.values()].find((o) => o.key === key && o.user_id === user.id);
      if (prior) return json({ order: prior }, 201);
      const order = { id: randomUUID(), status: 'pending', user_id: user.id, key };
      orders.set(order.id, order);
      return json({ order }, 201);
    }
    if (root === 'orders') {
      const order = orders.get(id);
      assert.equal(order?.user_id, user.id);
      if (section === 'pay') {
        if (expireHoldOnce) {
          order.status = 'expired';
          expireHoldOnce = false;
          return reject('invalid_order_state', 409);
        }
        assert.equal(order.status, 'pending');
        assert.equal(data.card_number, '4242'.repeat(4));
        order.status = 'paid';
      }
      return json({ order, tickets: [] });
    }
    throw Error('Unexpected fixture operation');
  };
}
test('staff-first and owner-first workspaces stay browser-owned through role changes and partial setup', async (t) => {
  const { browser, calls } = setup(t, demoBackend({ failPublishOnce: true }));
  const a = browser(),
    b = browser();
  const open = (request, role) => request('POST', '/local/demo-workspace', { body: { role } });
  assert.equal((await open(a, 'lead')).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await open(a, 'staff')).status, 503);
  assert.equal((await a('GET', '/local/api/me')).status, 401);
  const staff = await open(a, 'staff');
  assert.equal(staff.status, 200);
  const workspace = staff.json();
  assert.deepEqual(Object.keys(workspace).sort(), ['event_id', 'order_id', 'org_id', 'role']);
  assert.equal(workspace.role, 'staff');
  const org = '/local/api/orgs/' + workspace.org_id;
  assert.equal((await a('GET', org + '/ledger')).status, 403);
  const owner = (await open(a, 'owner')).json();
  assert.deepEqual(owner, { ...workspace, role: 'owner' });
  assert.equal((await a('GET', org + '/ledger')).status, 200);
  const other = (await open(b, 'owner')).json();
  assert.notEqual(other.org_id, workspace.org_id);
  assert.notEqual(other.event_id, workspace.event_id);
  assert.equal((await b('GET', org)).status, 404);
  assert.equal((await a('GET', '/local/api/orgs/' + other.org_id)).status, 404);
  assert.equal(calls.filter((c) => c.path === '/orgs' && c.method === 'POST').length, 2);
  assert.equal(calls.filter((c) => c.path === '/auth/register').length, 4);
  assert.equal(calls.filter((c) => c.path.endsWith('/pay')).length, 2);
  assert.equal(calls.filter((c) => c.path === '/orgs' && c.method === 'GET').length, 1);
});
test('public asset fallback serves new nested UI files and denies hidden files, traversal and symlink aliases', async (t) => {
  const { mkdtemp, mkdir, writeFile, symlink, rm, realpath } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gatehouse-adapter-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const assetRoot = join(root, 'public');
  await mkdir(join(assetRoot, 'desk'), { recursive: true });
  await writeFile(join(root, 'private.js'), 'private');
  await writeFile(join(assetRoot, 'desk', 'new-layout.js'), 'export const version = 1;');
  await writeFile(join(assetRoot, '.private.js'), 'hidden');
  await symlink(join(root, 'private.js'), join(assetRoot, 'alias.js'));
  await symlink(root, join(assetRoot, 'outside'));
  const request = setup(
    t,
    () => {
      throw Error();
    },
    { assetRoot },
  ).browser();
  const served = await request('GET', '/desk/new-layout.js?v=3');
  assert.equal(served.status, 200);
  assert.equal(served.bytes.toString(), 'export const version = 1;');
  assert.match(served.fields.get('content-type'), /^text\/javascript/);
  for (const path of [
    '/alias.js',
    '/outside/private.js',
    '/../private.js',
    '/.private.js',
    '/%2e%2e/private.js',
    '/desk/unknown.js',
    '/local-api.mjs',
    '/desk',
  ]) {
    assert.equal((await request('GET', path)).status, 404, path);
  }
});
test('a committed setup write with a lost response resumes with the same synthetic resources', async (t) => {
  for (const operation of [
    'register',
    'org',
    'membership',
    'event',
    'tier',
    'publish',
    'hold',
    'pay',
  ]) {
    const backend = demoBackend();
    let lost = false;
    const { browser, calls } = setup(t, (c) => {
      const response = backend(c);
      const match = {
        register: /^\/auth\/register$/,
        org: /^\/orgs$/,
        membership: /\/members$/,
        event: /\/events$/,
        tier: /\/ticket-types$/,
        publish: /\/publish$/,
        hold: /\/orders$/,
        pay: /\/pay$/,
      };
      if (c.method === 'POST' && match[operation].test(c.path) && !lost) {
        lost = true;
        throw Error('Response interrupted');
      }
      return response;
    });
    const request = browser();
    const open = () => request('POST', '/local/demo-workspace', { body: { role: 'owner' } });
    assert.equal((await open()).status, 503, operation);
    const reply = await open();
    assert.equal(reply.status, 200, operation);
    assert.ok(reply.json().org_id);
    for (const [path, count] of [
      [/^\/auth\/register$/, 2],
      [/^\/orgs$/, 1],
      [/\/members$/, 1],
      [/\/events$/, 1],
      [/\/ticket-types$/, 1],
      [/\/pay$/, 1],
    ]) {
      assert.equal(
        calls.filter((c) => c.method === 'POST' && path.test(c.path)).length,
        count,
        operation,
      );
    }
  }
});
test('an expired sample reservation is replaced with a new idempotency key', async (t) => {
  const { browser, calls } = setup(t, demoBackend({ expireHoldOnce: true }));
  const request = browser();
  const open = () => request('POST', '/local/demo-workspace', { body: { role: 'staff' } });
  assert.equal((await open()).status, 409);
  assert.equal((await open()).status, 200);
  const keys = calls
    .filter((c) => c.method === 'POST' && c.path.endsWith('/orders'))
    .map((c) => c.headers.get('idempotency-key'));
  assert.equal(new Set(keys).size, 2);
});
test('opaque sessions survive a process reopen, expire at 24 hours, and reject tampered or wrong-purpose cookies', async (t) => {
  const { mkdtemp, rm, stat } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'gatehouse-session-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'state', 'sessions.sqlite');
  const token = randomUUID();
  let store = new SessionStore(path);
  let cookieLine;
  const res = {
    getHeader: () => undefined,
    setHeader: (_, v) => {
      [cookieLine] = v;
    },
  };
  store.issue(res, 'gatehouse_session', { token });
  store.close();
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  store = new SessionStore(path);
  t.after(() => store.close());
  const pair = cookieLine.split(';')[0];
  const request = (value) => ({ headers: { cookie: value } });
  assert.deepEqual(store.get(request(pair), 'gatehouse_session').data, { token });
  assert.equal(
    store.get(request(pair.replace('gatehouse_session', 'gatehouse_visitor')), 'gatehouse_visitor'),
    undefined,
  );
  assert.equal(store.get(request(pair + 'x'), 'gatehouse_session'), undefined);
  assert.equal(store.get(request(pair + '; ' + pair), 'gatehouse_session'), undefined);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(86400001);
  assert.equal(store.get(request(pair), 'gatehouse_session'), undefined);
});
test('requesting the staff demo after promoting its staff user preserves the edit and provisions a real staff membership', async (t) => {
  const { browser } = setup(t, demoBackend());
  const request = browser();
  const open = (role) => request('POST', '/local/demo-workspace', { body: { role } });
  const initial = (await open('staff')).json();
  const { user } = (await request('GET', '/local/api/me')).json();
  assert.equal((await open('owner')).json().org_id, initial.org_id);
  const changed = await request(
    'PATCH',
    '/local/api/orgs/' + initial.org_id + '/members/' + user.id,
    { body: { role: 'owner' } },
  );
  assert.equal(changed.status, 200);
  const replacement = (await open('staff')).json();
  assert.equal(replacement.role, 'staff');
  assert.notEqual(replacement.org_id, initial.org_id);
  assert.equal(
    (await request('GET', '/local/api/orgs/' + replacement.org_id + '/ledger')).status,
    403,
  );
});
