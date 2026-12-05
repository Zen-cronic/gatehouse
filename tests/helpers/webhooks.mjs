// Helpers for the webhook tests: registration calls, a local receiver, signatures.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { api } from './api.mjs';
import { registerUser, addMember, createOrg } from './fixtures.mjs';

export const EVENT_TYPES = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'];

// D3: UTC, whole seconds, Z suffix.
export const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const WEBHOOK_KEYS = ['id', 'org_id', 'url', 'events', 'created_at'];
export const ATTEMPT_KEYS = ['id', 'webhook_id', 'event_id', 'event_type', 'attempt', 'status_code', 'created_at'];

// A public address that passes the URL rules. Tests that use it never trigger an event.
export const PUBLIC_URL = 'https://example.com/hooks/gatehouse';

// Delivery tests run only when the stack can reach a receiver on this host.
export const WEBHOOK_TEST_HOST = process.env.WEBHOOK_TEST_HOST || '';
export const RETRY_BASE = Number(process.env.WEBHOOK_RETRY_BASE_SECONDS || 2);
export const delivery = { skip: WEBHOOK_TEST_HOST ? false : 'WEBHOOK_TEST_HOST is not set' };

export { sleep };

// An org with an owner and a staff member.
export async function setupOrg() {
  const owner = await registerUser();
  const org = await createOrg(owner.token, { name: 'Quayside Arts Collective' });
  const staff = await registerUser();
  const added = await addMember(owner.token, org.id, staff.email, 'staff');
  assert.equal(added.status, 201, `adding staff failed: ${added.status} ${added.text}`);
  return { owner, org, staff };
}

export function registerWebhook(token, orgId, url, events = ['order.paid']) {
  return api('POST', `/api/orgs/${orgId}/webhooks`, { token, body: { url, events } });
}

export async function mustRegister(token, orgId, url, events = EVENT_TYPES) {
  const res = await registerWebhook(token, orgId, url, events);
  assert.equal(res.status, 201, `registering ${url} failed: ${res.status} ${res.text}`);
  return res.body;
}

export function listWebhooks(token, orgId, query = '') {
  return api('GET', `/api/orgs/${orgId}/webhooks${query}`, { token });
}

export function deleteWebhook(token, orgId, webhookId) {
  return api('DELETE', `/api/orgs/${orgId}/webhooks/${webhookId}`, { token });
}

export function listDeliveries(token, orgId, webhookId, query = '') {
  return api('GET', `/api/orgs/${orgId}/webhooks/${webhookId}/deliveries${query}`, { token });
}

// Every delivery attempt of a webhook, following the cursor.
export async function allDeliveries(token, orgId, webhookId) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const res = await listDeliveries(token, orgId, webhookId, `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(res.status, 200, `deliveries failed: ${res.status} ${res.text}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return items;
  }
  throw new Error('the deliveries list never ended');
}

// Polls until `check` returns a truthy value, or fails after `timeoutMs`.
export async function waitUntil(check, timeoutMs, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    await sleep(100);
  }
}

export function signatureFor(secret, timestamp, raw) {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`;
}

// Asserts the two signature headers of one received request.
export function assertSigned(hit, secret) {
  const timestamp = hit.headers['x-gatehouse-timestamp'];
  const signature = hit.headers['x-gatehouse-signature'];
  assert.match(String(timestamp), /^\d{10}$/, 'X-Gatehouse-Timestamp is Unix seconds');
  assert.match(String(signature), /^sha256=[0-9a-f]{64}$/, 'X-Gatehouse-Signature is sha256=<hex>');
  assert.equal(signature, signatureFor(secret, timestamp, hit.raw), 'the signature is HMAC-SHA256 of timestamp.raw_body');
}

// True when `value` holds a property named `code` at any depth.
export function hasCodeKey(value) {
  if (Array.isArray(value)) return value.some(hasCodeKey);
  if (value && typeof value === 'object') return 'code' in value || Object.values(value).some(hasCodeKey);
  return false;
}

// A local HTTP receiver. Each test uses its own path; `on(path, fn)` sets how
// that path answers. The default answer is 200. `fn(res, hit, n)` gets the
// 1-based count of requests to the path and may leave the request hanging.
export async function startReceiver() {
  const hits = [];
  const responders = new Map();
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const path = req.url.split('?')[0];
      let json = null;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        json = null;
      }
      const hit = { at: Date.now(), method: req.method, path, headers: req.headers, raw, json };
      hits.push(hit);
      const n = hits.filter((h) => h.path === path).length;
      const respond = responders.get(path);
      if (respond) respond(res, hit, n);
      else res.writeHead(200, { 'content-type': 'application/json' }).end('{"received":true}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, resolve);
  });
  const { port } = server.address();
  const at = (path) => hits.filter((h) => h.path === path);
  return {
    port,
    hits,
    at,
    url: (path, host = WEBHOOK_TEST_HOST) => `http://${host}:${port}${path}`,
    on: (path, fn) => responders.set(path, fn),
    waitFor: (path, count, timeoutMs = 15000) =>
      waitUntil(() => (at(path).length >= count ? at(path) : null), timeoutMs, `${count} request(s) on ${path}`),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export const status = (code, headers = {}) => (res) => res.writeHead(code, headers).end();

// Shapes from DECISIONS.md, used to check webhook payloads.
export const ORDER_KEYS = ['id', 'user_id', 'event_id', 'status', 'items', 'total_cents', 'expires_at', 'card_last4', 'created_at'];
export const REFUND_KEYS = ['id', 'order_id', 'amount_cents', 'ticket_ids', 'created_at'];
export const EVENT_KEYS = [
  'id', 'org_id', 'title', 'description', 'timezone', 'starts_at_local', 'ends_at_local', 'starts_at', 'ends_at', 'status', 'cover_url', 'created_at',
];
export const TICKET_KEYS_NO_CODE = [
  'id', 'order_id', 'event_id', 'ticket_type_id', 'holder_email', 'holder_name', 'status', 'price_cents', 'checked_in_at', 'created_at',
];

export function assertKeys(obj, keys, label = 'object') {
  assert.ok(obj && typeof obj === 'object', `${label} must be an object`);
  for (const k of keys) assert.ok(k in obj, `${label} is missing "${k}"`);
}

// Asserts the envelope every delivery shares and returns the parsed body.
export function assertEnvelope(hit, type) {
  assert.equal(hit.method, 'POST');
  assert.ok(hit.json && typeof hit.json === 'object', `the body is JSON: ${hit.raw.toString('utf8').slice(0, 200)}`);
  assert.deepEqual(Object.keys(hit.json).sort(), ['created_at', 'data', 'id', 'type']);
  assert.ok(typeof hit.json.id === 'string' && hit.json.id.length > 0, 'id is a string');
  assert.equal(hit.json.type, type);
  assert.match(hit.json.created_at, TS);
  assert.ok(hit.json.data && typeof hit.json.data === 'object');
  assert.ok(!hasCodeKey(hit.json.data), 'no ticket code in a webhook');
  return hit.json;
}
