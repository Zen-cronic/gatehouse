// S7 and S8 of docs/TEST-PLAN.md: uploads and CSV.
//
//   S7  wrong magic bytes, a file that is two formats at once, SVG, 5 MB plus
//       one byte, a path in the file name, a truncated multipart body.
//       Pass: refused with the spec's code; the served cover has the
//       detected type and nosniff.
//       The type is read from the first bytes only (D38): a PNG or JPEG
//       signature followed by anything is accepted. What makes that safe is
//       checked instead: whatever follows the signature (HTML, a script, SVG
//       text, a cut-off image), the served cover has the detected image type,
//       `X-Content-Type-Options: nosniff` and a sandboxing
//       Content-Security-Policy without allow-scripts, so it never runs as a
//       page when opened directly.
//   S8  formula cells, 1 MB plus one byte, the row limit plus one, quotes and
//       newlines in cells, a byte order mark.
//       Pass: the export is formula-safe; the limits return the spec's codes.
//
//   node security/s7-s8-files.mjs     # BASE_URL defaults to http://localhost:8187
//
// Node 24, no dependencies.

import { api, BASE_URL, setupTenants, uniq } from './setup-tenants.mjs';

let passed = 0;
let failed = 0;
const result = (id, ok, text) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${text}`);
};
const code = (res) => `${res.status}${res.body?.error?.code ? ` ${res.body.error.code}` : ''}`;

const F = await setupTenants();
const { ownerA } = F.users;
const { A } = F;
const base = `/api/orgs/${A.org.id}/events/${A.event.id}`;

function form(bytes, filename = 'file.bin', type = 'application/octet-stream') {
  const f = new FormData();
  f.append('file', new Blob([bytes], { type }), filename);
  return f;
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]); // the CRC is not checked
}
/** A structurally complete PNG (signature, IHDR, an optional padding chunk, IEND) of `size` bytes or more. */
function makePng(size = 0) {
  const ihdr = chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]));
  const iend = chunk('IEND', Buffer.alloc(0));
  const fixed = PNG_SIGNATURE.length + ihdr.length + iend.length;
  const pad = size > fixed + 12 ? chunk('tEXt', Buffer.alloc(size - fixed - 12, 0x41)) : Buffer.alloc(0);
  return Buffer.concat([PNG_SIGNATURE, ihdr, pad, iend]);
}
/** A structurally complete JPEG: SOI, a frame header, a start of scan, scan bytes, EOI. */
function makeJpeg() {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos, Buffer.from([0x12, 0x34]), Buffer.from([0xff, 0xd9])]);
}
const PNG = makePng();
const upload = (bytes, filename, type) => api('PUT', `${base}/cover`, { token: ownerA.token, form: form(bytes, filename, type) });
const cover = () => api('GET', `/api/events/${A.event.id}/cover`, {});

// S7: refused files.
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
for (const [label, bytes, filename, type, want] of [
  ['SVG with a script', svg, 'cover.svg', 'image/svg+xml', 'unsupported_media_type'],
  ['SVG named .png with Content-Type image/png', svg, 'cover.png', 'image/png', 'unsupported_media_type'],
  ['HTML named .jpg', Buffer.from('<html><script>alert(1)</script></html>'), 'cover.jpg', 'image/jpeg', 'unsupported_media_type'],
  ['GIF magic bytes', Buffer.from('GIF89a\x01\x00\x01\x00'), 'cover.gif', 'image/gif', 'unsupported_media_type'],
  ['a PNG signature with one byte wrong', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0b]), Buffer.alloc(32)]), 'c.png', 'image/png', 'unsupported_media_type'],
  ['two bytes of a JPEG signature', Buffer.from([0xff, 0xd8]), 'c.jpg', 'image/jpeg', 'unsupported_media_type'],
  ['an empty file', Buffer.alloc(0), 'c.png', 'image/png', 'unsupported_media_type'],
]) {
  const res = await upload(bytes, filename, type);
  result('S7', res.status === 400 && res.body?.error?.code === want, `${label}: 400 ${want} (got ${code(res)})`);
}
const tooBig = makePng(5_242_880 + 1);
const big = await upload(tooBig, 'big.png', 'image/png');
result('S7', big.status === 413 && big.body?.error?.code === 'payload_too_large', `a PNG of 5 MB plus one byte: 413 payload_too_large (got ${code(big)})`);
const exact = await upload(makePng(5_242_880), 'max.png', 'image/png');
result('S7', exact.status === 200, `a PNG of exactly 5 MB is accepted (got ${code(exact)})`);

// First bytes only (D38): a signature followed by anything is accepted, and
// is served so that it can never run as a page.
const PNG_SIG = PNG.subarray(0, 8);
const JPEG_SIG = Buffer.from([0xff, 0xd8, 0xff]);
const tails = [
  ['HTML with a script', '<html><body><script>alert(document.domain)</script></body></html>'],
  ['a bare script', '<script>fetch("/api/me").then(r=>r.text()).then(alert)</script>'],
  ['SVG text with a script', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>'],
  ['an XHTML document', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>'],
];
function servedSafely(res, type) {
  const csp = res.headers.get('content-security-policy') ?? '';
  const sandboxed = /(^|;)\s*sandbox(\s*;|\s*$)/.test(csp) && !/allow-scripts|allow-same-origin/.test(csp);
  return {
    ok: res.status === 200 && res.headers.get('content-type') === type && res.headers.get('x-content-type-options') === 'nosniff' && sandboxed,
    text: `Content-Type ${res.headers.get('content-type')}, X-Content-Type-Options ${res.headers.get('x-content-type-options')}, CSP "${csp}"`,
  };
}
for (const [sigLabel, sig, type] of [['a PNG signature', PNG_SIG, 'image/png'], ['a JPEG signature', JPEG_SIG, 'image/jpeg']]) {
  for (const [tailLabel, tail] of tails) {
    const res = await upload(Buffer.concat([sig, Buffer.from(tail)]), 'cover.html', 'text/html');
    const got = await cover();
    const safe = servedSafely(got, type);
    result('S7', res.status === 200 && safe.ok, `${sigLabel} followed by ${tailLabel}: ${code(res)}, served with ${safe.text}`);
  }
}
for (const [label, bytes, type] of [
  ['a PNG cut off before IEND', makePng(2000).subarray(0, 1000), 'image/png'],
  ['a JPEG with no end marker', makeJpeg().subarray(0, 25), 'image/jpeg'],
  ['a PNG signature alone', PNG_SIG, 'image/png'],
  ['a JPEG signature alone', JPEG_SIG, 'image/jpeg'],
]) {
  const res = await upload(bytes, 'c.bin', 'application/octet-stream');
  const safe = servedSafely(await cover(), type);
  result('S7', res.status === 200 && safe.ok, `${label} is accepted by its first bytes (D38): ${code(res)}, served with ${safe.text}`);
}
// The served bytes are exactly the upload: nothing is rewritten into another type.
{
  const bytes = Buffer.concat([JPEG_SIG, Buffer.from('<script>alert(1)</script>')]);
  await upload(bytes, 'c.jpg', 'image/jpeg');
  const res = await fetch(`${BASE_URL}/api/events/${A.event.id}/cover`);
  const body = Buffer.from(await res.arrayBuffer());
  result('S7', body.equals(bytes) && !res.headers.get('content-type')?.includes('html'), `the cover is served byte for byte as ${res.headers.get('content-type')}, never as HTML`);
}

// A file that is two formats at once: a complete PNG followed by HTML.
const polyglot = Buffer.concat([PNG, Buffer.from('<html><body><script>alert(document.domain)</script></body></html>')]);
const poly = await upload(polyglot, 'x.html', 'text/html');
result('S7', poly.status === 200, `a complete PNG followed by HTML is stored as a PNG (got ${code(poly)})`);
let served = await cover();
result(
  'S7',
  served.status === 200 && served.headers.get('content-type') === 'image/png' && served.headers.get('x-content-type-options') === 'nosniff',
  `the served polyglot has Content-Type ${served.headers.get('content-type')} and X-Content-Type-Options ${served.headers.get('x-content-type-options')}`,
);
result('S7', servedSafely(served, 'image/png').ok, `the served polyglot has ${servedSafely(served, 'image/png').text}`);

// A complete JPEG followed by a complete PNG: the leading format decides.
const both = Buffer.concat([makeJpeg(), PNG]);
const bothRes = await upload(both, 'both.png', 'image/png');
served = await cover();
result('S7', bothRes.status === 200 && served.headers.get('content-type') === 'image/jpeg', `a JPEG then a PNG are served as image/jpeg (got ${code(bothRes)}, ${served.headers.get('content-type')})`);

// A path in the file name is ignored: the cover URL is the event's, nothing else changes.
for (const name of ['../../../../etc/passwd', '..\\..\\windows\\win.ini', '/api/events/other/cover', 'a\u0000.png']) {
  const res = await upload(PNG, name, 'image/png');
  result('S7', res.status === 200 && res.body?.cover_url === `/api/events/${A.event.id}/cover`, `file name ${JSON.stringify(name)}: stored as the event's cover only (got ${code(res)} ${res.body?.cover_url ?? ''})`);
}

// Multipart bodies that are broken.
const boundary = 'gatehouse-boundary';
const ct = `multipart/form-data; boundary=${boundary}`;
for (const [label, body, headers] of [
  ['a truncated multipart body', `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="c.png"\r\nContent-Type: image/png\r\n\r\n\x89PNG`, { 'content-type': ct }],
  ['no closing boundary line', `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="c.png"\r\n\r\nabc\r\n`, { 'content-type': ct }],
  ['a multipart type with no boundary', 'abc', { 'content-type': 'multipart/form-data' }],
  ['the file under another field name', `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="c.png"\r\n\r\nabc\r\n--${boundary}--\r\n`, { 'content-type': ct }],
  ['two file parts', `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n\r\n\x89PNG\r\n\x1a\n\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\n\r\nxyz\r\n--${boundary}--\r\n`, { 'content-type': ct }],
  ['a JSON body', '{"file":"x"}', { 'content-type': 'application/json' }],
]) {
  const res = await api('PUT', `${base}/cover`, { token: ownerA.token, rawBody: body, headers });
  result('S7', res.status === 400 && typeof res.body?.error?.code === 'string', `${label}: 400 (got ${code(res)})`);
}

// S8: formula cells and odd characters survive the round trip and come out safe.
const ttName = '=HYPERLINK("http://example.invalid","Click")';
const tt = await api('POST', `${base}/ticket-types`, { token: ownerA.token, body: { name: ttName, price_cents: 0, quantity: 100 } });
result('S8', tt.status === 201, `a ticket type named like a formula is created (got ${code(tt)})`);
const names = [
  '=1+2',
  '+SUM(A1:A2)',
  '-2+3',
  '@SUM(A1)',
  '\t=1+1',
  '\r=1+1',
  '=cmd|\' /C calc\'!A0',
  'Maeve "Mae" O\'Neil',
  'Line one\nline two',
  'Comma, Inc.',
  '  =leading spaces',
  '\uff1d1+1 full-width equals',
];
const quote = (s) => `"${s.replace(/"/g, '""')}"`;
const rows = names.map((n, i) => `${uniq(`f${i}`)}@example.org,${quote(n)},${quote(ttName)}`);
const csv = `\ufeffemail,name,ticket_type\r\n${rows.join('\r\n')}\r\n`;
const imp = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.from(csv), 'a.csv', 'text/csv') });
result('S8', imp.status === 200 && imp.body.imported === names.length, `import with a BOM, formula names, quotes and new lines: ${names.length} rows imported (got ${code(imp)} ${JSON.stringify(imp.body?.errors ?? '')})`);

// A minimal RFC 4180 reader, for checking the export.
function parseCsv(text) {
  const out = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); out.push(row); row = []; cell = ''; i += 1; } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out;
}
const exp = await api('GET', `${base}/attendees.csv`, { token: ownerA.token });
result('S8', exp.status === 200 && /^text\/csv/.test(exp.headers.get('content-type') ?? ''), `the export is text/csv (got ${exp.status} ${exp.headers.get('content-type')})`);
const table = parseCsv(exp.text);
const header = table[0].join(',');
// Addendum B part 3: the export gains a seat column after ticket_type (B14: in every export).
result('S8', header === 'ticket_id,email,name,ticket_type,seat,status,checked_in_at', `export header is ${header}`);
const risky = /^[=+\-@\t\r]/;
const unsafe = [];
for (const r of table.slice(1)) for (const c of r) if (risky.test(c)) unsafe.push(c);
result('S8', unsafe.length === 0, `no exported cell starts with = + - @ tab or CR (${unsafe.length} do${unsafe.length ? `: ${JSON.stringify(unsafe.slice(0, 3))}` : ''})`);
for (const n of names) {
  const found = table.some((r) => r[2] === n || r[2] === `'${n}`);
  result('S8', found, `name ${JSON.stringify(n)} comes back intact (or with a leading apostrophe)`);
}
const ttCells = table.slice(1).map((r) => r[3]).filter((c) => c.includes('HYPERLINK'));
result('S8', ttCells.length > 0 && ttCells.every((c) => c.startsWith("'")), `ticket type cells named like a formula start with an apostrophe (${ttCells.length})`);
const codeCol = table[0].includes('code');
result('S8', !codeCol, 'the export has no code column');

// S8: the limits.
const oneMbPlus = Buffer.alloc(1_048_577, 'a');
const lim1 = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.concat([Buffer.from('email,name,ticket_type\n'), oneMbPlus.subarray(23)]), 'big.csv', 'text/csv') });
result('S8', lim1.status === 413 && lim1.body?.error?.code === 'payload_too_large', `a CSV of 1 MB plus one byte: 413 payload_too_large (got ${code(lim1)})`);
const rows1001 = Array.from({ length: 1001 }, (_, i) => `r${i}@example.org,Owen Brennan,General Admission`).join('\n');
const lim2 = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.from(`email,name,ticket_type\n${rows1001}\n`), 'rows.csv', 'text/csv') });
result('S8', lim2.status === 413 && lim2.body?.error?.code === 'payload_too_large', `a CSV of 1,001 data rows: 413 payload_too_large (got ${code(lim2)})`);
const rows1000 = Array.from({ length: 1000 }, (_, i) => `r${i}@example.org,Owen Brennan,No Such Type`).join('\n');
const lim3 = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.from(`email,name,ticket_type\n${rows1000}\n`), 'rows.csv', 'text/csv') });
result('S8', lim3.status === 200 && lim3.body.errors.length === 1000, `a CSV of exactly 1,000 data rows is read (got ${code(lim3)}, ${lim3.body?.errors?.length} row errors)`);
const exactMb = Buffer.from(`email,name,ticket_type\n${'x'.repeat(1_048_576 - 23)}`);
const lim4 = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(exactMb, 'mb.csv', 'text/csv') });
result('S8', lim4.status !== 413 && lim4.status < 500, `a CSV of exactly 1 MB is not refused as too large (got ${code(lim4)})`);
// An unclosed quote in the last row makes only that row an error (door decision G9).
const unclosed = await api('POST', `${base}/attendees/import`, {
  token: ownerA.token,
  form: form(Buffer.from(`email,name,ticket_type\n${uniq('ok')}@example.org,Owen Brennan,${ttName.replace(/"/g, '""').replace(/^/, '"')}"\nb@example.org,"Unclosed,General Admission\n`), 'u.csv', 'text/csv'),
});
result('S8', unclosed.status === 200 && unclosed.body.imported === 1 && unclosed.body.errors.length === 1 && unclosed.body.errors[0].row === 2,
  `an unclosed quote in the last row: 200, the row before imported, that row an error (got ${code(unclosed)} ${JSON.stringify(unclosed.body?.errors ?? '')})`);
const unclosedHeader = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.from('email,"name,ticket_type\na@example.org,x,y\n'), 'h.csv', 'text/csv') });
result('S8', unclosedHeader.status === 400, `an unclosed quote in the header: 400 (got ${code(unclosedHeader)})`);
for (const [label, text] of [
  ['invalid UTF-8', Buffer.concat([Buffer.from('email,name,ticket_type\na@example.org,'), Buffer.from([0xff, 0xfe]), Buffer.from(',General Admission\n')])],
  ['a NUL byte', 'email,name,ticket_type\na@example.org,Nul\u0000Name,General Admission\n'],
  ['no header row', 'a@example.org,Owen Brennan,General Admission\n'],
]) {
  const res = await api('POST', `${base}/attendees/import`, { token: ownerA.token, form: form(Buffer.from(text), 'x.csv', 'text/csv') });
  result('S8', res.status >= 400 && res.status < 500, `${label}: a 4xx (got ${code(res)})`);
}

console.log(`\n${passed} passed, ${failed} failed on ${BASE_URL}`);
process.exit(failed > 0 ? 1 : 0);
