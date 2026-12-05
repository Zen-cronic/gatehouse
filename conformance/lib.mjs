// Shared helpers for the conformance checks: black-box requests against a running
// stack, each script with its own fresh users, orgs and events.
//
//   BASE_URL=http://localhost:8080 node conformance/<script>.mjs
//
// Every script prints one FAIL line per failed check and ends with a count. The
// scripts that compare live responses with docs/openapi.yaml need that file as JSON:
//   ruby -ryaml -rjson -e 'puts JSON.generate(YAML.load_file("docs/openapi.yaml"))' > /tmp/openapi.json
//   OPENAPI_JSON=/tmp/openapi.json node conformance/a_openapi.mjs
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
export const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function api(method, path, { token, body, headers, form, raw } = {}) {
  const h = { ...(headers || {}) };
  let payload;
  if (form) payload = form;
  else if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h['content-type'] = h['content-type'] ?? 'application/json'; payload = JSON.stringify(body); }
  if (token) h.authorization = `Bearer ${token}`;
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(BASE + path, { method, headers: h, body: payload, redirect: 'manual' });
      const text = await res.text();
      let b = null; try { b = text ? JSON.parse(text) : null; } catch {}
      return { status: res.status, headers: res.headers, body: b, text, code: b?.error?.code };
    } catch (e) { if (i === 3) throw e; await sleep(5000); }
  }
}
let n = 0;
export const uniq = (p = 'c') => `${p}-${Date.now().toString(36)}${(n++).toString(36)}${randomBytes(4).toString('hex')}`;
export const key = () => uniq('k');
export async function reg(name = 'Conformance Checker') {
  const email = `${uniq('conf')}@example.com`; const password = 'longer-than-ten-chars';
  const r = await api('POST', '/api/auth/register', { body: { email, password, name } });
  if (r.status !== 201) throw new Error('register ' + r.status + r.text);
  return { email, password, name, token: r.body.token, user: r.body.user };
}
export async function mkOrg(token) {
  const r = await api('POST', '/api/orgs', { token, body: { name: 'Conformance Org', slug: uniq('org').slice(0, 40) } });
  if (r.status !== 201) throw new Error('org ' + r.text); return r.body.org;
}
export function local(days, hour = 10) {
  const d = new Date(Date.now() + days * 86400000);
  return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, '0')}:00`;
}
export async function mkEvent(token, orgId, over = {}) {
  const r = await api('POST', `/api/orgs/${orgId}/events`, { token, body: { title: 'Conformance Night', description: 'x', timezone: 'America/Toronto', starts_at_local: local(30), ends_at_local: local(30, 12), ...over } });
  if (r.status !== 201) throw new Error('event ' + r.text); return r.body.event;
}
export async function mkTT(token, orgId, eventId, over = {}) {
  const r = await api('POST', `/api/orgs/${orgId}/events/${eventId}/ticket-types`, { token, body: { name: 'General', price_cents: 2500, quantity: 10, ...over } });
  if (r.status !== 201) throw new Error('tt ' + r.text); return r.body.ticket_type;
}
export const publish = (token, orgId, eventId) => api('POST', `/api/orgs/${orgId}/events/${eventId}/publish`, { token });
export async function setup(tt = {}, ev = {}) {
  const owner = await reg('Owner Person'); const org = await mkOrg(owner.token);
  const event = await mkEvent(owner.token, org.id, ev); const ticketType = await mkTT(owner.token, org.id, event.id, tt);
  await publish(owner.token, org.id, event.id);
  return { owner, org, event, ticketType };
}
export const order = (token, eventId, items, k = key(), extra = {}) => api('POST', `/api/events/${eventId}/orders`, { token, body: { items, ...extra }, headers: { 'idempotency-key': k } });
export const pay = (token, orderId, card = '4242424242424242') => api('POST', `/api/orders/${orderId}/pay`, { token, body: { card_number: card } });
export async function buy(token, eventId, ttId, q = 1) {
  const o = await order(token, eventId, [{ ticket_type_id: ttId, quantity: q }]);
  if (o.status !== 201) throw new Error('order ' + o.text);
  const p = await pay(token, o.body.order.id); if (p.status !== 200) throw new Error('pay ' + p.text);
  return p.body;
}
export const addMember = (token, orgId, email, role) => api('POST', `/api/orgs/${orgId}/members`, { token, body: { email, role } });
const results = [];
export function check(name, cond, detail = '') { results.push({ name, ok: !!cond, detail }); if (!cond) console.log(`FAIL ${name} ${detail}`); }
export function expect(name, res, status, code) {
  const ok = res.status === status && (code === undefined || res.code === code);
  check(name, ok, ok ? '' : `got ${res.status} ${res.code ?? ''} want ${status} ${code ?? ''} :: ${(res.text || '').replace(/"(code|token|secret)":"[A-Za-z0-9_\-+/=]{20,}"/g, '"$1":"<hidden>"').slice(0, 300)}`);
  return ok;
}
export function summary() { const f = results.filter((r) => !r.ok).length; console.log(`\n${results.length} checks, ${f} failed`); }
// minimal JSON-schema validator for the OpenAPI subset
let oasDoc = null;
export function oas() {
  if (!oasDoc) {
    if (!process.env.OPENAPI_JSON) throw new Error('Set OPENAPI_JSON to docs/openapi.yaml converted to JSON (see the top of conformance/lib.mjs)');
    oasDoc = JSON.parse(readFileSync(process.env.OPENAPI_JSON, 'utf8'));
  }
  return oasDoc;
}
function deref(s) { while (s && s.$ref) s = s.$ref.split('/').slice(1).reduce((o, k) => o[k], oas()); return s; }
export function validate(schema, v, path = '$') {
  const errs = []; const s = deref(schema); if (!s) return errs;
  if (s.anyOf || s.oneOf) { const alts = s.anyOf || s.oneOf; if (!alts.some((a) => validate(a, v, path).length === 0)) errs.push(`${path}: matches no alternative (${JSON.stringify(v)?.slice(0, 60)})`); return errs; }
  if ('const' in s && v !== s.const) errs.push(`${path}: not const ${s.const}`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${path}: ${JSON.stringify(v)} not in enum`);
  const types = s.type ? [].concat(s.type) : null;
  const t = v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
  if (types && !types.includes(t) && !(t === 'integer' && types.includes('number'))) { errs.push(`${path}: type ${t} not ${types}`); return errs; }
  if (t === 'string') { if (s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${path}: "${v.slice(0, 40)}" fails pattern ${s.pattern}`); if (s.minLength && v.length < s.minLength) errs.push(`${path}: too short`); if (s.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) errs.push(`${path}: not uuid`); }
  if (t === 'integer') { if (s.minimum !== undefined && v < s.minimum) errs.push(`${path}: below min`); if (s.maximum !== undefined && v > s.maximum) errs.push(`${path}: above max`); }
  if (t === 'array' && s.items) v.forEach((x, i) => errs.push(...validate(s.items, x, `${path}[${i}]`)));
  if (t === 'object') {
    for (const r of s.required || []) if (!(r in v)) errs.push(`${path}: missing ${r}`);
    for (const [k, x] of Object.entries(v)) { if (s.properties?.[k]) errs.push(...validate(s.properties[k], x, `${path}.${k}`)); else if (s.additionalProperties === false) errs.push(`${path}: extra field ${k}`); }
  }
  return errs;
}
export function conforms(name, method, pathTpl, res) {
  const op = oas().paths[pathTpl]?.[method.toLowerCase()];
  if (!op) { check(`${name}: ${method} ${pathTpl} in openapi`, false, 'no such operation'); return; }
  const r = deref(op.responses[String(res.status)]);
  if (!r) { check(`${name}: ${method} ${pathTpl} status ${res.status} documented`, false, `status ${res.status} ${res.code ?? ''} not in openapi (${Object.keys(op.responses)})`); return; }
  const sch = r.content?.['application/json']?.schema;
  if (sch) { const e = validate(sch, res.body); check(`${name}: ${method} ${pathTpl} ${res.status} shape`, e.length === 0, [...new Set(e)].slice(0, 6).join(' | ')); }
  else check(`${name}: ${method} ${pathTpl} ${res.status}`, true);
}
