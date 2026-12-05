// Shared HTTP helpers for the black-box tests. The contract is in HARNESS.md.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

export const BASE_URL = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/+$/, '');

// Sends one request. A `body` that is a string is sent as-is (for malformed
// JSON tests); any other `body` is sent as JSON. A `form` that is a FormData is
// sent as multipart. Headers given by the caller win over the defaults.
export async function api(method, path, { token, body, headers, form } = {}) {
  const h = {};
  let payload;
  if (form !== undefined) {
    payload = form;
  } else if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  if (token) h.authorization = `Bearer ${token}`;
  for (const [k, v] of Object.entries(headers || {})) {
    if (v === undefined || v === null) delete h[k.toLowerCase()];
    else h[k.toLowerCase()] = v;
  }
  const res = await fetch(BASE_URL + path, { method, headers: h, body: payload, redirect: 'manual' });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  return { status: res.status, headers: res.headers, body: parsed, text, method, path };
}

// What a failure message may say about a response: method, path, status, and the
// error code and message. Never the rest of the body, which can hold a session
// token, a ticket code or a webhook secret.
export function brief(res) {
  const where = res?.method && res?.path ? `${res.method} ${res.path.split('?')[0]} ` : '';
  const err = res?.body?.error;
  let out = `${where}status ${res?.status}`;
  if (err && typeof err === 'object') {
    if (typeof err.code === 'string') out += ` ${err.code}`;
    if (typeof err.message === 'string') out += ` (${err.message.slice(0, 200)})`;
  }
  return out;
}

let counter = 0;

// A short unique lower-case string, safe in emails and slugs (a-z, 0-9, hyphen).
export function uniq(prefix = 'x') {
  counter += 1;
  const clean = String(prefix).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 12) || 'x';
  const rand = randomBytes(5).toString('hex');
  return `${clean}-${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}

// Asserts the status and the error code of a non-2xx response.
export function expectError(res, status, code) {
  const detail = brief(res);
  assert.ok(res.status === status, `expected status ${status}, got ${detail}`);
  assert.ok(res.body && typeof res.body === 'object' && res.body.error, `expected an error body, got ${detail}`);
  assert.ok(res.body.error.code === code, `expected code ${code}, got ${detail}`);
}
