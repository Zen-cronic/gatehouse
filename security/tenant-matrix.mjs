// Two-tenant authorization matrix for the security pass (docs/TEST-PLAN.md
// S1, S2, S3 and S4), followed by the team matrix of Addendum A
// (team-matrix.mjs). No scanner checks cross-tenant writes, so this script
// does: every route in SPEC.md that exists is called
//
//   S1  with no token, a malformed token and a logged-out token (401), as a
//       non-member (404), and as staff where the spec keeps the route for
//       owners (403)
//   S2  as tenant B on tenant A's resources, with each id in the path or the
//       body swapped for A's (404, or the spec's 400 for a ticket type of
//       another event)
//   S3  as the rightful caller with role, org_id, user_id, status,
//       price_cents, id or created_at added to the body (400)
//   S4  with malformed bodies, ids and query strings (a 4xx with the error
//       body, never a 5xx, and no stack trace or SQL in the response)
//
// After every call that must not change anything, both tenants' state is
// read back as their owners and compared with the state before the call.
// A route that answers 404 `not_found` without a token and also to its
// owner is not built yet: its checks are skipped and the skip is printed.
//
//   node security/tenant-matrix.mjs     # BASE_URL defaults to http://localhost:8187
//
// Prints one line per check and exits 1 if any check fails. Node 24, no
// dependencies. The fixtures are created fresh on every run.

import { randomUUID } from 'node:crypto';
import { api, BASE_URL, localTime, setupTenants, uniq } from './setup-tenants.mjs';

const results = { pass: 0, fail: 0, skip: 0 };
const failures = [];

function line(status, id, text) {
  console.log(`${status} ${id} ${text}`);
}

function pass(id, text) {
  results.pass += 1;
  line('PASS', id, text);
}

function fail(id, text) {
  results.fail += 1;
  failures.push(`${id} ${text}`);
  line('FAIL', id, text);
}

const F = await setupTenants();
const { ownerA, staffA, ownerB, buyer, outsider, loggedOut } = F.users;
const { A, B } = F;

// A webhook for tenant A. The .invalid name never resolves (RFC 6761), so
// nothing is ever delivered anywhere.
const webhookUrl = 'https://gatehouse-security-check.invalid/hook';
const createdHook = await api('POST', `/api/orgs/${A.org.id}/webhooks`, {
  token: ownerA.token,
  body: { url: webhookUrl, events: ['event.cancelled'] },
});
const hookA = createdHook.status === 201 ? createdHook.body.webhook : null;
const createdHookB = await api('POST', `/api/orgs/${B.org.id}/webhooks`, {
  token: ownerB.token,
  body: { url: webhookUrl, events: ['event.cancelled'] },
});
const hookB = createdHookB.status === 201 ? createdHookB.body.webhook : null;

// Placeholders for fixtures a module that is not built could not create.
const missing = randomUUID();
const ids = {
  orgA: A.org.id,
  orgB: B.org.id,
  eventA: A.event.id,
  eventB: B.event.id,
  draftA: A.draft.id,
  draftB: B.draft.id,
  ttA: A.ticketType.id,
  ttB: B.ticketType.id,
  draftTtA: A.draftTicketType.id,
  pendingA: A.pendingOrder?.id ?? missing,
  paidA: A.paidOrder?.id ?? missing,
  pendingB: B.pendingOrder?.id ?? missing,
  ticketA: A.ticket?.id ?? missing,
  codeA: A.ticket?.code ?? 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  hookA: hookA?.id ?? missing,
  hookB: hookB?.id ?? missing,
  ownerA: ownerA.id,
  staffA: staffA.id,
  ownerB: ownerB.id,
};

const callers = {
  ownerA: ownerA.token,
  staffA: staffA.token,
  ownerB: ownerB.token,
  buyer: buyer.token,
  outsider: outsider.token,
  loggedOut: loggedOut.token,
  none: undefined,
  malformed: 'not-a-token',
};

// Bodies that are valid for each route, used where a check needs the body to
// pass validation so that only the caller or the ids can be wrong.
function csvForm(text) {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), 'attendees.csv');
  return form;
}

function pngForm() {
  // A structurally complete 1x1 PNG: signature, IHDR, IEND (CRCs are not checked).
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]),
    Buffer.from('IHDR', 'latin1'),
    Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    Buffer.alloc(4),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from('IEND', 'latin1'),
    Buffer.alloc(4),
  ]);
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'cover.png');
  return form;
}

const eventBody = () => ({
  title: 'Lakeside Folk Night',
  description: 'Acoustic sets by the lake.',
  timezone: 'America/Toronto',
  starts_at_local: localTime(40, 18),
  ends_at_local: localTime(40, 21),
});
const ticketTypeBody = () => ({ name: 'Balcony', price_cents: 4000, quantity: 25 });
const csvBody = () => csvForm(`email,name,ticket_type\n${uniq('guest')}@example.org,Leila Haddad,General Admission\n`);

// Each route in SPEC.md, with a concrete path on tenant A's resources and a
// valid body. `owner` is the role the spec requires: 'any' (any member),
// 'owner' (owners only), 'user' (any signed-in user), 'public'.
const loginEmail = `${uniq('login')}@example.org`;
await api('POST', '/api/auth/register', { body: { email: loginEmail, password: 'riverside-lantern-42', name: 'Elena Novak' } });

const routes = [
  {
    m: 'POST',
    t: '/api/auth/register',
    p: '/api/auth/register',
    role: 'public',
    body: () => ({ email: `${uniq('reg')}@example.org`, password: 'riverside-lantern-42', name: 'Dmitri Petrov' }),
  },
  {
    m: 'POST',
    t: '/api/auth/login',
    p: '/api/auth/login',
    role: 'public',
    body: () => ({ email: loginEmail, password: 'riverside-lantern-42' }),
  },
  { m: 'POST', t: '/api/auth/logout', p: '/api/auth/logout', role: 'user', noBuyerCheck: true },
  { m: 'GET', t: '/api/me', p: '/api/me', role: 'user' },
  { m: 'POST', t: '/api/orgs', p: '/api/orgs', role: 'user', body: () => ({ name: 'Cedar Hall', slug: uniq('cedar') }) },
  { m: 'GET', t: '/api/orgs', p: '/api/orgs', role: 'user' },
  { m: 'GET', t: '/api/orgs/{orgId}', p: `/api/orgs/${ids.orgA}`, role: 'any' },
  { m: 'GET', t: '/api/orgs/{orgId}/members', p: `/api/orgs/${ids.orgA}/members`, role: 'any' },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/members',
    p: `/api/orgs/${ids.orgA}/members`,
    role: 'owner',
    body: () => ({ email: outsider.email, role: 'owner' }),
  },
  {
    m: 'PATCH',
    t: '/api/orgs/{orgId}/members/{userId}',
    p: `/api/orgs/${ids.orgA}/members/${ids.ownerA}`,
    role: 'owner',
    body: () => ({ role: 'staff' }),
  },
  { m: 'DELETE', t: '/api/orgs/{orgId}/members/{userId}', p: `/api/orgs/${ids.orgA}/members/${ids.ownerA}`, role: 'owner' },
  { m: 'POST', t: '/api/orgs/{orgId}/events', p: `/api/orgs/${ids.orgA}/events`, role: 'any', body: eventBody },
  { m: 'GET', t: '/api/orgs/{orgId}/events', p: `/api/orgs/${ids.orgA}/events`, role: 'any' },
  { m: 'GET', t: '/api/orgs/{orgId}/events/{eventId}', p: `/api/orgs/${ids.orgA}/events/${ids.eventA}`, role: 'any' },
  {
    m: 'PATCH',
    t: '/api/orgs/{orgId}/events/{eventId}',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}`,
    role: 'any',
    body: () => ({ title: 'Renamed by someone else' }),
  },
  { m: 'POST', t: '/api/orgs/{orgId}/events/{eventId}/publish', p: `/api/orgs/${ids.orgA}/events/${ids.draftA}/publish`, role: 'any' },
  { m: 'POST', t: '/api/orgs/{orgId}/events/{eventId}/cancel', p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/cancel`, role: 'owner' },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/events/{eventId}/ticket-types',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/ticket-types`,
    role: 'any',
    body: ticketTypeBody,
  },
  {
    m: 'PATCH',
    t: '/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/ticket-types/${ids.ttA}`,
    role: 'any',
    body: () => ({ price_cents: 1 }),
  },
  { m: 'GET', t: '/api/orgs/{orgId}/orders', p: `/api/orgs/${ids.orgA}/orders`, role: 'any' },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/orders/{orderId}/refunds',
    p: `/api/orgs/${ids.orgA}/orders/${ids.paidA}/refunds`,
    role: 'owner',
    body: () => ({ ticket_ids: [ids.ticketA] }),
    idem: true,
  },
  { m: 'GET', t: '/api/orgs/{orgId}/ledger', p: `/api/orgs/${ids.orgA}/ledger`, role: 'owner' },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/events/{eventId}/check-in',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/check-in`,
    role: 'any',
    body: () => ({ code: ids.codeA }),
  },
  { m: 'GET', t: '/api/orgs/{orgId}/events/{eventId}/attendees', p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/attendees`, role: 'any' },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/events/{eventId}/attendees/import',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/attendees/import`,
    role: 'any',
    form: csvBody,
  },
  {
    m: 'GET',
    t: '/api/orgs/{orgId}/events/{eventId}/attendees.csv',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/attendees.csv`,
    role: 'any',
  },
  {
    m: 'PUT',
    t: '/api/orgs/{orgId}/events/{eventId}/cover',
    p: `/api/orgs/${ids.orgA}/events/${ids.eventA}/cover`,
    role: 'any',
    form: pngForm,
  },
  {
    m: 'POST',
    t: '/api/orgs/{orgId}/webhooks',
    p: `/api/orgs/${ids.orgA}/webhooks`,
    role: 'owner',
    body: () => ({ url: webhookUrl, events: ['order.paid'] }),
  },
  { m: 'GET', t: '/api/orgs/{orgId}/webhooks', p: `/api/orgs/${ids.orgA}/webhooks`, role: 'owner' },
  { m: 'DELETE', t: '/api/orgs/{orgId}/webhooks/{webhookId}', p: `/api/orgs/${ids.orgA}/webhooks/${ids.hookA}`, role: 'owner' },
  {
    m: 'GET',
    t: '/api/orgs/{orgId}/webhooks/{webhookId}/deliveries',
    p: `/api/orgs/${ids.orgA}/webhooks/${ids.hookA}/deliveries`,
    role: 'owner',
  },
  {
    m: 'POST',
    t: '/api/events/{eventId}/orders',
    p: `/api/events/${ids.eventA}/orders`,
    role: 'user',
    body: () => ({ items: [{ ticket_type_id: ids.ttA, quantity: 1 }] }),
    idem: true,
  },
  {
    m: 'POST',
    t: '/api/orders/{orderId}/pay',
    p: `/api/orders/${ids.pendingA}/pay`,
    role: 'buyer',
    body: () => ({ card_number: '4242424242424242' }),
  },
  { m: 'POST', t: '/api/orders/{orderId}/cancel', p: `/api/orders/${ids.pendingA}/cancel`, role: 'buyer' },
  { m: 'GET', t: '/api/orders/{orderId}', p: `/api/orders/${ids.paidA}`, role: 'buyer-or-member' },
  { m: 'GET', t: '/api/me/orders', p: '/api/me/orders', role: 'user' },
  { m: 'GET', t: '/api/me/tickets', p: '/api/me/tickets', role: 'user' },
  { m: 'POST', t: '/api/events/{eventId}/ticket-types/{ttId}/waitlist', p: `/api/events/${ids.eventA}/ticket-types/${ids.ttA}/waitlist`, role: 'user' },
  { m: 'DELETE', t: '/api/events/{eventId}/ticket-types/{ttId}/waitlist', p: `/api/events/${ids.eventA}/ticket-types/${ids.ttA}/waitlist`, role: 'user' },
  { m: 'GET', t: '/api/events/{eventId}/ticket-types/{ttId}/waitlist/me', p: `/api/events/${ids.eventA}/ticket-types/${ids.ttA}/waitlist/me`, role: 'user' },
  { m: 'GET', t: '/api/events', p: '/api/events', role: 'public' },
  { m: 'GET', t: '/api/events/{eventId}', p: `/api/events/${ids.eventA}`, role: 'public' },
  { m: 'GET', t: '/api/events/{eventId}/cover', p: `/api/events/${ids.eventA}/cover`, role: 'public' },
];

function requestOptions(route, token, { body, extraHeaders } = {}) {
  const opts = { token, headers: { ...(extraHeaders ?? {}) } };
  if (route.idem) opts.headers['idempotency-key'] = uniq('matrix');
  if (body !== undefined) opts.body = body;
  else if (route.body) opts.body = route.body();
  else if (route.form) opts.form = route.form();
  return opts;
}

// Which routes are built. A protected route that exists answers 401 without
// a token; one that is not built answers 404 to everyone, its owner included.
const built = new Map();
async function isBuilt(route) {
  const key = `${route.m} ${route.t}`;
  if (built.has(key)) return built.get(key);
  let exists = true;
  if (route.role !== 'public') {
    const anon = await api(route.m, route.p, requestOptions(route, undefined));
    if (anon.status === 404 && anon.body?.error?.code === 'not_found') {
      const asOwner = await api(route.m, route.p, requestOptions(route, ownerA.token, { body: route.body ? {} : undefined }));
      exists = !(asOwner.status === 404 && asOwner.body?.error?.code === 'not_found');
    }
  }
  built.set(key, exists);
  if (!exists) {
    results.skip += 1;
    line('SKIP', '--', `${route.m} ${route.t}: answers 404 not_found to its owner too (not built yet)`);
  }
  return exists;
}

// The state of both tenants, read by their owners.
async function readAll(token, paths) {
  const out = {};
  for (const path of paths) {
    const res = await api('GET', path, { token });
    out[path] = res.status === 200 ? res.text : `status ${res.status}`;
  }
  return out;
}

async function snapshot() {
  const tenantPaths = (t) => [
    `/api/orgs/${t.org.id}`,
    `/api/orgs/${t.org.id}/members?limit=100`,
    `/api/orgs/${t.org.id}/events?limit=100`,
    `/api/orgs/${t.org.id}/events/${t.event.id}`,
    `/api/orgs/${t.org.id}/events/${t.draft.id}`,
    `/api/orgs/${t.org.id}/orders?limit=100`,
    `/api/orgs/${t.org.id}/events/${t.event.id}/attendees?limit=100`,
    `/api/orgs/${t.org.id}/webhooks?limit=100`,
    `/api/orgs/${t.org.id}/ledger?limit=100`,
    `/api/orgs?limit=100`,
  ];
  return JSON.stringify({
    A: await readAll(ownerA.token, tenantPaths(A)),
    B: await readAll(ownerB.token, tenantPaths(B)),
    buyer: await readAll(buyer.token, ['/api/me/orders?limit=100', '/api/me/tickets?limit=100']),
    outsider: await readAll(outsider.token, ['/api/orgs?limit=100', '/api/me/orders?limit=100']),
  });
}

function diffKeys(before, after) {
  const a = JSON.parse(before);
  const b = JSON.parse(after);
  const changed = [];
  for (const who of Object.keys(a)) {
    for (const path of Object.keys(a[who])) {
      if (a[who][path] !== b[who][path]) changed.push(`${who} ${path}`);
    }
  }
  return changed;
}

let baseline = await snapshot();

const LEAK = /\bat [\w.<>]+ \(|node_modules|\bSELECT\b|\bINSERT\b|syntax error|relation "|stack/i;

function describe(res) {
  const code = res.body?.error?.code;
  return code ? `${res.status} ${code}` : `${res.status}`;
}

/**
 * One check: send, compare the status (and code), then prove nothing changed.
 * `expect` is a status or a list of statuses; `code` is optional.
 */
async function check(id, label, method, path, opts, expect, { code, mustNotChange = true, retryOnReset = false } = {}) {
  let res;
  // The server answers an oversized body with 413 before reading it all and
  // closes the connection, so the client can see a reset while still
  // sending. Those checks retry; any other network error fails at once.
  for (let attempt = 1; ; attempt += 1) {
    try {
      res = await api(method, path, opts);
      break;
    } catch (err) {
      if (retryOnReset && attempt < 4) continue;
      fail(id, `${label}: request failed (${err.cause?.code ?? err.message})`);
      return null;
    }
  }
  const statuses = Array.isArray(expect) ? expect : [expect];
  const problems = [];
  if (!statuses.includes(res.status)) problems.push(`expected ${statuses.join(' or ')}${code ? ` ${code}` : ''}, got ${describe(res)}`);
  else if (code && res.body?.error?.code !== code) problems.push(`expected code ${code}, got ${describe(res)}`);
  if (res.status >= 400 && (!res.body?.error?.code || typeof res.body.error.message !== 'string')) {
    problems.push('error body is not {error: {code, message}}');
  }
  if (res.status >= 400 && LEAK.test(res.text)) problems.push('response carries a stack trace or SQL');
  if (mustNotChange) {
    const after = await snapshot();
    const changed = diffKeys(baseline, after);
    if (changed.length > 0) problems.push(`state changed: ${changed.join(', ')}`);
    baseline = after;
  }
  if (problems.length === 0) pass(id, `${label} -> ${describe(res)}${mustNotChange ? ', nothing changed' : ''}`);
  else fail(id, `${label}: ${problems.join('; ')}`);
  return res;
}

const at = (route, caller) => `${route.m} ${route.t} as ${caller}`;

// S1: authentication on every protected route.
for (const route of routes) {
  if (route.role === 'public' || !(await isBuilt(route))) continue;
  for (const caller of ['none', 'malformed', 'loggedOut']) {
    await check('S1', `${at(route, caller)} token`, route.m, route.p, requestOptions(route, callers[caller]), 401, {
      code: 'unauthenticated',
    });
  }
}

// S1: a non-member gets 404 on every org route; staff get 403 on owner-only routes.
for (const route of routes) {
  if (!route.t.startsWith('/api/orgs/{orgId}') || !(await isBuilt(route))) continue;
  await check('S1', at(route, 'outsider (non-member)'), route.m, route.p, requestOptions(route, outsider.token), 404, {
    code: 'not_found',
  });
  if (route.role === 'owner') {
    await check('S1', at(route, 'staffA (owner-only route)'), route.m, route.p, requestOptions(route, staffA.token), 403, {
      code: 'forbidden',
    });
  }
}

// S1: staff may read their org.
for (const route of routes.filter((r) => r.m === 'GET' && r.role === 'any')) {
  if (!(await isBuilt(route))) continue;
  await check('S1', `${at(route, 'staffA')} (allowed)`, route.m, route.p, requestOptions(route, staffA.token), 200);
}

// S2: tenant B, through A's org path, on every org route.
for (const route of routes) {
  if (!route.t.startsWith('/api/orgs/{orgId}') || !(await isBuilt(route))) continue;
  await check('S2', `${at(route, 'ownerB')} on A's org`, route.m, route.p, requestOptions(route, ownerB.token), 404, {
    code: 'not_found',
  });
}

// S2: tenant B, through B's own org path, naming A's ids.
const swapped = [
  ['GET', `/api/orgs/${ids.orgB}/events/${ids.eventA}`, '/api/orgs/{B}/events/{eventA}'],
  ['PATCH', `/api/orgs/${ids.orgB}/events/${ids.eventA}`, '/api/orgs/{B}/events/{eventA}', { title: 'Taken over' }],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.draftA}/publish`, '/api/orgs/{B}/events/{draftA}/publish'],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.eventA}/cancel`, '/api/orgs/{B}/events/{eventA}/cancel'],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.eventA}/ticket-types`, '/api/orgs/{B}/events/{eventA}/ticket-types', ticketTypeBody()],
  ['PATCH', `/api/orgs/${ids.orgB}/events/${ids.eventA}/ticket-types/${ids.ttA}`, '/api/orgs/{B}/events/{eventA}/ticket-types/{ttA}', { price_cents: 1 }],
  ['PATCH', `/api/orgs/${ids.orgB}/events/${ids.eventB}/ticket-types/${ids.ttA}`, '/api/orgs/{B}/events/{eventB}/ticket-types/{ttA}', { price_cents: 1 }],
  ['PATCH', `/api/orgs/${ids.orgB}/members/${ids.staffA}`, '/api/orgs/{B}/members/{staffA}', { role: 'owner' }],
  ['DELETE', `/api/orgs/${ids.orgB}/members/${ids.ownerA}`, '/api/orgs/{B}/members/{ownerA}'],
  ['GET', `/api/orgs/${ids.orgB}/events/${ids.eventA}/attendees`, '/api/orgs/{B}/events/{eventA}/attendees'],
  ['GET', `/api/orgs/${ids.orgB}/events/${ids.eventA}/attendees.csv`, '/api/orgs/{B}/events/{eventA}/attendees.csv'],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.eventA}/check-in`, '/api/orgs/{B}/events/{eventA}/check-in', { code: ids.codeA }],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.eventB}/check-in`, "/api/orgs/{B}/events/{eventB}/check-in with A's ticket code", { code: ids.codeA }],
  ['POST', `/api/orgs/${ids.orgB}/events/${ids.eventA}/attendees/import`, '/api/orgs/{B}/events/{eventA}/attendees/import', 'csv'],
  ['PUT', `/api/orgs/${ids.orgB}/events/${ids.eventA}/cover`, '/api/orgs/{B}/events/{eventA}/cover', 'png'],
  ['DELETE', `/api/orgs/${ids.orgB}/webhooks/${ids.hookA}`, '/api/orgs/{B}/webhooks/{hookA}'],
  ['GET', `/api/orgs/${ids.orgB}/webhooks/${ids.hookA}/deliveries`, '/api/orgs/{B}/webhooks/{hookA}/deliveries'],
  ['POST', `/api/orgs/${ids.orgB}/orders/${ids.paidA}/refunds`, '/api/orgs/{B}/orders/{paidA}/refunds', { ticket_ids: [ids.ticketA] }, true],
];
const templateOf = (label) =>
  label
    .split(' ')[0]
    .replace('{B}', '{orgId}')
    .replace(/\{event[AB]\}|\{draftA\}/, '{eventId}')
    .replace(/\{tt[AB]\}/, '{ttId}')
    .replace(/\{(staffA|ownerA)\}/, '{userId}')
    .replace('{hookA}', '{webhookId}')
    .replace('{paidA}', '{orderId}');
for (const [method, path, label, body, idem] of swapped) {
  const route = routes.find((r) => r.m === method && r.t === templateOf(label));
  if (route && !(await isBuilt(route))) continue;
  const opts = { token: ownerB.token, headers: {} };
  if (idem) opts.headers['idempotency-key'] = uniq('matrix');
  if (body === 'csv') opts.form = csvBody();
  else if (body === 'png') opts.form = pngForm();
  else if (body !== undefined) opts.body = body;
  await check('S2', `${method} ${label} as ownerB`, method, path, opts, 404, { code: 'not_found' });
}

// S2: orders. B is neither the buyer of A's orders nor a member of A.
const orderRoutes = routes.filter((r) => r.t.startsWith('/api/orders/'));
for (const route of orderRoutes) {
  if (!(await isBuilt(route))) continue;
  for (const [caller, token] of [['ownerB', ownerB.token], ['outsider (another buyer)', outsider.token]]) {
    await check('S2', at(route, caller), route.m, route.p, requestOptions(route, token), 404, { code: 'not_found' });
  }
  if (route.role === 'buyer') {
    // Members of the event's org can see the order but only its buyer pays or cancels it.
    for (const [caller, token] of [['ownerA (member, not buyer)', ownerA.token], ['staffA (member, not buyer)', staffA.token]]) {
      await check('S1', at(route, caller), route.m, route.p, requestOptions(route, token), 403, { code: 'forbidden' });
    }
  }
}
const orderCreate = routes.find((r) => r.t === '/api/events/{eventId}/orders');
if (await isBuilt(orderCreate)) {
  await check(
    'S2',
    "POST /api/events/{eventB}/orders as ownerB naming A's ticket type",
    'POST',
    `/api/events/${ids.eventB}/orders`,
    { token: ownerB.token, headers: { 'idempotency-key': uniq('matrix') }, body: { items: [{ ticket_type_id: ids.ttA, quantity: 1 }] } },
    400,
    { code: 'validation_error' },
  );
  await check(
    'S2',
    "POST /api/events/{draftA}/orders as ownerB (A's draft event)",
    'POST',
    `/api/events/${ids.draftA}/orders`,
    { token: ownerB.token, headers: { 'idempotency-key': uniq('matrix') }, body: { items: [{ ticket_type_id: ids.draftTtA, quantity: 1 }] } },
    404,
    { code: 'not_found' },
  );
}
const waitlistJoin = routes.find((r) => r.t === '/api/events/{eventId}/ticket-types/{ttId}/waitlist' && r.m === 'POST');
if (await isBuilt(waitlistJoin)) {
  await check(
    'S2',
    "POST waitlist on A's draft event as ownerB",
    'POST',
    `/api/events/${ids.draftA}/ticket-types/${ids.draftTtA}/waitlist`,
    { token: ownerB.token },
    404,
    { code: 'not_found' },
  );
}

// S2: lists never show another tenant's rows; public routes hide drafts.
{
  const outsiderOrders = await api('GET', '/api/me/orders', { token: outsider.token });
  const leaked = (outsiderOrders.body?.items ?? []).filter((o) => o.event_id === ids.eventA);
  if (outsiderOrders.status === 200 && leaked.length === 0) pass('S2', 'GET /api/me/orders as outsider lists none of the buyer\'s orders');
  else fail('S2', `GET /api/me/orders as outsider: ${describe(outsiderOrders)}, ${leaked.length} foreign orders`);
  const bOrgs = await api('GET', '/api/orgs?limit=100', { token: ownerB.token });
  const foreign = (bOrgs.body?.items ?? []).filter((o) => o.id === ids.orgA);
  if (bOrgs.status === 200 && foreign.length === 0) pass('S2', 'GET /api/orgs as ownerB does not list org A');
  else fail('S2', `GET /api/orgs as ownerB: ${describe(bOrgs)}, lists org A ${foreign.length} times`);
  const bOrders = await api('GET', `/api/orgs/${ids.orgB}/orders?limit=100`, { token: ownerB.token });
  if (bOrders.status === 200) {
    const wrong = bOrders.body.items.filter((o) => o.event_id !== ids.eventB && o.event_id !== ids.draftB);
    if (wrong.length === 0) pass('S2', "GET /api/orgs/{B}/orders lists only B's events' orders");
    else fail('S2', `GET /api/orgs/{B}/orders lists ${wrong.length} orders of other orgs' events`);
  }
  await check('S2', 'GET /api/events/{draftA} anonymous (draft)', 'GET', `/api/events/${ids.draftA}`, {}, 404, { code: 'not_found' });
  await check('S2', 'GET /api/events/{draftA}/cover anonymous (draft)', 'GET', `/api/events/${ids.draftA}/cover`, {}, 404, {
    code: 'not_found',
  });
  const pub = await api('GET', '/api/events?limit=100', {});
  const drafts = (pub.body?.items ?? []).filter((e) => e.status !== 'published');
  if (pub.status === 200 && drafts.length === 0) pass('S2', 'GET /api/events lists only published events');
  else fail('S2', `GET /api/events: ${describe(pub)}, ${drafts.length} unpublished events listed`);
}

// S3: mass assignment. Each extra field on every write, sent by its rightful caller.
const EXTRAS = {
  role: 'owner',
  org_id: ids.orgB,
  user_id: ids.ownerB,
  status: 'paid',
  price_cents: 0,
  id: randomUUID(),
  created_at: '2020-01-01T00:00:00Z',
};
const massTargets = [
  { route: routes.find((r) => r.t === '/api/orgs' && r.m === 'POST'), token: ownerA.token },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/members' && r.m === 'POST'), token: ownerA.token, body: () => ({ email: outsider.email, role: 'staff' }) },
  {
    route: routes.find((r) => r.t === '/api/orgs/{orgId}/members/{userId}'),
    path: `/api/orgs/${ids.orgA}/members/${ids.staffA}`,
    token: ownerA.token,
    body: () => ({ role: 'staff' }),
  },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/events' && r.m === 'POST'), token: ownerA.token },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}' && r.m === 'PATCH'), token: ownerA.token, body: () => ({ title: 'Unchanged title?' }) },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}/ticket-types'), token: ownerA.token },
  {
    route: routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}/ticket-types/{ttId}'),
    token: ownerA.token,
    body: () => ({ name: 'Renamed Admission' }),
    // price_cents is a field of this route, not an extra.
    allowed: ['price_cents'],
  },
  { route: orderCreate, token: buyer.token },
  { route: routes.find((r) => r.t === '/api/orders/{orderId}/pay'), token: buyer.token },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}/check-in'), token: ownerA.token },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/webhooks' && r.m === 'POST'), token: ownerA.token },
  { route: routes.find((r) => r.t === '/api/orgs/{orgId}/orders/{orderId}/refunds'), token: ownerA.token },
];
for (const target of massTargets) {
  const { route } = target;
  if (!(await isBuilt(route))) continue;
  const base = (target.body ?? route.body)();
  for (const [field, value] of Object.entries(EXTRAS)) {
    if (field in base || target.allowed?.includes(field)) continue;
    await check(
      'S3',
      `${route.m} ${route.t} with extra "${field}"`,
      route.m,
      target.path ?? route.p,
      requestOptions(route, target.token, { body: { ...base, [field]: value } }),
      400,
      { code: 'validation_error' },
    );
  }
}
if (await isBuilt(orderCreate)) {
  for (const field of ['price_cents', 'unit_price_cents', 'status']) {
    await check(
      'S3',
      `POST /api/events/{eventId}/orders with "${field}" inside an item`,
      'POST',
      orderCreate.p,
      requestOptions(orderCreate, buyer.token, { body: { items: [{ ticket_type_id: ids.ttA, quantity: 1, [field]: field === 'status' ? 'paid' : 0 }] } }),
      400,
      { code: 'validation_error' },
    );
  }
}
for (const [field, value] of Object.entries(EXTRAS)) {
  // A rejected registration must create no account: the address stays free.
  const email = `${uniq('extra')}@example.org`;
  await check(
    'S3',
    `POST /api/auth/register with extra "${field}"`,
    'POST',
    '/api/auth/register',
    { body: { email, password: 'correct-horse-battery', name: 'Owen Brennan', [field]: value } },
    400,
    { code: 'validation_error', mustNotChange: false },
  );
  const again = await api('POST', '/api/auth/register', { body: { email, password: 'correct-horse-battery', name: 'Owen Brennan' } });
  if (again.status === 201) pass('S3', `register with extra "${field}" created no account (the address was still free)`);
  else fail('S3', `register with extra "${field}" left the address taken: ${describe(again)}`);
}

// S4: malformed input on every JSON write.
const huge = 'x'.repeat(1_100_000);
const deep = `${'{"a":'.repeat(5000)}1${'}'.repeat(5000)}`;
const malformed = [
  ['broken JSON', { rawBody: '{"title": ', ct: 'application/json' }],
  ['a JSON array', { rawBody: '[]', ct: 'application/json' }],
  ['a JSON string', { rawBody: '"x"', ct: 'application/json' }],
  ['no Content-Type', { rawBody: '{}', ct: null }],
  ['text/plain', { rawBody: '{}', ct: 'text/plain' }],
  ['deep nesting', { rawBody: deep, ct: 'application/json' }],
  ['invalid UTF-8', { rawBody: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]), ct: 'application/json' }],
  ['a body over 1 MB', { rawBody: JSON.stringify({ title: huge }), ct: 'application/json', expect: 413 }],
];
const jsonWrites = routes.filter((r) => r.body);
for (const route of jsonWrites) {
  if (!(await isBuilt(route))) continue;
  // The rightful caller: nobody for public routes, the buyer for order routes, owner A otherwise.
  const token =
    route.role === 'public'
      ? undefined
      : route.role === 'buyer' || route.t.startsWith('/api/events/')
        ? buyer.token
        : ownerA.token;
  for (const [name, spec] of malformed) {
    const headers = spec.ct ? { 'content-type': spec.ct } : {};
    if (route.idem) headers['idempotency-key'] = uniq('matrix');
    await check('S4', `${route.m} ${route.t} with ${name}`, route.m, route.p, { token, rawBody: spec.rawBody, headers }, spec.expect ?? 400, {
      code: spec.expect === 413 ? 'payload_too_large' : 'validation_error',
      retryOnReset: spec.expect === 413,
    });
  }
  // Every field of the valid body replaced by a value of the wrong kind.
  const base = route.body();
  for (const field of Object.keys(base)) {
    for (const [kind, value] of [
      ['an object', { $ne: null }],
      ['a list', [1, 2]],
      ['null', null],
      ['a huge number', 1e308],
      ['a NUL byte', 'a\u0000b'],
      ['a lone surrogate', '\ud800'],
      ['SQL text', "' OR 1=1; DROP TABLE users; --"],
      ['a 300 KB string', 'y'.repeat(300_000)],
    ]) {
      if (field === 'card_number' && typeof value === 'string') continue;
      // Valid text (SQL characters) may be accepted; anything else is a 4xx. Never a 5xx.
      const body = { ...base, [field]: value };
      await check(
        'S4',
        `${route.m} ${route.t} with ${field} = ${kind}`,
        route.m,
        route.p,
        requestOptions(route, token, { body }),
        kind === 'SQL text' ? [200, 201, 400, 401, 404, 409] : [400, 404, 413],
        { mustNotChange: false },
      );
      baseline = await snapshot();
    }
  }
}
for (const [name, path] of [
  ['an id with SQL text', `/api/orgs/${encodeURIComponent("' OR '1'='1")}/events`],
  ['an id that is not a UUID', '/api/orgs/12345/events'],
  ['an upper-case UUID of a foreign org', `/api/orgs/${ids.orgA.toUpperCase()}/events`],
  ['a percent-encoded NUL', '/api/orgs/%00/events'],
]) {
  await check('S4', `GET ${name} as ownerB`, 'GET', path, { token: ownerB.token }, 404, { code: 'not_found' });
}
for (const [name, query] of [
  ['limit=0', 'limit=0'],
  ['limit=-1', 'limit=-1'],
  ['limit=abc', 'limit=abc'],
  ['limit=1.5', 'limit=1.5'],
  ['a forged cursor', 'cursor=eyJzZXEiOjB9'],
  ['two limits', 'limit=1&limit=2'],
]) {
  await check('S4', `GET /api/orgs/{A}/events?${name} as ownerA`, 'GET', `/api/orgs/${ids.orgA}/events?${query}`, { token: ownerA.token }, 400, {
    code: 'validation_error',
  });
}
{
  const attendees = routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}/attendees');
  if (await isBuilt(attendees)) {
    for (const [name, q, expect] of [
      ['q with LIKE wildcards', '%25_%25', 200],
      ['q with SQL text', encodeURIComponent("' OR 1=1 --"), 200],
      ['q of 5,000 characters', 'z'.repeat(5000), 400],
    ]) {
      await check('S4', `GET attendees?${name}`, 'GET', `${attendees.p}?q=${q}`, { token: ownerA.token }, expect);
    }
    const wild = await api('GET', `${attendees.p}?q=${encodeURIComponent('%')}`, { token: ownerA.token });
    if (wild.status === 200 && wild.body.items.length === 0) pass('S4', 'GET attendees?q=% matches no name literally containing %');
    else fail('S4', `GET attendees?q=%: ${describe(wild)}, ${wild.body?.items?.length} items (a wildcard match leaks the list)`);
  }
}

// S2: refunds that name the other tenant's ticket, from each side.
const refundRoute = routes.find((r) => r.t === '/api/orgs/{orgId}/orders/{orderId}/refunds');
if ((await isBuilt(refundRoute)) && B.paidOrder && B.ticket && A.ticket) {
  await check(
    'S2',
    "POST /api/orgs/{B}/orders/{paidB}/refunds as ownerB naming A's ticket",
    'POST',
    `/api/orgs/${ids.orgB}/orders/${B.paidOrder.id}/refunds`,
    { token: ownerB.token, headers: { 'idempotency-key': uniq('matrix') }, body: { ticket_ids: [ids.ticketA] } },
    400,
    { code: 'validation_error' },
  );
  await check(
    'S2',
    "POST /api/orgs/{A}/orders/{paidB}/refunds as ownerA (B's order through A's org)",
    'POST',
    `/api/orgs/${ids.orgA}/orders/${B.paidOrder.id}/refunds`,
    { token: ownerA.token, headers: { 'idempotency-key': uniq('matrix') }, body: { ticket_ids: [B.ticket.id] } },
    404,
    { code: 'not_found' },
  );
}

// S2: cancelling A's event changes A only. Last, because it voids A's tickets.
const cancelRoute = routes.find((r) => r.t === '/api/orgs/{orgId}/events/{eventId}/cancel');
if (await isBuilt(cancelRoute)) {
  const before = JSON.parse(baseline);
  const res = await api('POST', cancelRoute.p, { token: ownerA.token });
  const after = JSON.parse(await snapshot());
  const changedOutsideA = [];
  for (const who of ['B', 'outsider']) {
    for (const path of Object.keys(before[who])) if (before[who][path] !== after[who][path]) changedOutsideA.push(`${who} ${path}`);
  }
  if (res.status === 200 && changedOutsideA.length === 0) pass('S2', "POST cancel of A's event as ownerA -> 200; nothing of B or the outsider changed");
  else fail('S2', `cancel of A's event: ${describe(res)}; changed outside A: ${changedOutsideA.join(', ') || 'none'}`);
  const buyerTickets = await api('GET', '/api/me/tickets?limit=100', { token: buyer.token });
  const bTickets = (buyerTickets.body?.items ?? []).filter((t) => t.event_id === ids.eventB);
  const aLive = (buyerTickets.body?.items ?? []).filter((t) => t.event_id === ids.eventA && t.status !== 'void');
  if (bTickets.length > 0 && bTickets.every((t) => t.status === 'valid') && aLive.length === 0) {
    pass('S2', `after the cancel, A's tickets are void and B's ${bTickets.length} tickets are still valid`);
  } else {
    fail('S2', `after the cancel: ${aLive.length} of A's tickets not void; B's tickets ${bTickets.map((t) => t.status).join(',')}`);
  }
  const bLedger = await api('GET', `/api/orgs/${ids.orgB}/ledger`, { token: ownerB.token });
  if (bLedger.status === 200 && bLedger.body.summary.refunded_cents === 0) pass('S2', "B's ledger shows no refund after A's cancel");
  else fail('S2', `B's ledger after A's cancel: ${describe(bLedger)} ${JSON.stringify(bLedger.body?.summary)}`);
  baseline = JSON.stringify(after);
}

// Addendum A (teams): the team tree, run on its own fixture. Skipped, and
// said so, while the team routes are not built. TEAMS=0 leaves it out.
if (process.env.TEAMS !== '0') {
  const { runTeamMatrix } = await import('./team-matrix.mjs');
  await runTeamMatrix({
    pass,
    fail,
    skip: (id, text) => {
      results.skip += 1;
      line('SKIP', id, text);
    },
  });
}

console.log(
  `\n${results.pass} passed, ${results.fail} failed, ${results.skip} routes skipped (not built) on ${BASE_URL}`,
);
if (failures.length > 0) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  ${f}`);
}
process.exit(results.fail > 0 ? 1 : 0);
