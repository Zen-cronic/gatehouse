// S9 and S10 of docs/TEST-PLAN.md: secrets in logs, responses and the
// database, and webhook confidentiality.
//
//   S9   plant marker values as passwords, tokens, card numbers, webhook
//        secrets and ticket codes; then search the API's logs, every response
//        this script received and the database's text columns.
//        Pass: no marker in any log; none in a response other than the one
//        that issues it (ticket codes: only to the buyer, the holder and the
//        org's members, D30); no card number stored.
//   S10  the webhook secret is shown once; payloads carry no ticket code; an
//        org receives only its own events (and every signature verifies).
//
// The stack must run with WEBHOOK_ALLOWED_HOSTS=host.docker.internal, so the
// API can deliver to the receiver this script starts on the host. Run:
//
//   node security/s9-s10-secrets.mjs     # BASE_URL defaults to http://localhost:8187
//
// COMPOSE_PROJECT (default gatehouse-security) names the containers whose
// logs and database are searched. Node 24, no dependencies.

import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { api as rawApi, setupTenants, uniq } from './setup-tenants.mjs';

const PROJECT = process.env.COMPOSE_PROJECT ?? 'gatehouse-security';
const RECEIVER_HOST = process.env.WEBHOOK_TEST_HOST ?? 'host.docker.internal';
let passed = 0;
let failed = 0;
const pass = (id, text) => {
  passed += 1;
  console.log(`PASS ${id} ${text}`);
};
const fail = (id, text) => {
  failed += 1;
  console.log(`FAIL ${id} ${text}`);
};

// Every response this script receives, with whether ticket codes may appear in it.
const seen = [];
async function api(label, method, path, opts = {}, { issues = [], codesAllowed = false } = {}) {
  const res = await rawApi(method, path, opts);
  seen.push({ label: `${method} ${label}`, text: res.text, issues, codesAllowed });
  return res;
}

// The receiver: records every delivery with its raw body.
const deliveries = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    deliveries.push({ path: req.url, headers: req.headers, raw: Buffer.concat(chunks).toString('utf8') });
    res.writeHead(204).end();
  });
});
await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
const port = server.address().port;

const F = await setupTenants();
const { ownerA, ownerB, staffA, buyer } = F.users;
const { A, B } = F;

// Markers.
const goodPassword = `Marker-PW-${randomBytes(8).toString('hex')}`;
const badPassword = `Marker-BAD-${randomBytes(8).toString('hex')}`;
const markerEmail = `${uniq('marker')}@example.org`;
const reg = await api('register', 'POST', '/api/auth/register', { body: { email: markerEmail, password: goodPassword, name: 'Farouk Brennan' } });
const markerToken = reg.body.token;
seen[seen.length - 1].issues.push(markerToken);
const login = await api('login', 'POST', '/api/auth/login', { body: { email: markerEmail, password: goodPassword } });
seen[seen.length - 1].issues.push(login.body.token);
await api('login (wrong password)', 'POST', '/api/auth/login', { body: { email: markerEmail, password: badPassword } });
const tokens = [markerToken, login.body.token, ...Object.values(F.users).map((u) => u.token)];

// Webhooks for both orgs, subscribed to everything.
const ALL = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'];
const hooks = {};
for (const [name, t, owner] of [['A', A, ownerA], ['B', B, ownerB]]) {
  const res = await api(`webhooks ${name}`, 'POST', `/api/orgs/${t.org.id}/webhooks`, {
    token: owner.token,
    body: { url: `http://${RECEIVER_HOST}:${port}/${name}`, events: ALL },
  });
  if (res.status !== 201) {
    console.error(`webhook registration failed (${res.status} ${res.body?.error?.code ?? ''}); is WEBHOOK_ALLOWED_HOSTS=${RECEIVER_HOST} set?`);
    process.exit(2);
  }
  seen[seen.length - 1].issues.push(res.body.secret);
  hooks[name] = { id: res.body.webhook.id, secret: res.body.secret, org: t };
}

// Events in both orgs: payments, a declined and an invalid card, check-ins,
// a refund (A) and a cancellation (A's draft).
const cards = { approved: '4242424242424242', declined: '4000000000000002', invalid: '5555444433331111' };
const codes = new Set([A.ticket.code, B.ticket.code]);
async function buyAndPay(t) {
  const order = await api('order', 'POST', `/api/events/${t.event.id}/orders`, {
    token: buyer.token,
    headers: { 'idempotency-key': uniq('s9') },
    body: { items: [{ ticket_type_id: t.ticketType.id, quantity: 2 }] },
  });
  await api('pay (declined)', 'POST', `/api/orders/${order.body.order.id}/pay`, { token: buyer.token, body: { card_number: cards.declined } });
  await api('pay (invalid)', 'POST', `/api/orders/${order.body.order.id}/pay`, { token: buyer.token, body: { card_number: cards.invalid } });
  const paid = await api('pay', 'POST', `/api/orders/${order.body.order.id}/pay`, { token: buyer.token, body: { card_number: cards.approved } }, { codesAllowed: true });
  for (const ticket of paid.body.tickets) codes.add(ticket.code);
  return paid.body;
}
const paidA = await buyAndPay(A);
const paidB = await buyAndPay(B);
await api('check-in A', 'POST', `/api/orgs/${A.org.id}/events/${A.event.id}/check-in`, { token: staffA.token, body: { code: paidA.tickets[0].code } }, { codesAllowed: true });
await api('check-in B', 'POST', `/api/orgs/${B.org.id}/events/${B.event.id}/check-in`, { token: ownerB.token, body: { code: paidB.tickets[0].code } }, { codesAllowed: true });
await api('refund A', 'POST', `/api/orgs/${A.org.id}/orders/${paidA.order.id}/refunds`, {
  token: ownerA.token,
  headers: { 'idempotency-key': uniq('s9') },
  body: { ticket_ids: [paidA.tickets[1].id] },
});
await api('cancel A draft', 'POST', `/api/orgs/${A.org.id}/events/${A.draft.id}/cancel`, { token: ownerA.token });

// Reads that a caller may make, with and without the right to see codes.
await api('order as buyer', 'GET', `/api/orders/${paidA.order.id}`, { token: buyer.token }, { codesAllowed: true });
await api('order as staff', 'GET', `/api/orders/${paidA.order.id}`, { token: staffA.token }, { codesAllowed: true });
await api('me/tickets', 'GET', '/api/me/tickets?limit=100', { token: buyer.token }, { codesAllowed: true });
await api('attendees', 'GET', `/api/orgs/${A.org.id}/events/${A.event.id}/attendees`, { token: ownerA.token }, { codesAllowed: true });
await api('attendees.csv', 'GET', `/api/orgs/${A.org.id}/events/${A.event.id}/attendees.csv`, { token: ownerA.token });
await api('webhooks list', 'GET', `/api/orgs/${A.org.id}/webhooks`, { token: ownerA.token });
await api('order as ownerB', 'GET', `/api/orders/${paidA.order.id}`, { token: ownerB.token });
await api('orders of org B', 'GET', `/api/orgs/${B.org.id}/orders?limit=100`, { token: ownerB.token });
await api('public event', 'GET', `/api/events/${A.event.id}`, {});
await api('public list', 'GET', '/api/events?limit=100', {});
await api('ledger', 'GET', `/api/orgs/${A.org.id}/ledger`, { token: ownerA.token });
await api('me', 'GET', '/api/me', { token: markerToken });

// Wait for the deliveries: A has 2 payments... at least order.paid, ticket.checked_in,
// order.refunded and event.cancelled for A; order.paid and ticket.checked_in for B.
const wanted = { A: ['order.paid', 'ticket.checked_in', 'order.refunded', 'event.cancelled'], B: ['order.paid', 'ticket.checked_in'] };
const typesAt = (name) => deliveries.filter((d) => d.path === `/${name}`).map((d) => JSON.parse(d.raw).type);
const deadline = Date.now() + 30_000;
while (Date.now() < deadline && !Object.entries(wanted).every(([n, types]) => types.every((t) => typesAt(n).includes(t)))) {
  await new Promise((r) => setTimeout(r, 250));
}
for (const name of ['A', 'B']) {
  await api('deliveries', 'GET', `/api/orgs/${hooks[name].org.org.id}/webhooks/${hooks[name].id}/deliveries`, {
    token: name === 'A' ? ownerA.token : ownerB.token,
  });
}
server.close();

// S10: deliveries.
for (const [name, types] of Object.entries(wanted)) {
  const got = typesAt(name);
  const missing = types.filter((t) => !got.includes(t));
  if (missing.length === 0) pass('S10', `org ${name} received ${got.length} deliveries (${[...new Set(got)].join(', ')})`);
  else fail('S10', `org ${name} is missing deliveries of ${missing.join(', ')} (got ${got.join(', ') || 'none'})`);
}
const eventsOf = { A: new Set([A.event.id, A.draft.id]), B: new Set([B.event.id, B.draft.id]) };
const orgOf = { A: A.org.id, B: B.org.id };
for (const d of deliveries) {
  const name = d.path.slice(1);
  const payload = JSON.parse(d.raw);
  const data = payload.data ?? {};
  const eventId = data.order?.event_id ?? data.ticket?.event_id ?? data.event?.id;
  const own = eventsOf[name]?.has(eventId) && (!data.event || data.event.org_id === orgOf[name]);
  if (own) pass('S10', `delivery ${payload.type} to org ${name} is about org ${name}'s own event`);
  else fail('S10', `delivery ${payload.type} to org ${name} is about event ${eventId}, not one of org ${name}'s`);
  const leaked = [...codes].filter((c) => d.raw.includes(c));
  if (!/"code"\s*:/.test(d.raw) && leaked.length === 0) pass('S10', `delivery ${payload.type} to org ${name} carries no ticket code`);
  else fail('S10', `delivery ${payload.type} to org ${name} carries a ticket code`);
  const ts = d.headers['x-gatehouse-timestamp'];
  const expected = `sha256=${createHmac('sha256', hooks[name].secret).update(`${ts}.${d.raw}`).digest('hex')}`;
  if (d.headers['x-gatehouse-signature'] === expected) pass('S10', `delivery ${payload.type} to org ${name}: signature verifies with org ${name}'s secret`);
  else fail('S10', `delivery ${payload.type} to org ${name}: signature does not verify`);
}
for (const name of ['A', 'B']) {
  const holders = seen.filter((s) => s.text.includes(hooks[name].secret)).map((s) => s.label);
  if (holders.length === 1 && holders[0] === `POST webhooks ${name}`) pass('S10', `org ${name}'s webhook secret appears only in its create response`);
  else fail('S10', `org ${name}'s webhook secret appears in: ${holders.join(', ')}`);
}

// S9: responses.
const markers = [
  ['password', goodPassword],
  ['wrong password', badPassword],
  ['approved card number', cards.approved],
  ['declined card number', cards.declined],
  ['invalid card number', cards.invalid],
  ...tokens.map((t, i) => [`token ${i + 1}`, t]),
  ['webhook secret A', hooks.A.secret],
  ['webhook secret B', hooks.B.secret],
];
for (const [kind, value] of markers) {
  const where = seen.filter((s) => s.text.includes(value) && !s.issues.includes(value)).map((s) => s.label);
  if (where.length === 0) pass('S9', `${kind}: in no response but the one that issues it`);
  else fail('S9', `${kind} appears in: ${where.join(', ')}`);
}
const codeLeaks = seen.filter((s) => !s.codesAllowed && [...codes].some((c) => s.text.includes(c))).map((s) => s.label);
if (codeLeaks.length === 0) pass('S9', `ticket codes (${codes.size}): only in responses to the buyer, the holder and the org's members`);
else fail('S9', `ticket codes appear in: ${codeLeaks.join(', ')}`);

// S9: logs of every container of the stack.
const logs = ['api', 'db', 'migrate'].map((svc) => {
  try {
    return execFileSync('docker', ['logs', `${PROJECT}-${svc}-1`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
  } catch (err) {
    return `${err.stdout ?? ''}${err.stderr ?? ''}`;
  }
});
const logText = logs.join('\n');
for (const [kind, value] of [...markers, ...[...codes].map((c, i) => [`ticket code ${i + 1}`, c])]) {
  if (logText.includes(value)) fail('S9', `${kind} is in the container logs`);
  else pass('S9', `${kind}: not in the api, db or migrate logs`);
}

// S9: the database's text, dumped as the owner inside the db container.
const dump = execFileSync('docker', ['exec', `${PROJECT}-db-1`, 'pg_dump', '-U', 'gatehouse', '-d', 'gatehouse', '--data-only'], {
  encoding: 'utf8',
  maxBuffer: 1 << 30,
});
for (const [kind, value] of markers) {
  if (dump.includes(value)) fail('S9', `${kind} is stored in the database in clear text`);
  else pass('S9', `${kind}: not stored in the database`);
}
const cardLike = dump.match(/\b(?:4242424242424242|4000000000000002|5555444433331111)\b/g) ?? [];
if (cardLike.length === 0) pass('S9', 'no full card number is stored anywhere in the database');
else fail('S9', `${cardLike.length} full card numbers stored in the database`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
