// S12 of docs/TEST-PLAN.md: the cost of bad input.
//
//   Every validator and parser given a 1 MB worst-case string.
//   Pass: each answers in under 100 ms.
//
// Each case is sent 3 times; the median wall time measured by this client
// (upload over loopback included) is compared with the limit.
//
//   node security/s12-bad-input-cost.mjs     # BASE_URL defaults to http://localhost:8187
//
// Node 24, no dependencies.

import { randomUUID } from 'node:crypto';
import { api, setupTenants, uniq } from './setup-tenants.mjs';

const LIMIT_MS = 100;
const MB = 1_048_576;
let passed = 0;
let failed = 0;

const F = await setupTenants();
const { ownerA, staffA, buyer } = F.users;
const { A } = F;
const ev = `/api/orgs/${A.org.id}/events/${A.event.id}`;

// Strings of about 1 MB that are hard for the usual checks.
const fill = (unit, bytes = MB - 256) => unit.repeat(Math.floor(bytes / unit.length));
const worst = {
  ascii: fill('a'),
  // The email pattern: many characters, many dots, no "@" at the end.
  emailish: `${fill('a.')}@`,
  emailDots: `a@${fill('b.')}`,
  // Four-byte characters: the code point count and isWellFormed pass over every unit.
  astral: fill('\u{1F600}', MB / 2 - 64),
  // A lone surrogate at the very end.
  loneSurrogate: `${fill('a', MB - 128)}\ud800`,
  timestamp: `2027-01-01T00:00${fill('0')}`,
  url: `http://${fill('a.')}example.org/`,
};

async function timed(label, fn) {
  const times = [];
  let last;
  for (let i = 0; i < 3; i += 1) {
    // A body over the limit is answered with 413 before it is read; the
    // client can then see the socket close mid-upload. Retry that case.
    let t0;
    for (let attempt = 0; ; attempt += 1) {
      t0 = process.hrtime.bigint();
      try {
        last = await fn();
        break;
      } catch (err) {
        if (attempt >= 2 || err?.cause?.code !== 'UND_ERR_SOCKET') throw err;
      }
    }
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  const median = times[1];
  const ok = median < LIMIT_MS && last.status < 500;
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} S12 ${label}: ${last.status}${last.body?.error?.code ? ` ${last.body.error.code}` : ''}, median ${median.toFixed(1)} ms`);
}

// JSON bodies: each string field of each validator, with each worst string.
const jsonCases = [
  ['register email', 'POST', '/api/auth/register', null, (s) => ({ email: s, password: 'lantern-harbour-1957', name: 'Ana' })],
  ['register password', 'POST', '/api/auth/register', null, (s) => ({ email: `${uniq('s12')}@example.org`, password: s, name: 'Ana' })],
  ['register name', 'POST', '/api/auth/register', null, (s) => ({ email: `${uniq('s12')}@example.org`, password: 'lantern-harbour-1957', name: s })],
  ['login email', 'POST', '/api/auth/login', null, (s) => ({ email: s, password: 'x' })],
  ['login password', 'POST', '/api/auth/login', null, (s) => ({ email: `${uniq('s12')}@example.org`, password: s })],
  ['org name', 'POST', '/api/orgs', ownerA, (s) => ({ name: s, slug: uniq('s') })],
  ['org slug', 'POST', '/api/orgs', ownerA, (s) => ({ name: 'Org', slug: s })],
  ['member email', 'POST', `/api/orgs/${A.org.id}/members`, ownerA, (s) => ({ email: s, role: 'staff' })],
  ['event title', 'POST', `/api/orgs/${A.org.id}/events`, ownerA, (s) => ({ title: s, timezone: 'America/Toronto', starts_at_local: '2027-03-01T19:00', ends_at_local: '2027-03-01T22:00' })],
  ['event timezone', 'POST', `/api/orgs/${A.org.id}/events`, ownerA, (s) => ({ title: 'T', timezone: s, starts_at_local: '2027-03-01T19:00', ends_at_local: '2027-03-01T22:00' })],
  ['event starts_at_local', 'POST', `/api/orgs/${A.org.id}/events`, ownerA, (s) => ({ title: 'T', timezone: 'America/Toronto', starts_at_local: s, ends_at_local: '2027-03-01T22:00' })],
  ['event description (PATCH)', 'PATCH', ev, ownerA, (s) => ({ description: s })],
  ['ticket type name', 'POST', `${ev}/ticket-types`, ownerA, (s) => ({ name: s, price_cents: 100, quantity: 1 })],
  ['ticket type sales_start', 'POST', `${ev}/ticket-types`, ownerA, (s) => ({ name: 'N', price_cents: 100, quantity: 1, sales_start: s })],
  ['order ticket_type_id', 'POST', `/api/events/${A.event.id}/orders`, buyer, (s) => ({ items: [{ ticket_type_id: s, quantity: 1 }] }), true],
  ['pay card_number', 'POST', `/api/orders/${A.pendingOrder.id}/pay`, buyer, (s) => ({ card_number: s })],
  ['check-in code', 'POST', `${ev}/check-in`, staffA, (s) => ({ code: s })],
  ['webhook url', 'POST', `/api/orgs/${A.org.id}/webhooks`, ownerA, (s) => ({ url: s, events: ['order.paid'] })],
  ['refund ticket_ids item', 'POST', `/api/orgs/${A.org.id}/orders/${A.paidOrder.id}/refunds`, ownerA, (s) => ({ ticket_ids: [s] }), true],
];
for (const [label, method, path, user, body, idem] of jsonCases) {
  for (const [kind, s] of Object.entries(worst)) {
    if (kind === 'url' && label !== 'webhook url') continue;
    await timed(`${label} <- ${kind}`, () =>
      api(method, path, { token: user?.token, body: body(s), headers: idem ? { 'idempotency-key': uniq('s12') } : {} }),
    );
  }
}

// Arrays as large as a 1 MB body allows.
const ids = Array.from({ length: 25_000 }, () => randomUUID());
await timed('refund ticket_ids: 25,000 unknown ids', () =>
  api('POST', `/api/orgs/${A.org.id}/orders/${A.paidOrder.id}/refunds`, { token: ownerA.token, headers: { 'idempotency-key': uniq('s12') }, body: { ticket_ids: ids } }),
);
await timed('refund ticket_ids: 25,000 copies of one id', () =>
  api('POST', `/api/orgs/${A.org.id}/orders/${A.paidOrder.id}/refunds`, { token: ownerA.token, headers: { 'idempotency-key': uniq('s12') }, body: { ticket_ids: Array(25_000).fill(ids[0]) } }),
);
await timed('order items: 20,000 lines', () =>
  api('POST', `/api/events/${A.event.id}/orders`, { token: buyer.token, headers: { 'idempotency-key': uniq('s12') }, body: { items: Array.from({ length: 20_000 }, () => ({ ticket_type_id: A.ticketType.id, quantity: 1 })) } }),
);
await timed('webhook events: 100,000 entries', () =>
  api('POST', `/api/orgs/${A.org.id}/webhooks`, { token: ownerA.token, body: { url: 'http://host.docker.internal/x', events: Array(100_000).fill('order.paid') } }),
);

// The JSON parser itself.
await timed('JSON: 1 MB of nested arrays', () => api('POST', '/api/orgs', { token: ownerA.token, rawBody: fill('['), headers: { 'content-type': 'application/json' } }));
await timed('JSON: 1 MB of nested objects', () => api('POST', '/api/orgs', { token: ownerA.token, rawBody: fill('{"a":'), headers: { 'content-type': 'application/json' } }));
await timed('JSON: 1 MB of backslash escapes', () => api('POST', '/api/orgs', { token: ownerA.token, rawBody: `{"name":"${fill('\\u0041')}","slug":"x"}`, headers: { 'content-type': 'application/json' } }));
await timed('JSON: 50,000 keys', () => api('POST', '/api/orgs', { token: ownerA.token, rawBody: JSON.stringify(Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, 1]))), headers: { 'content-type': 'application/json' } }));
await timed('JSON: one key repeated 60,000 times', () => api('POST', '/api/orgs', { token: ownerA.token, rawBody: `{${Array(60_000).fill('"name":"x"').join(',')}}`, headers: { 'content-type': 'application/json' } }));

// Query strings and headers: the server's own limits answer first.
const q = encodeURIComponent(fill('%_', 60_000));
await timed('attendees q of 60 KB of LIKE wildcards', () => api('GET', `${ev}/attendees?q=${q}`, { token: ownerA.token }));
await timed('cursor of 60 KB', () => api('GET', `/api/orgs/${A.org.id}/events?cursor=${fill('A', 60_000)}`, { token: ownerA.token }));
await timed('Authorization header of 60 KB', () => api('GET', '/api/me', { headers: { authorization: `Bearer ${fill('A', 60_000)}` } }));
await timed('Idempotency-Key of 60 KB', () => api('POST', `/api/events/${A.event.id}/orders`, { token: buyer.token, headers: { 'idempotency-key': fill('k', 60_000) }, body: { items: [{ ticket_type_id: A.ticketType.id, quantity: 1 }] } }));
await timed('path id of 60 KB', () => api('GET', `/api/events/${fill('a', 60_000)}`, {}));

// The CSV and multipart parsers.
const csvForm = (text) => {
  const f = new FormData();
  f.append('file', new Blob([text], { type: 'text/csv' }), 'a.csv');
  return f;
};
const header = 'email,name,ticket_type\n';
for (const [label, text] of [
  ['one quoted cell of 1 MB', `${header}"${fill('a', MB - 40)}`],
  ['1 MB of doubled quotes', `${header}"${fill('""', MB - 40)}"`],
  ['1 MB of commas', `${header}${fill(',', MB - 40)}`],
  ['1 MB of new lines', `${header}${fill('\n', MB - 40)}`],
  ['1 MB of CR', `${header}${fill('\r', MB - 40)}`],
  ['1,000 rows of 1 KB names', `${header}${Array.from({ length: 1000 }, (_, i) => `r${i}@example.org,${'n'.repeat(1000)},General`).join('\n')}`],
]) {
  await timed(`CSV import: ${label}`, () => api('POST', `${ev}/attendees/import`, { token: ownerA.token, form: csvForm(text) }));
}
const boundary = 'b';
await timed('multipart: 1 MB of boundary lines', () =>
  api('PUT', `${ev}/cover`, { token: ownerA.token, rawBody: fill(`--${boundary}\r\n`), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }),
);
await timed('multipart: 5,000 header lines in one part', () =>
  api('PUT', `${ev}/cover`, {
    token: ownerA.token,
    rawBody: `--${boundary}\r\n${'X-A: b\r\n'.repeat(5000)}Content-Disposition: form-data; name="file"; filename="a.png"\r\n\r\nabc\r\n--${boundary}--\r\n`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }),
);
await timed('multipart: 1 MB file name', () =>
  api('PUT', `${ev}/cover`, {
    token: ownerA.token,
    rawBody: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fill('a', 900_000)}"\r\n\r\nabc\r\n--${boundary}--\r\n`,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }),
);

console.log(`\n${passed} passed, ${failed} failed (limit ${LIMIT_MS} ms, median of 3)`);
process.exit(failed > 0 ? 1 : 0);
