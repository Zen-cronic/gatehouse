// Creates two tenants that are peers, plus the extra callers the security
// checks need, and writes their tokens to security/.tokens/ (git-ignored).
//
//   node security/setup-tenants.mjs            # BASE_URL defaults to http://localhost:8187
//
// Tenant A and tenant B each own one org with a published event, a draft
// event, ticket types, a pending order and a paid order bought by a buyer
// who is not a member. Tenant A also has a staff member. An outsider belongs
// to no org. Node 24, no dependencies.
//
// Files written:
//   security/.tokens/auth.json     Web Fuzzing Commons auth file for Schemathesis (tenantA, tenantB)
//   security/.tokens/tenants.json  ids and tokens of every fixture, for the other scripts

import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8187').replace(/\/$/, '');
const TOKEN_DIR = join(dirname(fileURLToPath(import.meta.url)), '.tokens');

/** One HTTP call. Returns { status, headers, body, text }; body is parsed JSON or null. */
export async function api(method, path, { token, body, headers = {}, form, rawBody, base = BASE_URL } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    h['content-type'] ??= 'application/json';
  }
  const res = await fetch(`${base}${path}`, { method, headers: h, body: payload });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}

export function uniq(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
}

/** Wall-clock time `days` from now, as YYYY-MM-DDTHH:mm. */
export function localTime(days, hour) {
  const d = new Date(Date.now() + days * 86_400_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(hour)}:00`;
}

function expect(step, res, status) {
  if (res.status !== status) {
    throw new Error(`setup step "${step}" expected ${status}, got ${res.status} ${res.body?.error?.code ?? ''}`);
  }
  return res.body;
}

async function registerUser(name) {
  const email = `${uniq(name.split(' ')[0].toLowerCase())}@example.org`;
  const password = `pw-${randomBytes(12).toString('hex')}`;
  const body = expect('register', await api('POST', '/api/auth/register', { body: { email, password, name } }), 201);
  return { id: body.user.id, email, name, token: body.token };
}

async function buildTenant(label, owner, buyer, orgName) {
  const org = expect(
    `${label}: create org`,
    await api('POST', '/api/orgs', { token: owner.token, body: { name: orgName, slug: uniq(label.toLowerCase()) } }),
    201,
  ).org;
  const eventBody = (title) => ({
    title,
    description: 'Seated show, doors open an hour before.',
    timezone: 'America/Toronto',
    starts_at_local: localTime(30, 19),
    ends_at_local: localTime(30, 22),
  });
  const event = expect(
    `${label}: create event`,
    await api('POST', `/api/orgs/${org.id}/events`, { token: owner.token, body: eventBody(`${orgName} Winter Concert`) }),
    201,
  ).event;
  const ticketType = expect(
    `${label}: create ticket type`,
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'General Admission', price_cents: 2500, quantity: 50 },
    }),
    201,
  ).ticket_type;
  expect(
    `${label}: publish`,
    await api('POST', `/api/orgs/${org.id}/events/${event.id}/publish`, { token: owner.token }),
    200,
  );
  const draft = expect(
    `${label}: create draft event`,
    await api('POST', `/api/orgs/${org.id}/events`, { token: owner.token, body: eventBody(`${orgName} Spring Preview`) }),
    201,
  ).event;
  const draftTicketType = expect(
    `${label}: create draft ticket type`,
    await api('POST', `/api/orgs/${org.id}/events/${draft.id}/ticket-types`, {
      token: owner.token,
      body: { name: 'Early Bird', price_cents: 1500, quantity: 20 },
    }),
    201,
  ).ticket_type;

  // Orders need the orders module. Without it the tenant has no orders.
  let pendingOrder = null;
  let paidOrder = null;
  let ticket = null;
  const order = (key) =>
    api('POST', `/api/events/${event.id}/orders`, {
      token: buyer.token,
      headers: { 'idempotency-key': key },
      body: { items: [{ ticket_type_id: ticketType.id, quantity: 2 }] },
    });
  const first = await order(uniq('setup'));
  if (first.status === 201) {
    pendingOrder = first.body.order;
    const second = expect(`${label}: second order`, await order(uniq('setup')), 201);
    const paid = expect(
      `${label}: pay`,
      await api('POST', `/api/orders/${second.order.id}/pay`, {
        token: buyer.token,
        body: { card_number: '4242424242424242' },
      }),
      200,
    );
    paidOrder = paid.order;
    ticket = paid.tickets[0] ?? null;
  } else if (first.status !== 404) {
    expect(`${label}: first order`, first, 201);
  }
  return { label, org, event, ticketType, draft, draftTicketType, pendingOrder, paidOrder, ticket };
}

/**
 * Creates every fixture. Returns
 * { base, users: {ownerA, staffA, ownerB, buyer, outsider, loggedOut}, A, B }.
 */
export async function setupTenants() {
  const health = await api('GET', '/api/health');
  if (health.status !== 200) throw new Error(`${BASE_URL} is not healthy (${health.status})`);

  const ownerA = await registerUser('Amara Okafor');
  const staffA = await registerUser('Tobias Lindqvist');
  const ownerB = await registerUser('Priya Raman');
  const buyer = await registerUser('Mateo Castellano');
  const outsider = await registerUser('Ingrid Halvorsen');
  const loggedOut = await registerUser('Kwame Mensah');
  expect('logout', await api('POST', '/api/auth/logout', { token: loggedOut.token }), 204);

  const A = await buildTenant('tenantA', ownerA, buyer, 'Harbourline Concerts');
  const B = await buildTenant('tenantB', ownerB, buyer, 'Northgate Theatre');
  expect(
    'add staff to A',
    await api('POST', `/api/orgs/${A.org.id}/members`, { token: ownerA.token, body: { email: staffA.email, role: 'staff' } }),
    201,
  );
  return { base: BASE_URL, users: { ownerA, staffA, ownerB, buyer, outsider, loggedOut }, A, B };
}

/**
 * Users of different teams in tenant A, for Schemathesis peers (Addendum A).
 * Two roots, Alpha and Beta, each with an event; teamLead leads Alpha,
 * teamMember is a member of Beta. Returns null while the team routes are not
 * built.
 */
export async function setupTeamPeers(fixtures) {
  const { ownerA } = fixtures.users;
  const orgId = fixtures.A.org.id;
  const probe = await api('GET', `/api/orgs/${orgId}/teams`, { token: ownerA.token });
  if (probe.status === 404) return null;
  const team = async (name) =>
    expect(`team ${name}`, await api('POST', `/api/orgs/${orgId}/teams`, { token: ownerA.token, body: { name } }), 201).team;
  const alpha = await team('Alpha');
  const beta = await team('Beta');
  const peers = {};
  for (const [key, name, teamRow, role] of [
    ['teamLead', 'Noor Haddad', alpha, 'lead'],
    ['teamMember', 'Elio Moretti', beta, 'member'],
  ]) {
    const user = await registerUser(name);
    expect(`${key} in org`, await api('POST', `/api/orgs/${orgId}/members`, { token: ownerA.token, body: { email: user.email, role: 'staff' } }), 201);
    expect(`${key} in team`, await api('POST', `/api/orgs/${orgId}/teams/${teamRow.id}/members`, { token: ownerA.token, body: { user_id: user.id, role } }), 201);
    peers[key] = user;
  }
  for (const teamRow of [alpha, beta]) {
    expect(`event in ${teamRow.name}`, await api('POST', `/api/orgs/${orgId}/events`, {
      token: ownerA.token,
      body: { title: `${teamRow.name} matinee`, timezone: 'America/Toronto', starts_at_local: localTime(30, 14), ends_at_local: localTime(30, 16), team_id: teamRow.id },
    }), 201);
  }
  return { alpha, beta, users: peers };
}

async function main() {
  const fixtures = await setupTenants();
  fixtures.teams = await setupTeamPeers(fixtures);
  await mkdir(TOKEN_DIR, { recursive: true, mode: 0o700 });
  const wfc = {
    auth: [
      { name: 'tenantA', fixedHeaders: [{ name: 'Authorization', value: `Bearer ${fixtures.users.ownerA.token}` }] },
      { name: 'tenantB', fixedHeaders: [{ name: 'Authorization', value: `Bearer ${fixtures.users.ownerB.token}` }] },
    ],
  };
  if (fixtures.teams) {
    for (const [name, user] of Object.entries(fixtures.teams.users)) {
      wfc.auth.push({ name, fixedHeaders: [{ name: 'Authorization', value: `Bearer ${user.token}` }] });
    }
  }
  await writeFile(join(TOKEN_DIR, 'auth.json'), `${JSON.stringify(wfc, null, 2)}\n`, { mode: 0o600 });
  await writeFile(join(TOKEN_DIR, 'tenants.json'), `${JSON.stringify(fixtures, null, 2)}\n`, { mode: 0o600 });
  console.log(`tenants ready on ${fixtures.base}`);
  for (const t of [fixtures.A, fixtures.B]) {
    console.log(
      `${t.label}: org ${t.org.id}, event ${t.event.id}, draft ${t.draft.id}, ` +
        `orders ${t.pendingOrder ? 'yes' : 'none (orders module not built)'}`,
    );
  }
  console.log(fixtures.teams ? 'team peers ready: teamLead (lead of Alpha), teamMember (member of Beta)' : 'team routes not built: no team peers');
  console.log('tokens written to security/.tokens/ (git-ignored)');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
