// S9 addendum (round 3): marker values planted inside malformed requests.
// Passwords, tokens, card numbers, webhook secrets, promo codes and ticket
// codes are sent in broken JSON, wrong types, oversized bodies, unknown
// fields, bad headers and query strings, on the base routes and the
// Addendum B routes. Pass: no marker in any response body or header, and
// none in the API container's log ("No secrets ... appear in logs or API
// responses where they don't belong").
//
//   node security/s9-malformed-markers.mjs     # BASE_URL defaults to http://localhost:8187

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { api, buildWorld, reporter } from './combined-lib.mjs';

const r = reporter('S9 markers in malformed requests');
const CONTAINER = process.env.API_CONTAINER ?? 'gatehouse-security-api-1';
const w = await buildWorld();
const { users: U, events: E, orgA } = w;
const A = `/api/orgs/${orgA.id}`;
const m = (kind) => `MRK${kind}${randomBytes(10).toString('hex')}`;
const card = `4242${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
const markers = { pw: m('pw'), tok: m('tok'), sec: m('sec'), promo: m('promo').toUpperCase().slice(0, 30), code: m('code'), card };
const all = Object.values(markers);

const sends = [];
const send = async (label, method, path, opts) => { const res = await api(method, path, opts); sends.push({ label, res }); return res; };
const json = { 'content-type': 'application/json' };
// Broken JSON with markers inside.
await send('login broken JSON', 'POST', '/api/auth/login', { raw: `{"email":"a@example.org","password":"${markers.pw}"`, headers: json });
await send('register wrong type', 'POST', '/api/auth/register', { body: { email: 'x', password: [markers.pw], name: { n: markers.pw } } });
await send('register password too long', 'POST', '/api/auth/register', { body: { email: `${markers.pw}@example.org`, password: markers.pw.repeat(200), name: 'Quill' } });
await send('login 2 MiB password', 'POST', '/api/auth/login', { body: { email: 'b@example.org', password: markers.pw + 'x'.repeat(2 * 1024 * 1024) } });
await send('bearer marker', 'GET', '/api/me', { headers: { authorization: `Bearer ${markers.tok}` } });
await send('bearer marker with spaces', 'GET', '/api/me', { headers: { authorization: `Bearer  ${markers.tok} ${markers.tok}` } });
await send('marker in query', 'GET', `/api/events?org=${markers.tok}&cursor=${markers.tok}`, {});
const pend = await api('POST', `/api/events/${E.music.event.id}/orders`, { token: U.recipient.token, headers: { 'idempotency-key': `k-${randomBytes(6).toString('hex')}` }, body: { items: [{ ticket_type_id: E.music.tt.id, quantity: 1 }] } });
const oid = pend.body?.order?.id;
await send('pay broken JSON', 'POST', `/api/orders/${oid}/pay`, { token: U.recipient.token, raw: `{"card_number":"${markers.card}"`, headers: json });
await send('pay card as number', 'POST', `/api/orders/${oid}/pay`, { token: U.recipient.token, body: { card_number: Number(markers.card) } });
await send('pay card with extra field', 'POST', `/api/orders/${oid}/pay`, { token: U.recipient.token, body: { card_number: markers.card, cvv: markers.card } });
await send('pay card with spaces', 'POST', `/api/orders/${oid}/pay`, { token: U.recipient.token, body: { card_number: markers.card.replace(/(\d{4})/g, '$1 ') } });
await send('pay declined-length card', 'POST', `/api/orders/${oid}/pay`, { token: U.recipient.token, body: { card_number: `${markers.card}0` } });
await send('webhook broken JSON', 'POST', `${A}/webhooks`, { token: U.owner.token, raw: `{"url":"https://h.invalid/${markers.sec}","secret":"${markers.sec}"`, headers: json });
await send('webhook secret field', 'POST', `${A}/webhooks`, { token: U.owner.token, body: { url: `https://h.invalid/x`, events: ['order.paid'], secret: markers.sec } });
await send('webhook private address with marker', 'POST', `${A}/webhooks`, { token: U.owner.token, body: { url: `http://10.0.0.1/${markers.sec}`, events: ['order.paid'] } });
await send('promo code broken JSON', 'POST', `${A}/events/${E.music.event.id}/promo-codes`, { token: U.owner.token, raw: `{"code":"${markers.promo}"`, headers: json });
await send('promo code on order, wrong type', 'POST', `/api/events/${E.music.event.id}/orders`, { token: U.recipient.token, headers: { 'idempotency-key': markers.tok }, body: { items: [{ ticket_type_id: E.music.tt.id, quantity: 1 }], promo_code: [markers.promo] } });
await send('promo code on order, unknown', 'POST', `/api/events/${E.music.event.id}/orders`, { token: U.recipient.token, headers: { 'idempotency-key': `k-${markers.promo}` }, body: { items: [{ ticket_type_id: E.music.tt.id, quantity: 1 }], promo_code: markers.promo } });
await send('check-in broken JSON', 'POST', `${A}/events/${E.music.event.id}/check-in`, { token: U.owner.token, raw: `{"code":"${markers.code}"`, headers: json });
await send('check-in unknown code', 'POST', `${A}/events/${E.music.event.id}/check-in`, { token: U.owner.token, body: { code: markers.code } });
await send('check-in code as object', 'POST', `${A}/events/${E.music.event.id}/check-in`, { token: U.owner.token, body: { code: { c: markers.code } } });
await send('transfer to marker address', 'POST', `/api/tickets/${E.music.tickets[3].id}/transfer`, { token: U.buyer.token, body: { to_email: `${markers.code}@exa<b>mple.org` } });
await send('transfer broken JSON', 'POST', `/api/tickets/${E.music.tickets[3].id}/transfer`, { token: U.buyer.token, raw: `{"to_email":"${markers.code}`, headers: json });
await send('transfer extra code field', 'POST', `/api/tickets/${E.music.tickets[3].id}/transfer`, { token: U.buyer.token, body: { to_email: 'friend@example.org', code: markers.code } });
await send('cancel order', 'POST', `/api/orders/${oid}/cancel`, { token: U.recipient.token });

let inResp = 0;
for (const { label, res } of sends) {
  const hdrs = [...res.headers.entries()].map(([k, v]) => `${k}:${v}`).join('\n');
  const found = all.filter((x) => res.text.includes(x) || hdrs.includes(x));
  if (found.length) { inResp += 1; r.info('S9', `${label} -> ${res.status} echoes a marker`); }
  if (res.status >= 500) r.info('S9', `${label} -> ${res.status}`);
}
r.ok('S9', inResp === 0, `${sends.length} malformed requests with markers: ${inResp} answers echo a marker`);
r.ok('S9', sends.every(({ res }) => res.status < 500), `no 5xx among them`);
try {
  const log = execFileSync('sh', ['-c', `docker logs ${CONTAINER} 2>&1`], { encoding: 'utf8', maxBuffer: 1 << 30 });
  const hits = all.filter((x) => log.includes(x)).length;
  r.ok('S9', hits === 0, `API log: ${hits} of ${all.length} markers found (password, token, webhook secret, promo code, ticket code, card number)`);
} catch (err) { r.notrun('S9', `API log not readable: ${String(err).slice(0, 60)}`); }
r.done();
