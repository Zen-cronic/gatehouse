// Shared helpers for the base spec acceptance run: requests, checks and setup.
// Reads the API address from BASE_URL (default http://localhost:8080) and keeps no credentials.
export const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '') + '/api';
export const RUN = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let n = 0;
export const uniq = (p = 'u') => `${p}${RUN}${(n++).toString(36)}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function req(method, path, { token, body, headers = {}, raw, form } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let b;
  if (form) b = form;
  else if (raw !== undefined) b = raw;
  else if (body !== undefined) { h['Content-Type'] = h['Content-Type'] || 'application/json'; b = JSON.stringify(body); }
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(BASE + path, { method, headers: h, body: b, redirect: 'manual' });
      const buf = Buffer.from(await res.arrayBuffer());
      const text = buf.toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text, buf, headers: res.headers };
    } catch (e) {
      if (attempt === 5) throw e;
      await sleep(5000);
    }
  }
}

export const results = [];
let section = '';
export function sec(s) { section = s; }
export function check(name, ok, detail) {
  results.push({ section, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${section}] ${name}${ok ? '' : '  :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))}`);
}
export function note(name, detail) {
  console.log(`NOTE [${section}] ${name} :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
}
export function expectErr(name, r, status, code) {
  const ok = r.status === status && r.json?.error?.code === code && typeof r.json?.error?.message === 'string';
  check(name, ok, { want: [status, code], got: r.status, body: r.text.slice(0, 300) });
  return ok;
}
export function summary() {
  const by = {};
  for (const r of results) { by[r.section] ??= { pass: 0, fail: 0 }; by[r.section][r.ok ? 'pass' : 'fail']++; }
  console.log('\nSUMMARY');
  for (const [k, v] of Object.entries(by)) console.log(`${k}: ${v.pass + v.fail} checks, ${v.pass} pass, ${v.fail} fail`);
}

export async function mkUser(name) {
  const email = `${uniq('j')}@example.com`;
  const password = 'correct-horse-battery';
  const r = await req('POST', '/auth/register', { body: { email, password, name: name || 'Tester ' + email.slice(0, 8) } });
  if (r.status !== 201) throw new Error('register failed ' + r.status + ' ' + r.text);
  return { email, password, token: r.json.token, user: r.json.user, id: r.json.user.id };
}
export async function mkOrg(u) {
  const slug = uniq('o').toLowerCase().slice(0, 40);
  const r = await req('POST', '/orgs', { token: u.token, body: { name: 'Org ' + slug, slug } });
  if (r.status !== 201) throw new Error('org failed ' + r.status + ' ' + r.text);
  return { ...r.json.org, slug };
}
export async function mkEvent(u, orgId, over = {}) {
  const r = await req('POST', `/orgs/${orgId}/events`, { token: u.token, body: { title: 'Ev ' + uniq('e'), description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00', ...over } });
  if (r.status !== 201) throw new Error('event failed ' + r.status + ' ' + r.text);
  return r.json.event;
}
export async function mkTT(u, orgId, eventId, over = {}) {
  const r = await req('POST', `/orgs/${orgId}/events/${eventId}/ticket-types`, { token: u.token, body: { name: 'GA', price_cents: 1000, quantity: 10, ...over } });
  if (r.status !== 201) throw new Error('tt failed ' + r.status + ' ' + r.text);
  return r.json.ticket_type;
}
export async function publish(u, orgId, eventId) {
  const r = await req('POST', `/orgs/${orgId}/events/${eventId}/publish`, { token: u.token });
  if (r.status !== 200) throw new Error('publish failed ' + r.status + ' ' + r.text);
  return r.json.event;
}
export async function mkOrder(u, eventId, items, key) {
  return req('POST', `/events/${eventId}/orders`, { token: u.token, body: { items }, headers: { 'Idempotency-Key': key || uniq('k') } });
}
export const pay = (u, orderId, card = '4242424242424242') => req('POST', `/orders/${orderId}/pay`, { token: u.token, body: { card_number: card } });
export const isZ = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(s);
