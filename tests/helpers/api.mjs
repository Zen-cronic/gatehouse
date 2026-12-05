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
  return { status: res.status, headers: res.headers, body: parsed, text };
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
  const detail = `${res.status} ${res.text ? res.text.slice(0, 300) : ''}`;
  assert.equal(res.status, status, `expected status ${status}, got ${detail}`);
  assert.ok(res.body && typeof res.body === 'object' && res.body.error, `expected an error body, got ${detail}`);
  assert.equal(res.body.error.code, code, `expected code ${code}, got ${detail}`);
}
