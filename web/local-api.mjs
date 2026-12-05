import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { failure } from './bridge.mjs';
import { clearCookie } from './server-session.mjs';

export const AUTH = 'gatehouse_session';
export const VISITOR = 'gatehouse_visitor';
export const DEMO = 'gatehouse_workspace';
// Dedicated Docker Desktop callback. The demo listener only discards deliveries.
// Setting: PORT is the local port this site listens on. It always binds to 127.0.0.1.
export const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
export const demoWebhook = 'http://host.docker.internal:' + port + '/local/demo-webhook';
// Setting: GATEHOUSE_API is the address of the Gatehouse API.
const api = new URL(process.env.GATEHOUSE_API || 'http://127.0.0.1:8080/api');
if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password || api.search || api.hash)
  throw new Error('GATEHOUSE_API must be a plain http or https address');
const backend = api.href.replace(/\/+$/, '');
const rules = [
  ['GET', '/health'],
  ['POST', '/auth/register', '/auth/login', '/auth/logout'],
  ['GET', '/me', '/me/orders', '/me/tickets'],
  [
    'GET POST',
    '/orgs',
    '/orgs/:id/members',
    '/orgs/:id/events',
    '/orgs/:id/teams',
    '/orgs/:id/teams/:id/members',
    '/orgs/:id/webhooks',
  ],
  [
    'GET',
    '/orgs/:id',
    '/orgs/:id/orders',
    '/orgs/:id/ledger',
    '/orgs/:id/webhooks/:id/deliveries',
    '/events',
    '/events/:id',
    '/events/:id/cover',
    '/orders/:id',
    '/events/:id/ticket-types/:id/waitlist/me',
    '/orgs/:id/events/:id/attendees',
    '/orgs/:id/events/:id/attendees.csv',
  ],
  ['PATCH DELETE', '/orgs/:id/members/:id', '/orgs/:id/teams/:id'],
  ['DELETE', '/orgs/:id/teams/:id/members/:id', '/orgs/:id/webhooks/:id'],
  ['GET PATCH', '/orgs/:id/events/:id'],
  [
    'POST',
    '/orgs/:id/events/:id/publish',
    '/orgs/:id/events/:id/cancel',
    '/orgs/:id/events/:id/ticket-types',
    '/orgs/:id/events/:id/check-in',
    '/orgs/:id/events/:id/attendees/import',
    '/orgs/:id/orders/:id/refunds',
    '/events/:id/orders',
    '/orders/:id/pay',
    '/orders/:id/cancel',
  ],
  ['PATCH', '/orgs/:id/events/:id/ticket-types/:id'],
  ['POST DELETE', '/events/:id/ticket-types/:id/waitlist'],
  ['PUT', '/orgs/:id/events/:id/cover'],
];
const routes = rules.flatMap(([methods, ...paths]) =>
  paths.map((path) => ({
    methods: methods.split(' '),
    template: path,
    pattern: new RegExp(
      '^' + path.replaceAll('.', '\\.').replaceAll(':id', '[A-Za-z0-9_~-][A-Za-z0-9_.~-]*') + '$',
    ),
  })),
);
export function routeFor(method, path) {
  return routes.find((r) => r.methods.includes(method) && r.pattern.test(path))?.template;
}
export async function readBody(req, maxBytes) {
  if (Number(req.headers['content-length']) > maxBytes) throw failure(413, 'payload_too_large');
  let size = 0;
  const chunks = [];
  // Leave the socket open long enough to deliver the 413 on chunked uploads.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw failure(413, 'payload_too_large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function parseJSON(bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw failure(400, 'validation_error');
  }
}
// All callers, including the server-owned fixture builder, use this same method/path boundary.
export function transport(fetcher) {
  return async (method, path, { token, query = '', body, type, key } = {}) => {
    if (!routeFor(method, path) || (query && !query.startsWith('?')))
      throw failure(404, 'not_found');
    return fetcher(backend + path + query, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(type ? { 'Content-Type': type } : {}),
        ...(key !== undefined ? { 'Idempotency-Key': key } : {}),
      },
      body,
    });
  };
}
export function jsonUpstream(send) {
  return async (path, { method = 'GET', token, body, key, query } = {}) => {
    const response = await send(method, path, {
      token,
      key,
      query,
      body: body === undefined ? undefined : JSON.stringify(body),
      type: body === undefined ? undefined : 'application/json',
    });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw failure(response.status, data?.error?.code || 'request_failed');
    return data;
  };
}

export async function apiRequest(req, res, path, query, sessions, send) {
  const route = routeFor(req.method, path);
  if (!route) throw failure(404, 'not_found');
  const auth = sessions.get(req, AUTH);
  const identity = auth || sessions.get(req, VISITOR);
  const options = { query, token: identity?.data.token, key: req.headers['idempotency-key'] };
  if (req.method !== 'GET') {
    const isImport = route.endsWith('/attendees/import');
    const isCover = route.endsWith('/cover');
    // Multipart framing is in addition to the upstream's per-file size limit.
    const max = isCover ? 5 * 1024 * 1024 + 65536 : isImport ? 1024 * 1024 + 65536 : 1024 * 1024;
    const bytes = await readBody(req, max);
    options.type = req.headers['content-type'];
    if (bytes.length) {
      options.body = bytes;
      const mime = options.type?.split(';')[0].trim().toLowerCase();
      if (mime !== (isCover || isImport ? 'multipart/form-data' : 'application/json')) {
        throw failure(400, 'unsupported_media_type');
      }
    }
  }
  if (req.method === 'POST' && route === '/orgs/:id/webhooks' && options.body) {
    const hook = parseJSON(options.body);
    if (hook?.url !== demoWebhook) throw failure(400, 'validation_error');
    // Use the checked JSON object for forwarding, independent of parser or charset differences.
    options.body = JSON.stringify(hook);
    options.type = 'application/json';
  }
  const response = await send(req.method, path, options);
  res.statusCode = response.status;
  const retry = response.headers.get('retry-after');
  if (retry) res.setHeader('Retry-After', retry);
  if (route === '/auth/logout' && (response.ok || response.status === 401)) {
    sessions.revoke(identity);
    if (identity?.name === VISITOR) clearCookie(res, VISITOR);
    sessions.revoke(sessions.get(req, DEMO));
    clearCookie(res, AUTH);
    clearCookie(res, DEMO);
  }
  if (response.status === 204) return res.end();
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (type === 'application/json') {
    res.setHeader('Content-Type', 'application/json');
    if (route === '/auth/login' || route === '/auth/register') {
      const data = await response.json();
      if (!response.ok) return res.end(JSON.stringify({ error: data.error }));
      if (typeof data.token !== 'string' || !data.token || !data.user)
        throw failure(502, 'unavailable');
      sessions.issue(res, AUTH, { token: data.token });
      sessions.revoke(auth);
      return res.end(JSON.stringify({ user: data.user }));
    }
    if (route === '/orgs/:id/webhooks' && req.method === 'POST' && response.ok) {
      const { webhook } = await response.json();
      return res.end(JSON.stringify({ webhook, secret: null }));
    }
  } else if (
    response.ok &&
    req.method === 'GET' &&
    route.endsWith('/attendees.csv') &&
    type === 'text/csv'
  ) {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="attendees.csv"');
  } else if (
    response.ok &&
    req.method === 'GET' &&
    route === '/events/:id/cover' &&
    ['image/jpeg', 'image/png'].includes(type)
  ) {
    res.setHeader('Content-Type', type);
  } else {
    throw failure(502, 'unavailable');
  }
  if (!response.body) return res.end();
  await pipeline(Readable.fromWeb(response.body), res);
}
