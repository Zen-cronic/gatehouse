// Shared helpers for the Addendum A (teams) acceptance run: requests, checks, saved state.
// Reads the API address from BASE_URL (default http://localhost:8080) and keeps no credentials.
import fs from 'node:fs';
export const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '') + '/api';
export const RUN = process.env.RUN || Date.now().toString(36);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
export async function api(method, path, { token, body, headers, raw } = {}) {
  const h = { ...(headers || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined && !raw) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  else if (raw) payload = body;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(BASE + path, { method, headers: h, body: payload });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch {}
      return { status: res.status, json, text, headers: res.headers, code: json?.error?.code };
    } catch (e) {
      await sleep(5000);
    }
  }
  throw new Error('API unreachable: ' + method + ' ' + path);
}
export const results = [];
export function check(part, name, ok, detail) {
  results.push({ part, name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${part}] ${name}${ok ? '' : '  :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))}`);
}
// expect status (+ optional code)
export function expect(part, name, r, status, code) {
  const ok = r.status === status && (code === undefined || r.code === code);
  check(part, `${name} -> ${status}${code ? ' ' + code : ''}`, ok, `got ${r.status} ${r.text.slice(0, 300)}`);
  return ok;
}
export function note(msg) { console.log('NOTE ' + msg); }
export function saveState(name, s) { fs.writeFileSync(new URL(`./${name}.json`, import.meta.url), JSON.stringify(s, null, 2)); }
export function loadState(name) { return JSON.parse(fs.readFileSync(new URL(`./${name}.json`, import.meta.url), 'utf8')); }
export function summary() {
  const by = {};
  for (const r of results) { by[r.part] ??= { n: 0, pass: 0, fail: 0 }; by[r.part].n++; r.ok ? by[r.part].pass++ : by[r.part].fail++; }
  console.log('\nSUMMARY'); for (const [k, v] of Object.entries(by)) console.log(`${k}: ${v.n} checks, ${v.pass} pass, ${v.fail} fail`);
}
export async function listAll(path, token) {
  const items = []; let cursor = null; let last;
  for (let i = 0; i < 50; i++) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await api('GET', path + (cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ''), { token });
    last = r;
    if (r.status !== 200) return { status: r.status, items, r };
    items.push(...(r.json.items || []));
    cursor = r.json.next_cursor; if (!cursor) break;
  }
  return { status: 200, items, r: last };
}
