// Regression: a body over the route's limit gets 413 payload_too_large, and a
// client that is still writing the rest of the body can read that answer.
// The server used to answer and close the socket at once, so a client still
// sending saw a write ECONNRESET or EPIPE instead of the 413 (fetch failed in
// tests/door/cover-upload.test.mjs under parallel load). Each round sends a
// cover, a CSV import and a JSON body over their limits, with and without a
// Content-Length, in large unpaced writes, while other requests run.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { api, BASE_URL } from '../helpers/api.mjs';
import { eventPath, setupDoor } from '../helpers/door.mjs';

const ROUNDS = 20;
const CHUNK = 256 * 1024;
const target = new URL(BASE_URL);
// The requests below carry a bearer token over a plain TCP socket, so they
// only ever go to a local http stack.
const LOCAL = target.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
const skip = LOCAL ? false : `runs only against a local http BASE_URL, not ${target.protocol}//${target.hostname}`;

function multipart(size) {
  const boundary = `----over${Date.now()}`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.png"\r\nContent-Type: image/png\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, Buffer.alloc(size, 0x61), tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

// Sends the whole body over a raw socket and reads the answer. Resolves with
// what the client saw: the status, the parsed body, and any socket error.
function send(method, path, token, { body, contentType }, { chunked = false, extra = 0, close = false, chunk = CHUNK } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(Number(target.port || 80), target.hostname);
    let raw = Buffer.alloc(0);
    let written = 0;
    let error = null;
    let finished = false;
    let closed = false;
    const done = () => {
      if (finished) return;
      finished = true;
      const text = raw.toString('latin1');
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);
      let parsed = null;
      try { parsed = JSON.parse(text.slice(text.indexOf('\r\n\r\n') + 4)); } catch { parsed = null; }
      socket.destroy();
      resolve({ status, body: parsed, error, written, closed, complete: written === total });
    };
    socket.on('data', (d) => { raw = Buffer.concat([raw, d]); });
    socket.on('error', (err) => { error = `${err.syscall ?? ''} ${err.code ?? err.message}`.trim(); });
    socket.on('close', () => { closed = true; done(); });
    const headers = [
      `${method} ${path} HTTP/1.1`,
      `Host: ${target.host}`,
      ...(token ? [`Authorization: Bearer ${token}`] : []),
      `Content-Type: ${contentType}`,
      chunked ? 'Transfer-Encoding: chunked' : `Content-Length: ${body.length + extra}`,
      ...(close ? ['Connection: close'] : []),
    ];
    const pieces = [Buffer.from(`${headers.join('\r\n')}\r\n\r\n`)];
    const all = extra > 0 ? Buffer.concat([body, Buffer.alloc(extra, 0x61)]) : body;
    for (let off = 0; off < all.length; off += chunk) {
      const piece = all.subarray(off, off + chunk);
      pieces.push(chunked ? Buffer.concat([Buffer.from(`${piece.length.toString(16)}\r\n`), piece, Buffer.from('\r\n')]) : piece);
    }
    if (chunked) pieces.push(Buffer.from('0\r\n\r\n'));
    const total = pieces.reduce((n, p) => n + p.length, 0);
    const next = (i) => {
      if (i === pieces.length) {
        // Everything is written: wait for the full answer, then stop.
        const check = setInterval(() => {
          const text = raw.toString('latin1');
          const end = text.indexOf('\r\n\r\n');
          const length = Number(/content-length: (\d+)/i.exec(text)?.[1] ?? -1);
          if (closed || (end >= 0 && length >= 0 && raw.length >= end + 4 + length)) {
            clearInterval(check);
            done();
          }
        }, 5);
        return;
      }
      if (socket.destroyed) return;
      socket.write(pieces[i], (err) => {
        if (err) return;
        written += pieces[i].length;
        // A short pause between writes, as a client on a real network has.
        setTimeout(() => next(i + 1), 2);
      });
    };
    next(0);
  });
}

let ctx;
before(async () => {
  if (!skip) ctx = await setupDoor();
});

test('an oversized upload or JSON body is answered 413 to a client still sending it, 20 rounds under load', { skip }, async () => {
  const cover = `${eventPath(ctx.org.id, ctx.event.id)}/cover`;
  const csv = `${eventPath(ctx.org.id, ctx.event.id)}/attendees/import`;
  const event = eventPath(ctx.org.id, ctx.event.id);
  const bigCover = multipart(6_000_000);
  const bigCsv = multipart(2_000_000);
  const bigJson = { body: Buffer.from(JSON.stringify({ title: 'x'.repeat(2_000_000) })), contentType: 'application/json' };
  const failures = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const busy = Array.from({ length: 6 }, () => api('GET', event, { token: ctx.owner.token }));
    const cases = [
      ['cover with Content-Length', send('PUT', cover, ctx.owner.token, bigCover)],
      ['cover, chunked', send('PUT', cover, ctx.owner.token, bigCover, { chunked: true })],
      ['CSV with Content-Length', send('POST', csv, ctx.owner.token, bigCsv)],
      ['CSV, chunked', send('POST', csv, ctx.owner.token, bigCsv, { chunked: true })],
      ['JSON with Content-Length', send('PATCH', event, ctx.owner.token, bigJson)],
      ['JSON, chunked', send('PATCH', event, ctx.owner.token, bigJson, { chunked: true })],
    ];
    const seen = await Promise.all(cases.map(([, p]) => p));
    await Promise.all(busy);
    cases.forEach(([label], i) => {
      const r = seen[i];
      if (r.error || !r.complete || r.status !== 413 || r.body?.error?.code !== 'payload_too_large') {
        failures.push(`round ${round} ${label}: status ${r.status} code ${r.body?.error?.code} error ${r.error}, connection closed after ${r.written} bytes written`);
      }
    });
  }
  assert.deepEqual(failures, [], `${failures.length} of ${ROUNDS * 6} oversized requests did not get a readable 413`);
});

test('a client that keeps sending after the 413 is cut off: at most 16 MiB more is read', { skip }, async () => {
  const cover = `${eventPath(ctx.org.id, ctx.event.id)}/cover`;
  const r = await send('PUT', cover, ctx.owner.token, multipart(6_000_000), { extra: 40 * 1024 * 1024 });
  assert.equal(r.status, 413, `status ${r.status}, error ${r.error}`);
  assert.equal(r.body?.error?.code, 'payload_too_large');
  assert.ok(r.closed, 'the server closed the connection');
  assert.ok(r.written < 30 * 1024 * 1024, `the server read ${r.written} bytes before closing`);
});

test('a client that sent Connection: close reads the 413 while it sends a body just over the limit slowly', { skip }, async () => {
  const event = eventPath(ctx.org.id, ctx.event.id);
  const json = Buffer.from(JSON.stringify({ title: 'x'.repeat(1_048_577 - 12) }));
  assert.equal(json.length, 1_048_577);
  const failures = [];
  for (let round = 1; round <= 5; round += 1) {
    const r = await send('PATCH', event, ctx.owner.token, { body: json, contentType: 'application/json' }, { close: true, chunk: 16 * 1024 });
    if (r.error || !r.complete || r.status !== 413 || r.body?.error?.code !== 'payload_too_large') {
      failures.push(`round ${round}: status ${r.status} code ${r.body?.error?.code} error ${r.error}, connection closed after ${r.written} bytes written`);
    }
    assert.ok(r.closed, 'the server closes the connection the client asked to close');
  }
  assert.deepEqual(failures, []);
});

test('a large body sent without a token: the 401 is readable and at most 16 MiB more is read, fast and slow', { skip }, async () => {
  const event = eventPath(ctx.org.id, ctx.event.id);
  const body = { body: Buffer.alloc(64 * 1024, 0x61), contentType: 'application/json' };
  for (const chunk of [256 * 1024, 16 * 1024]) {
    const r = await send('PATCH', event, null, body, { extra: 48 * 1024 * 1024, chunk });
    assert.equal(r.status, 401, `chunk ${chunk}: status ${r.status}, error ${r.error}`);
    assert.equal(r.body?.error?.code, 'unauthenticated');
    assert.ok(r.closed, `chunk ${chunk}: the server closed the connection`);
    assert.ok(r.written < 30 * 1024 * 1024, `chunk ${chunk}: the server read ${r.written} bytes before closing`);
  }
});
