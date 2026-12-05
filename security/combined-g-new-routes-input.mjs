// Combined check (g): the base rules on the routes and fields Addendum B
// added. Each is called with no token and a malformed token (401), then
// with malformed JSON, a body of the wrong kind, an unknown field, wrong
// types, very long strings, deep nesting, NUL bytes, invalid UTF-8, a 1 MiB
// string and a 3 MiB body, and bad list parameters. Pass: a 4xx with the
// standard error body every time, never a 5xx, never a stack trace or SQL.
// "The app must survive malformed input (bad JSON, wrong types, huge
// strings, unexpected fields) with a 4xx, never a 500 or a crash."
//
//   node security/combined-g-new-routes-input.mjs     # BASE_URL defaults to http://localhost:8187

import { randomUUID } from 'node:crypto';
import { LEAK, api, buildWorld, reporter, seatsBuilt, st } from './combined-lib.mjs';

const r = reporter('combined (g) new routes under the base rules');
const w = await buildWorld();
const { users: U, events: E, orgA } = w;
const A = `/api/orgs/${orgA.id}`;
const mus = E.music;
const evPath = `${A}/events/${mus.event.id}`;
const held = mus.tickets[3];

const routes = [
  { name: 'promo create', method: 'POST', path: `${evPath}/promo-codes`, token: U.owner.token, good: { code: 'GOODCODE', discount_type: 'percent', discount_value: 5 }, fields: ['code', 'discount_type', 'discount_value', 'max_redemptions', 'ticket_type_ids', 'starts_at', 'ends_at', 'active'] },
  { name: 'promo edit', method: 'PATCH', path: `${evPath}/promo-codes/${mus.promo.id}`, token: U.owner.token, good: { active: true }, fields: ['max_redemptions', 'ends_at', 'active'] },
  { name: 'promo list', method: 'GET', path: `${evPath}/promo-codes`, token: U.owner.token, list: true },
  { name: 'order with promo_code', method: 'POST', path: `/api/events/${mus.event.id}/orders`, token: U.recipient.token, good: { items: [{ ticket_type_id: mus.tt.id, quantity: 1 }], promo_code: mus.code }, fields: ['promo_code', 'items'], idem: true },
  { name: 'transfer', method: 'POST', path: `/api/tickets/${held.id}/transfer`, token: U.buyer.token, good: { to_email: U.recipient.email }, fields: ['to_email'] },
  { name: 'ticket read', method: 'GET', path: `/api/tickets/${held.id}`, token: U.buyer.token },
  { name: 'ticket type create with fee', method: 'POST', path: `${evPath}/ticket-types`, token: U.owner.token, good: { name: 'Gallery', price_cents: 100, quantity: 5, fee_cents: 10 }, fields: ['fee_cents', 'price_cents', 'quantity', 'name'] },
  { name: 'ticket type edit fee', method: 'PATCH', path: `${evPath}/ticket-types/${mus.tt.id}`, token: U.owner.token, good: { fee_cents: 133 }, fields: ['fee_cents'] },
  { name: 'event edit tax rate', method: 'PATCH', path: evPath, token: U.owner.token, good: { tax_rate_bps: 1300 }, fields: ['tax_rate_bps', 'team_id'] },
  { name: 'ledger with fees and tax', method: 'GET', path: `${A}/ledger`, token: U.owner.token, list: true },
];

const MB = 'x'.repeat(1024 * 1024);
const deep = (n) => { let v = 1; for (let i = 0; i < n; i += 1) v = { a: v }; return v; };
const wrongs = [null, true, -1, 1.5, '1', 'x'.repeat(10_000), [], {}, [1, 2], 1e400, 2 ** 63, '\u0000', 'é'.repeat(200), '<script>', "' OR 1=1 --", '${7*7}', MB];
let total = 0;
let bad = 0;
const leakedOrBroken = [];
function checkAnswer(name, label, res) {
  total += 1;
  // A value that happens to be valid may succeed (2xx); anything else must be a 4xx with the standard body.
  const okShape = (res.status >= 200 && res.status < 300) || (res.status >= 400 && res.status < 500 && typeof res.body?.error?.code === 'string' && typeof res.body?.error?.message === 'string');
  const leak = LEAK.test(res.text);
  if (!okShape || leak) {
    bad += 1;
    if (leakedOrBroken.length < 20) leakedOrBroken.push(`${name} ${label} -> ${st(res)}${leak ? ' (leak pattern)' : ''}`);
  }
}
const send = (rt, opts) => api(rt.method, rt.path, { ...opts, headers: { ...(rt.idem ? { 'idempotency-key': randomUUID() } : {}), ...(opts.headers ?? {}) } });

for (const rt of routes) {
  const before = total;
  const no = await send(rt, { body: rt.good });
  const bogus = await send(rt, { token: 'not-a-token', body: rt.good });
  r.ok('g', no.status === 401 && bogus.status === 401 && no.body?.error?.code === 'unauthenticated', `${rt.name}: no token ${st(no)}, malformed token ${st(bogus)} (want 401)`);
  if (rt.method === 'GET') {
    for (const q of ['?limit=0', '?limit=-1', '?limit=abc', '?limit=1e9x', '?cursor=garbage', `?cursor=${'A'.repeat(5000)}`, "?cursor=' OR 1=1", '?limit=%00']) {
      const q2 = await api('GET', `${rt.path}${q}`, { token: rt.token });
      if (rt.list) checkAnswer(rt.name, q, q2);
      else { total += 1; if (q2.status >= 500 || LEAK.test(q2.text)) { bad += 1; leakedOrBroken.push(`${rt.name} ${q} -> ${st(q2)}`); } }
    }
  } else {
    const raws = {
      'broken JSON': '{"a":', 'empty object string': '"{}"', 'array body': '[]', 'number body': '42', 'null body': 'null',
      'NUL byte': '{"a":"\u0000"}', 'duplicate keys': '{"a":1,"a":2}', 'trailing garbage': '{}x',
    };
    for (const [label, raw] of Object.entries(raws)) checkAnswer(rt.name, label, await send(rt, { token: rt.token, raw, headers: { 'content-type': 'application/json' } }));
    checkAnswer(rt.name, 'invalid UTF-8', await send(rt, { token: rt.token, raw: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]), headers: { 'content-type': 'application/json' } }));
    checkAnswer(rt.name, 'text/plain body', await send(rt, { token: rt.token, raw: 'hello', headers: { 'content-type': 'text/plain' } }));
    checkAnswer(rt.name, 'unknown field', await send(rt, { token: rt.token, body: { ...rt.good, surprise: 1 } }));
    checkAnswer(rt.name, 'deep nesting', await send(rt, { token: rt.token, body: { ...rt.good, [rt.fields[0]]: deep(5000) } }));
    checkAnswer(rt.name, '3 MiB body', await send(rt, { token: rt.token, body: { ...rt.good, pad: 'x'.repeat(3 * 1024 * 1024) } }));
    for (const f of rt.fields) {
      for (const v of wrongs) {
        checkAnswer(rt.name, `${f}=${typeof v === 'string' ? `string(${v.length})` : JSON.stringify(v)}`, await send(rt, { token: rt.token, body: { ...rt.good, [f]: v } }));
      }
    }
  }
  r.ok('g', true, `${rt.name}: ${total - before} malformed requests sent`);
}
r.ok('g', bad === 0, `${total} malformed requests on the new routes: ${bad} with a 5xx, a 4xx without the standard error body, or stack or SQL text`);
for (const x of leakedOrBroken) r.info('g', x);
const health = await api('GET', '/api/health');
r.ok('g', health.status === 200, `health after the run -> ${health.status}`);

const seats = await seatsBuilt(U.owner.token, orgA.id, E.none.event.id);
if (!seats.built) r.notrun('g', `seat map and seat lines: reserved seats not built (probe ${st(seats.res)})`);
r.done();
