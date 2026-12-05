// Base spec: login rate limit, public event list, pagination and assorted contract rules.
// Saves a user for 11-more.mjs to check the limit window.
import fs from 'node:fs';
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ, BASE } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await mkUser('Owner A'); const b = await mkUser('Staff B'); const c = await mkUser('Buyer C'); const s = await mkUser('Stranger');
const org = await mkOrg(a);
await req('POST', `/orgs/${org.id}/members`, { token: a.token, body: { email: b.email, role: 'staff' } });

sec('Auth rate limit');
{
  const u = await mkUser();
  const st = []; for (let i = 0; i < 10; i++) st.push((await req('POST', '/auth/login', { body: { email: u.email, password: 'wrong-password-x' } })).status);
  const right = await req('POST', '/auth/login', { body: { email: u.email, password: u.password } });
  note('after exactly 10 failed logins, right password gives', `${right.status} ${right.json?.error?.code || ''} (first ten: ${st.join(',')})`);
  // success resets counter?
  const st2 = []; for (let i = 0; i < 3; i++) st2.push((await req('POST', '/auth/login', { body: { email: u.email, password: 'wrong-password-x' } })).status);
  note('3 more failures after that', st2.join(','));
  fs.writeFileSync(new URL('./ratelimit-user.json', import.meta.url), JSON.stringify({ u, at: Date.now() }));
}

sec('Events: public list');
{
  const ids = [];
  for (let i = 0; i < 3; i++) { const e = await mkEvent(a, org.id); await mkTT(a, org.id, e.id); await publish(a, org.id, e.id); ids.push(e.id); }
  const dr = await mkEvent(a, org.id);
  const p1 = await req('GET', `/events?org=${org.slug}&limit=2`);
  const p2 = await req('GET', `/events?org=${org.slug}&limit=2&cursor=${encodeURIComponent(p1.json.next_cursor)}`);
  check('public list by org: oldest first, paginated, drafts excluded', JSON.stringify([...p1.json.items, ...p2.json.items].map((e) => e.id)) === JSON.stringify(ids) && p2.json.next_cursor === null, [p1.text.slice(0, 100), p2.text.slice(0, 100)]);
  note('public list item has ticket_types?', 'ticket_types' in p1.json.items[0] ? 'yes' : 'no');
  const up = await req('GET', `/events?org=${org.slug.toUpperCase()}`);
  note('?org= slug uppercased', `items=${up.json.items.length}`);
  const byId = await req('GET', `/events?org=${org.id}`);
  note('?org= given org id instead of slug', `items=${byId.json.items.length}`);
  // owner buys own event
  const tt = (await req('GET', `/events/${ids[0]}`)).json.ticket_types[0];
  const own = await mkOrder(a, ids[0], [{ ticket_type_id: tt.id, quantity: 1 }]);
  check('org owner can buy tickets for own event', own.status === 201, own.text.slice(0, 100));
  // cover on published then cancelled
  const f = new FormData(); f.append('file', new Blob([fs.readFileSync(new URL('./img/real.png', import.meta.url))]), 'c.png');
  await req('PUT', `/orgs/${org.id}/events/${ids[2]}/cover`, { token: a.token, form: f });
  check('cover served while published', (await req('GET', `/events/${ids[2]}/cover`)).status === 200);
  await req('POST', `/orgs/${org.id}/events/${ids[2]}/cancel`, { token: a.token });
  expectErr('cover of cancelled event 404', await req('GET', `/events/${ids[2]}/cover`), 404, 'not_found');
}

sec('Pagination');
{
  const e = (await req('GET', `/events?org=${org.slug}`)).json.items[0];
  const wh = await req('POST', `/orgs/${org.id}/webhooks`, { token: a.token, body: { url: `https://${uniq('h')}.invalid/x`, events: ['event.cancelled'] } });
  const lists = [['/orgs', a], [`/orgs/${org.id}/members`, a], [`/orgs/${org.id}/events`, a], ['/events', null], ['/me/orders', a], ['/me/tickets', a], [`/orgs/${org.id}/orders`, a], [`/orgs/${org.id}/ledger`, a], [`/orgs/${org.id}/events/${e.id}/attendees`, a], [`/orgs/${org.id}/webhooks`, a], [`/orgs/${org.id}/webhooks/${wh.json?.webhook?.id}/deliveries`, a]];
  for (const [p, u] of lists) {
    const tok = u?.token;
    const d0 = await req('GET', p, { token: tok });
    const l0 = await req('GET', p + '?limit=0', { token: tok });
    const lneg = await req('GET', p + '?limit=-5', { token: tok });
    const l101 = await req('GET', p + '?limit=101', { token: tok });
    const l1 = await req('GET', p + '?limit=1', { token: tok });
    const bc = await req('GET', p + '?cursor=bm90LWEtY3Vyc29y', { token: tok });
    const ok = d0.status === 200 && Array.isArray(d0.json.items) && 'next_cursor' in d0.json && l0.status === 400 && l0.json?.error?.code === 'validation_error' && lneg.status === 400 && l101.status === 200 && l1.status === 200 && l1.json.items.length <= 1 && bc.status === 400 && bc.json?.error?.code === 'validation_error' && (d0.json.items.length < 2 || typeof l1.json.next_cursor === 'string');
    check(`pagination contract on ${p.replace(/[0-9a-f-]{36}/g, ':id')}`, ok, { d0: d0.status, l0: l0.status, lneg: lneg.status, l101: l101.status, l1: [l1.status, l1.json?.items?.length, l1.json?.next_cursor], bc: bc.status });
  }
  // default 50 / max 100 on members-free list: create 55 ticket... use orgs of a fresh user
  const u = await mkUser();
  for (let i = 0; i < 105; i++) await req('POST', '/orgs', { token: u.token, body: { name: 'N', slug: uniq('pg').toLowerCase() } });
  const d = await req('GET', '/orgs', { token: u.token });
  check('default limit is 50', d.json.items.length === 50 && typeof d.json.next_cursor === 'string', d.json.items.length);
  const m = await req('GET', '/orgs?limit=100', { token: u.token });
  const m2 = await req('GET', '/orgs?limit=500', { token: u.token });
  check('limit 100 gives 100; limit 500 capped to 100', m.json.items.length === 100 && m2.json.items.length === 100 && m2.json.next_cursor, [m.json.items.length, m2.json.items.length]);
  const rest = await req('GET', `/orgs?limit=100&cursor=${encodeURIComponent(m.json.next_cursor)}`, { token: u.token });
  check('second page has remaining 5, null cursor', rest.json.items.length === 5 && rest.json.next_cursor === null, rest.json.items.length);
  const other = await req('GET', `/orgs?cursor=${encodeURIComponent(m.json.next_cursor)}`, { token: a.token });
  note('cursor issued to another user on same endpoint', other.status);
}

sec('Runtime contract');
{
  const big = await req('POST', '/auth/register', { raw: JSON.stringify({ email: 'x@example.com', password: 'correct-horse-battery', name: 'x'.repeat(3 * 1024 * 1024) }), headers: { 'Content-Type': 'application/json' } });
  check('3 MB JSON body -> 413 payload_too_large (or 400)', (big.status === 413 && big.json?.error?.code === 'payload_too_large') || big.status === 400, [big.status, big.text.slice(0, 100)]);
  note('3 MB JSON body', `${big.status} ${big.json?.error?.code}`);
  const deep = await req('POST', '/auth/register', { raw: '['.repeat(20000) + ']'.repeat(20000), headers: { 'Content-Type': 'application/json' } });
  check('deeply nested JSON 4xx', deep.status >= 400 && deep.status < 500 && deep.json?.error?.code, [deep.status, deep.text.slice(0, 100)]);
  const tp = await req('POST', '/auth/login', { raw: JSON.stringify({ email: a.email, password: a.password }), headers: { 'Content-Type': 'text/plain' } });
  note('JSON sent as text/plain', `${tp.status} ${tp.json?.error?.code || ''}`);
  check('text/plain body not 5xx', tp.status < 500);
  const noct = await fetch(BASE + '/auth/login', { method: 'POST', body: Buffer.from(JSON.stringify({ email: a.email, password: a.password })) });
  note('JSON with no content-type', noct.status);
  const form = await req('POST', '/auth/login', { raw: 'email=a&password=b', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  check('form-encoded body 4xx', form.status >= 400 && form.status < 500 && form.json?.error, form.status);
  const badUtf = await fetch(BASE + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d]) });
  check('invalid UTF-8 JSON 4xx', badUtf.status >= 400 && badUtf.status < 500, badUtf.status);
  const nul = await req('POST', '/auth/register', { body: { email: `${uniq('n')}@example.com`, password: 'correct-horse-battery', name: 'nul\u0000byte' } });
  check('NUL byte in string not 5xx', nul.status < 500, [nul.status, nul.text.slice(0, 100)]);
  note('NUL byte in name', nul.status);
  const proto = await req('POST', '/auth/register', { raw: `{"__proto__":{"x":1},"email":"${uniq('p')}@example.com","password":"correct-horse-battery","name":"P"}`, headers: { 'Content-Type': 'application/json' } });
  check('__proto__ key not 5xx', proto.status < 500, proto.status);
  for (const id of ["' OR 1=1--", '%00', 'a'.repeat(5000), '../../etc/passwd', '%F0%9F%98%80', '00000000-0000-0000-0000-000000000000', '1', '-1', 'null', '%', '%25']) {
    const r = await fetch(`${BASE}/orgs/${id}`, { headers: { Authorization: `Bearer ${a.token}` } });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
    check(`weird id "${id.slice(0, 24)}" -> 4xx error body`, r.status >= 400 && r.status < 500 && j?.error?.code, [r.status, t.slice(0, 80)]);
  }
  const weird = await req('GET', `/orders/${encodeURIComponent("x' ; DROP TABLE orders;--")}`, { token: a.token });
  expectErr('SQL-ish order id 404', weird, 404, 'not_found');
  const big2 = await req('POST', `/orgs/${org.id}/events`, { token: a.token, body: { title: 't', description: 'd'.repeat(1_200_000), timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00' } });
  check('1.2 MB description 4xx', big2.status >= 400 && big2.status < 500, big2.status);
  note('1.2 MB description', `${big2.status} ${big2.json?.error?.code}`);
  const m405 = await req('PUT', '/auth/login', { body: {} });
  note('wrong method on known path', `${m405.status} ${m405.json?.error?.code}`);
  check('wrong method has error body 4xx', m405.status >= 400 && m405.status < 500 && m405.json?.error?.code, m405.text.slice(0, 80));
  const tr = await req('GET', '/health/');
  note('trailing slash /health/', tr.status);
  const lowerBearer = await req('GET', '/me', { headers: { Authorization: `bearer ${a.token}` } });
  note('lowercase "bearer" scheme', lowerBearer.status);
  const ids = [a.id, org.id];
  check('ids are opaque (UUIDv4-like, not sequential)', ids.every((i) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(i)), ids);
  const tok = a.token; note('token shape', `${tok.length} chars, ${tok.split('.').length === 3 ? 'JWT-like' : 'opaque'}`);
}

sec('CSV import');
{
  const e = await mkEvent(a, org.id); const tt = await mkTT(a, org.id, e.id, { name: 'GA' }); await publish(a, org.id, e.id);
  const holder = await mkUser('Holder');
  const f = new FormData(); f.append('file', new Blob([`email,name,ticket_type\n${holder.email.toUpperCase()},Up Case,GA\n`]), 'a.csv');
  const im = await req('POST', `/orgs/${org.id}/events/${e.id}/attendees/import`, { token: b.token, form: f });
  const mt = await req('GET', '/me/tickets', { token: holder.token });
  check('imported upper-case email matches holder case-insensitively in /me/tickets', im.json?.imported === 1 && mt.json.items.length === 1, [im.text, mt.json.items.length]);
  note('stored holder_email for upper-case import', mt.json.items[0]?.holder_email);
  // sold-out via import boundary: exactly remaining
  const e2 = await mkEvent(a, org.id); await mkTT(a, org.id, e2.id, { name: 'GA', quantity: 2 }); await publish(a, org.id, e2.id);
  const f2 = new FormData(); f2.append('file', new Blob([`email,name,ticket_type\nx1@example.com,X,GA\nx2@example.com,X,GA\n`]), 'a.csv');
  const i2 = await req('POST', `/orgs/${org.id}/events/${e2.id}/attendees/import`, { token: a.token, form: f2 });
  check('import exactly remaining ok; remaining 0', i2.json?.imported === 2 && (await req('GET', `/events/${e2.id}`)).json.ticket_types[0].remaining === 0, i2.text);
  const dr = await mkEvent(a, org.id); await mkTT(a, org.id, dr.id, { name: 'GA' });
  const f3 = new FormData(); f3.append('file', new Blob([`email,name,ticket_type\nx1@example.com,X,GA\n`]), 'a.csv');
  const i3 = await req('POST', `/orgs/${org.id}/events/${dr.id}/attendees/import`, { token: a.token, form: f3 });
  note('import into draft event', `${i3.status} ${i3.text.slice(0, 80)}`);
}
summary();
