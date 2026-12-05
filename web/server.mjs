import http from 'node:http';
import { createBooking, orderView, guestTag, failure as apiError } from './bridge.mjs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SessionStore, clearCookie, cookie } from './server-session.mjs';
import {
  AUTH,
  VISITOR,
  apiRequest,
  demoWebhook,
  readBody,
  parseJSON,
  transport,
  jsonUpstream,
} from './local-api.mjs';
import { demoHandler } from './demo-workspace.mjs';
import { port } from './local-api.mjs';
const host = '127.0.0.1:' + port;
export const origin = 'http://' + host;
const publicDir = fileURLToPath(new URL('./public', import.meta.url));
const assets = new Map(
  Object.entries({
    '/': 'index.html',
    '/booking.js': 'booking.js',
    '/app.js': 'app.js',
    '/art.js': 'art.js',
    '/catalog.js': 'catalog.js',
    '/style.css': 'style.css',
    '/covers.css': 'covers.css',
    ...Object.fromEntries(
      ['record', 'press', 'film', 'paper'].map((name) => [
        '/posters/' + name + '.webp',
        'posters/' + name + '.webp',
      ]),
    ),
    '/fonts/archivo.woff2': 'fonts/archivo.woff2',
    '/fonts/atkinson.ttf': 'fonts/atkinson.ttf',
  }),
);
const types = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  webp: 'image/webp',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  avif: 'image/avif',
  mp4: 'video/mp4',
};
const safe = (obj, keys) =>
  Object.fromEntries(keys.filter((key) => Object.hasOwn(obj, key)).map((key) => [key, obj[key]]));
const eventView = (e) =>
  safe(e, ['id', 'title', 'description', 'starts_at', 'ends_at', 'timezone', 'status']);
const typeView = (t) =>
  safe(t, ['id', 'name', 'price_cents', 'max_per_order', 'remaining', 'sales_start', 'sales_end']);
const ticketView = (t) =>
  safe(t, ['event_id', 'ticket_type_id', 'status', 'price_cents', 'order_id']);
function legacyGuest(req) {
  const value = cookie(req, 'gatehouse_guest');
  return value && /^[a-zA-Z0-9._~-]+$/.test(value) ? value : undefined;
}
async function newBrowser(res, sessions, upstream) {
  const { token } = await upstream('/auth/register', {
    method: 'POST',
    body: {
      name: 'Ticket holder',
      email: 'guest-' + randomUUID() + '@gatehouse.invalid',
      password: randomBytes(32).toString('hex'),
    },
  });
  sessions.issue(res, VISITOR, { token });
  return { guest: guestTag(token) };
}
async function jsonBody(req) {
  const bytes = await readBody(req, 8192);
  return bytes.length ? parseJSON(bytes) : {};
}
async function list(upstream, path, transform, token) {
  const all = [];
  let cursor;
  do {
    const page = await upstream(path, {
      token,
      query: '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    });
    all.push(...page.items.map(transform));
    cursor = page.next_cursor;
  } while (cursor);
  return all;
}
function orderResponse(result) {
  return { order: orderView(result.order), tickets: (result.tickets || []).map(ticketView) };
}
async function local(req, res, path, sessions, upstream) {
  const account = sessions.get(req, AUTH);
  const visitor = sessions.get(req, VISITOR);
  const legacy = legacyGuest(req);
  const token = account?.data.token || visitor?.data.token || legacy;
  const get = req.method === 'GET',
    post = req.method === 'POST';
  if (post && path === '/local/session') {
    const options = await jsonBody(req);
    if (!options || typeof options !== 'object') throw apiError(400, 'validation_error');
    if (token) {
      try {
        await upstream('/me', { token });
        if (legacy && !account && !visitor) {
          sessions.issue(res, VISITOR, { token });
          clearCookie(res, 'gatehouse_guest');
        }
        return { guest: guestTag(token) };
      } catch (err) {
        if (err.status !== 401 || options.restart !== true) throw err;
      }
    }
    if (options.expectExisting === true && options.restart !== true)
      throw apiError(401, 'unauthenticated');
    if (account) {
      sessions.revoke(account);
      clearCookie(res, AUTH);
      const fallback = visitor?.data.token || legacy;
      if (fallback) {
        try {
          await upstream('/me', { token: fallback });
          return { guest: guestTag(fallback) };
        } catch (err) {
          if (err.status !== 401) throw err;
        }
      }
    }
    sessions.revoke(visitor);
    if (legacy) clearCookie(res, 'gatehouse_guest');
    return newBrowser(res, sessions, upstream);
  }
  if (get && path === '/local/events')
    return { events: await list(upstream, '/events', eventView) };
  const event = path.match(/^\/local\/events\/([\w-]+)(\/orders)?$/);
  if (event && !event[2] && get) {
    const result = await upstream('/events/' + event[1]);
    return { event: eventView(result.event), tickets: result.ticket_types.map(typeView) };
  }
  if (!token) throw apiError(401, 'unauthenticated');
  if (event?.[2] && post) {
    return { order: await createBooking(event[1], token, await jsonBody(req), upstream) };
  }
  if (get && path === '/local/wallet') {
    const [tickets, orders] = await Promise.all([
      list(upstream, '/me/tickets', ticketView, token),
      list(upstream, '/me/orders', orderView, token),
    ]);
    return { tickets, orders };
  }
  const order = path.match(/^\/local\/orders\/([\w-]+)(?:\/(pay|cancel))?$/);
  if (order && ((!order[2] && get) || (post && order[2]))) {
    const opts = { token, method: req.method };
    if (order[2] === 'pay') opts.body = { card_number: '4242'.repeat(4) };
    return orderResponse(
      await upstream('/orders/' + order[1] + (order[2] ? '/' + order[2] : ''), opts),
    );
  }
  throw apiError(404, 'not_found');
}
async function asset(req, res, path, assetRoot) {
  const name = assets.get(path) ?? path.slice(1);
  const type = types[name.split('.').pop()];
  if (
    req.method !== 'GET' ||
    typeof type !== 'string' ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(name)
  ) {
    throw apiError(404, 'not_found');
  }
  const file = resolve(assetRoot, name);
  try {
    // Disallow symlink aliases, even when a nested directory is the link.
    if ((await realpath(file)) !== file || !(await stat(file)).isFile())
      throw apiError(404, 'not_found');
    const contents = await readFile(file);
    res.setHeader('Content-Type', type);
    res.end(contents);
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code)) throw apiError(404, 'not_found');
    throw err;
  }
}
export function createHandler({ sessions, fetcher = fetch, assetRoot = publicDir }) {
  const send = transport(fetcher);
  const upstream = jsonUpstream(send);
  const workspace = demoHandler(sessions, upstream);
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    try {
      // A stateless acknowledgement for the fixed Docker callback. It cannot
      // access browser sessions, register subscriptions, or invoke the API.
      if (
        req.method === 'POST' &&
        req.headers.host === new URL(demoWebhook).host &&
        req.url === new URL(demoWebhook).pathname &&
        req.headers.origin === undefined
      ) {
        await readBody(req, 1024 * 1024);
        res.statusCode = 204;
        return res.end();
      }
      if (req.headers.host !== host) throw apiError(403, 'forbidden');
      // Match the raw origin-form target before any WHATWG dot-segment normalization.
      const [path] = req.url.split('?', 1);
      if (
        !path.startsWith('/') ||
        path.startsWith('//') ||
        path.includes('\\') ||
        req.url.includes('#')
      ) {
        throw apiError(404, 'not_found');
      }
      if (path.startsWith('/local/')) {
        if (req.method !== 'GET' && req.headers.origin !== origin) throw apiError(403, 'forbidden');
        if (path.startsWith('/local/api/')) {
          await apiRequest(
            req,
            res,
            path.slice('/local/api'.length),
            req.url.slice(path.length),
            sessions,
            send,
          );
          return;
        }
        const data =
          path === '/local/demo-workspace' && req.method === 'POST'
            ? await workspace(req, res)
            : await local(req, res, path, sessions, upstream);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
        return;
      }
      await asset(req, res, path, assetRoot);
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      res.statusCode = error.status || 503;
      const code = error.status ? error.code : 'unavailable';
      const official =
        req.url.startsWith('/local/api/') || req.url.split('?')[0] === '/local/demo-workspace';
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({ error: official ? { code, message: code.replaceAll('_', ' ') } : code }),
      );
    }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sessions = new SessionStore(
    fileURLToPath(new URL('./.private/sessions.sqlite', import.meta.url)),
  );
  const server = http.createServer(createHandler({ sessions }));
  server.listen(port, '127.0.0.1', () => console.log('Gatehouse is open at ' + origin));
}
