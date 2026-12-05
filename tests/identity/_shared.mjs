// Helpers used only by the identity and platform tests.
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';

export const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MISSING_ID = '6f1c2d3e-4b5a-4c6d-8e7f-0123456789ab';

// D10 shapes.
export function assertUser(user, { email, name } = {}) {
  assert.ok(user && typeof user === 'object', 'user is an object');
  assert.deepEqual(Object.keys(user).sort(), ['created_at', 'email', 'id', 'name']);
  assert.equal(typeof user.id, 'string');
  assert.match(user.created_at, TIMESTAMP);
  if (email !== undefined) assert.equal(user.email, email);
  if (name !== undefined) assert.equal(user.name, name);
}

export function assertOrg(org, { name, slug } = {}) {
  assert.ok(org && typeof org === 'object', 'org is an object');
  assert.deepEqual(Object.keys(org).sort(), ['created_at', 'id', 'name', 'slug']);
  assert.equal(typeof org.id, 'string');
  assert.match(org.created_at, TIMESTAMP);
  if (name !== undefined) assert.equal(org.name, name);
  if (slug !== undefined) assert.equal(org.slug, slug);
}

export function assertList(body) {
  assert.ok(body && typeof body === 'object', 'list body is an object');
  assert.ok(Array.isArray(body.items), 'items is an array');
  assert.ok(body.next_cursor === null || typeof body.next_cursor === 'string', 'next_cursor is a string or null');
}

// Follows next_cursor to the end and returns every item.
export async function listAll(path, token, limit = 100) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await api('GET', url, { token });
    assert.equal(res.status, 200, `list ${url}: ${res.status} ${res.text.slice(0, 200)}`);
    items.push(...res.body.items);
    if (res.body.next_cursor === null) return items;
    cursor = res.body.next_cursor;
  }
  throw new Error('list did not end');
}

// Runs async jobs with at most `size` at a time.
export async function inBatches(count, size, fn) {
  const out = [];
  for (let i = 0; i < count; i += size) {
    const n = Math.min(size, count - i);
    out.push(...(await Promise.all(Array.from({ length: n }, (_, j) => fn(i + j)))));
  }
  return out;
}

// A fresh password made at run time, `length` characters long (default 16).
export function newPassword(length = 16) {
  let s = '';
  while (s.length < length) s += Math.random().toString(36).slice(2);
  return s.slice(0, length);
}
