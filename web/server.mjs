import http from 'node:http';
import { createBooking, orderView, guestTag } from './bridge.mjs';
import { readFile } from 'node:fs/promises';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// Settings: PORT is the local port this site listens on, GATEHOUSE_API is the address of the Gatehouse API.
const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
const api = new URL(process.env.GATEHOUSE_API || 'http://127.0.0.1:8080/api');
if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password || api.search || api.hash)
  throw new Error('GATEHOUSE_API must be a plain http or https address');
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const backend = api.href.replace(/\/+$/, '');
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
};
const safe = (obj, keys) =>
  Object.fromEntries(keys.filter((key) => Object.hasOwn(obj, key)).map((key) => [key, obj[key]]));
const eventView = (e) =>
  safe(e, ['id', 'title', 'description', 'starts_at', 'ends_at', 'timezone', 'status']);
const typeView = (t) =>
  safe(t, ['id', 'name', 'price_cents', 'max_per_order', 'remaining', 'sales_start', 'sales_end']);
const ticketView = (t) =>
  safe(t, ['event_id', 'ticket_type_id', 'status', 'price_cents', 'order_id']);
const apiError = (status, code) => Object.assign(new Error(code), { status, code });
async function upstream(path, { method = 'GET', token, body, key } = {}) {
  const response = await fetch(backend + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw apiError(response.status, result.error?.code || 'request_failed');
  return result;
}
function tokenFor(req) {
  const match = (req.headers.cookie || '').match(/(?:^|; *)gatehouse_guest=([A-Za-z0-9._~%-]+)/);
  return match ? decodeURIComponent(match[1]) : undefined;
}
async function newBrowser(res) {
  const { token } = await upstream('/auth/register', {
    method: 'POST',
    body: {
      name: 'Ticket holder',
      email: 'guest-' + randomUUID() + '@gatehouse.invalid',
      password: randomBytes(32).toString('hex'),
    },
  });
  res.setHeader(
    'Set-Cookie',
    'gatehouse_guest=' +
      encodeURIComponent(token) +
      '; HttpOnly; SameSite=Strict; Path=/local/; Max-Age=86400',
  );
  return { guest: guestTag(token) };
}
async function jsonBody(req) {
  let size = 0,
    parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw apiError(413, 'payload_too_large');
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString() || '{}');
  } catch {
    throw apiError(400, 'validation_error');
  }
}
async function list(path, transform, token) {
  const all = [];
  let cursor;
  do {
    const page = await upstream(
      path + '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      { token },
    );
    all.push(...page.items.map(transform));
    cursor = page.next_cursor;
  } while (cursor);
  return all;
}
function orderResponse(result) {
  return { order: orderView(result.order), tickets: (result.tickets || []).map(ticketView) };
}
async function local(req, res, path) {
  const token = tokenFor(req);
  if (req.method === 'POST' && req.headers.origin !== origin) throw apiError(403, 'forbidden');
  const get = req.method === 'GET',
    post = req.method === 'POST';
  if (post && path === '/local/session') {
    const options = await jsonBody(req);
    if (!options || typeof options !== 'object') throw apiError(400, 'validation_error');
    if (token) {
      try {
        await upstream('/me', { token });
        return { guest: guestTag(token) };
      } catch (err) {
        if (err.status !== 401 || options.restart !== true) throw err;
      }
    }
    if (options.expectExisting === true && options.restart !== true)
      throw apiError(401, 'unauthenticated');
    return newBrowser(res);
  }
  if (get && path === '/local/events') return { events: await list('/events', eventView) };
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
      list('/me/tickets', ticketView, token),
      list('/me/orders', orderView, token),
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
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  try {
    if (req.headers.host !== host) throw apiError(403, 'forbidden');
    const path = new URL(req.url, origin).pathname;
    if (path.startsWith('/local/')) {
      const data = await local(req, res, path);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
      return;
    }
    if (req.method !== 'GET' || !assets.has(path)) throw apiError(404, 'not_found');
    const name = assets.get(path);
    const contents = await readFile(fileURLToPath(new URL('./public/' + name, import.meta.url)));
    res.setHeader('Content-Type', types[name.split('.').pop()]);
    res.end(contents);
  } catch (error) {
    res.statusCode = error.status || 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: error.code && error.status ? error.code : 'unavailable' }));
  }
});
server.listen(port, '127.0.0.1', () => console.log('Gatehouse is open at ' + origin));
