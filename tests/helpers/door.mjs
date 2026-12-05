// Helpers for the door tests: check-in, attendees, CSV import and export, covers.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { api, BASE_URL, uniq } from './api.mjs';
import { addMember, registerUser, setupPublishedEvent } from './fixtures.mjs';

// D3: UTC, whole seconds, Z suffix.
export const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// The ticket shape from DECISIONS.md.
export const TICKET_KEYS = [
  'id', 'order_id', 'event_id', 'ticket_type_id', 'holder_email', 'holder_name',
  'code', 'status', 'price_cents', 'checked_in_at', 'created_at',
];

export const eventPath = (orgId, eventId) => `/api/orgs/${orgId}/events/${eventId}`;

export function assertKeys(obj, keys, label = 'object') {
  assert.ok(obj && typeof obj === 'object', `${label} must be an object`);
  for (const k of keys) assert.ok(k in obj, `${label} is missing "${k}"`);
}

// What a failure message may say about a response: its status and error code.
// Never the body, which can hold a ticket code, a session token or a webhook secret.
export function brief(res) {
  const code = res?.body?.error?.code;
  return `status ${res?.status}${typeof code === 'string' ? ` ${code}` : ''}`;
}

// Any 4xx with the standard error body.
export function expectClientError(res) {
  const detail = brief(res);
  assert.ok(res.status >= 400 && res.status < 500, `expected a 4xx, got ${detail}`);
  assert.equal(typeof res.body?.error?.code, 'string', `expected an error code, got ${detail}`);
  assert.equal(typeof res.body?.error?.message, 'string', `expected an error message, got ${detail}`);
}

// A published event with an owner and a staff member.
export async function setupDoor(opts = {}) {
  const ctx = await setupPublishedEvent(opts);
  const staff = await registerUser();
  const added = await addMember(ctx.owner.token, ctx.org.id, staff.email, 'staff');
  assert.equal(added.status, 201, `adding staff failed: ${brief(added)}`);
  return { ...ctx, staff };
}

export function checkIn(token, orgId, eventId, code) {
  return api('POST', `${eventPath(orgId, eventId)}/check-in`, { token, body: { code } });
}

export function refundTickets(ownerToken, orgId, orderId, ticketIds) {
  return api('POST', `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    token: ownerToken,
    body: { ticket_ids: ticketIds },
    headers: { 'Idempotency-Key': randomUUID() },
  });
}

export function cancelEvent(ownerToken, orgId, eventId) {
  return api('POST', `${eventPath(orgId, eventId)}/cancel`, { token: ownerToken });
}

export function listAttendees(token, orgId, eventId, query = '') {
  return api('GET', `${eventPath(orgId, eventId)}/attendees${query}`, { token });
}

// Every attendee of the event, following the cursor.
export async function allAttendees(token, orgId, eventId) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const q = `?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await listAttendees(token, orgId, eventId, q);
    assert.equal(res.status, 200, `attendees failed: ${brief(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return items;
  }
  throw new Error('the attendee list never ended');
}

export async function remainingOf(token, orgId, eventId, ticketTypeId) {
  const res = await api('GET', eventPath(orgId, eventId), { token });
  assert.equal(res.status, 200, `event detail failed: ${brief(res)}`);
  return res.body.ticket_types.find((t) => t.id === ticketTypeId).remaining;
}

// CSV

function csvCell(value) {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

// Builds CSV text from rows of cells.
export function toCsv(rows, { eol = '\n' } = {}) {
  return rows.map((r) => r.map(csvCell).join(',')).join(eol) + eol;
}

export const HEADER = ['email', 'name', 'ticket_type'];

// Import rows for made-up guests: [email, name, ticket type name].
export function guestRow(name, ticketType = 'General Admission') {
  return [`${uniq('guest')}@example.org`, name, ticketType];
}

export function fileForm(content, { filename = 'attendees.csv', type = 'text/csv', field = 'file' } = {}) {
  const form = new FormData();
  form.append(field, new Blob([content], { type }), filename);
  return form;
}

// Asserts a 200 import answer of exactly {imported, errors} without printing the body.
export function assertImported(res, imported, errorRows = []) {
  assert.equal(res.status, 200, `import: ${brief(res)}`);
  assert.deepEqual(Object.keys(res.body).sort(), ['errors', 'imported']);
  assert.equal(res.body.imported, imported, 'imported count');
  assert.deepEqual(res.body.errors.map((e) => e.row).sort((a, b) => a - b), errorRows, 'rows reported as errors');
}

// Asserts an empty list answer without printing the body.
export function assertEmptyList(res) {
  assert.equal(res.status, 200, brief(res));
  assert.equal(res.body.items.length, 0, 'the list is empty');
  assert.equal(res.body.next_cursor, null);
}

export function importCsv(token, orgId, eventId, content, opts) {
  return api('POST', `${eventPath(orgId, eventId)}/attendees/import`, { token, form: fileForm(content, opts) });
}

// RFC 4180 parser: quoted cells, doubled quotes, CRLF or LF row ends.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let started = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
    started = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') {
      quoted = true;
      started = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
      started = true;
    } else if (c === '\r' && text[i + 1] === '\n') {
      endRow();
      i += 1;
    } else if (c === '\n') endRow();
    else {
      cell += c;
      started = true;
    }
  }
  if (started) endRow();
  return rows;
}

export async function exportCsv(token, orgId, eventId) {
  const res = await api('GET', `${eventPath(orgId, eventId)}/attendees.csv`, { token });
  const rows = res.status === 200 ? parseCsv(res.text) : [];
  const header = rows[0] || [];
  const records = rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
  return { res, rows, header, records };
}

// Images

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([len, body, sum]);
}

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// A valid 1x1 PNG. `shade` changes the pixel so two images differ.
export function tinyPng(shade = 0) {
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  const idat = deflateSync(Buffer.from([0, shade & 0xff]));
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// A tiny 1x1 JPEG, closed with the end-of-image marker.
export function tinyJpeg() {
  const body = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////'
      + '//////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64',
  );
  return Buffer.concat([body, Buffer.from([0xff, 0xd9])]);
}

export function tinyGif() {
  return Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
}

export function uploadCover(token, orgId, eventId, bytes, { filename = 'cover.png', type = 'image/png', field = 'file' } = {}) {
  return api('PUT', `${eventPath(orgId, eventId)}/cover`, { token, form: fileForm(bytes, { filename, type, field }) });
}

// Fetches the public cover as raw bytes.
export async function fetchCover(eventId, { token } = {}) {
  const res = await fetch(`${BASE_URL}/api/events/${eventId}/cover`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    redirect: 'manual',
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let body = null;
  try {
    body = JSON.parse(bytes.toString('utf8'));
  } catch {
    body = null;
  }
  return { status: res.status, headers: res.headers, bytes, body, text: body ? JSON.stringify(body) : '' };
}

// Sends a raw body with the content type the caller picks.
export function rawBody(method, path, { token, contentType, body }) {
  return api(method, path, { token, body, headers: { 'content-type': contentType } });
}
