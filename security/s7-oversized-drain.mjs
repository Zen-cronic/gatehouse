// S7 addendum (round 3): a body over the limit is answered 413 and the rest
// is read and thrown away, up to 16 MiB more or 10 seconds (src/http/app.ts,
// drainRefusedBody). Checks that this cannot be used to hold connections or
// memory, with at most 20 clients:
//   1. 20 slow senders (2 MiB, then 1 KiB every 200 ms) each read the 413,
//      and the server closes each socket within about 10 s;
//   2. 20 fast senders of 40 MiB each are cut after about 16 MiB;
//   3. 20 chunked senders that never end are cut the same way;
//   4. while 1 to 3 run, the health route and an authenticated read answer;
//   5. the API container's memory comes back near where it started.
// Latency is not reported: the machine is shared. Raw sockets, Node 24.
//
//   node security/s7-oversized-drain.mjs     # BASE_URL defaults to http://localhost:8187

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';

const BASE = new URL(process.env.BASE_URL ?? 'http://localhost:8187');
const CONTAINER = process.env.API_CONTAINER ?? 'gatehouse-security-api-1';
const MiB = 1024 * 1024;
let pass = 0; let fail = 0;
const ok = (c, t) => { (c ? pass++ : fail++); console.log(`${c ? 'PASS' : 'FAIL'} S7 ${t}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function memMiB() {
  try {
    const out = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', CONTAINER], { encoding: 'utf8' });
    const m = out.match(/([\d.]+)\s*(KiB|MiB|GiB)/);
    const f = { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2]];
    return Number(m[1]) * f;
  } catch { return null; }
}

/** One raw upload. mode: slow | fast | chunked. Resolves { status, sent, closedAfterMs, closedBy }. */
function upload(mode, token) {
  return new Promise((resolve) => {
    const sock = net.connect(Number(BASE.port), BASE.hostname);
    const started = Date.now();
    let sent = 0; let head = ''; let status = null; let done = false; let timer = null;
    const total = 40 * MiB;
    const finish = (closedBy) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      sock.destroy();
      resolve({ status, sent, closedAfterMs: Date.now() - started, closedBy });
    };
    sock.on('data', (d) => {
      head += d.toString('latin1');
      const m = head.match(/^HTTP\/1\.1 (\d{3})/);
      if (m) status = Number(m[1]);
    });
    sock.on('close', () => finish('server'));
    sock.on('error', () => finish('server'));
    setTimeout(() => finish('client-timeout'), 30_000);
    sock.on('connect', () => {
      const headers = [`POST /api/orgs HTTP/1.1`, `Host: ${BASE.host}`, 'Content-Type: application/json'];
      if (token) headers.push(`Authorization: Bearer ${token}`);
      headers.push(mode === 'chunked' ? 'Transfer-Encoding: chunked' : `Content-Length: ${total}`);
      sock.write(`${headers.join('\r\n')}\r\n\r\n`);
      const block = Buffer.alloc(64 * 1024, 0x61);
      const writeBlock = (b) => {
        if (mode === 'chunked') sock.write(`${b.length.toString(16)}\r\n`);
        sock.write(b);
        if (mode === 'chunked') sock.write('\r\n');
        sent += b.length;
      };
      if (mode === 'slow') {
        for (let i = 0; i < 32; i += 1) writeBlock(block);
        timer = setInterval(() => { if (!sock.destroyed) writeBlock(Buffer.alloc(1024, 0x61)); }, 200);
      } else {
        const pump = () => {
          while (!sock.destroyed && sent < total) {
            writeBlock(block);
            if (sock.writableLength > 4 * MiB) { sock.once('drain', pump); return; }
          }
        };
        pump();
      }
    });
  });
}

async function probe(token) {
  const ctl = (path, t) => fetch(new URL(path, BASE), { headers: t ? { authorization: `Bearer ${t}` } : {}, signal: AbortSignal.timeout(15_000) }).then((r) => r.status).catch(() => 0);
  return Promise.all([ctl('/api/health'), ctl('/api/me', token)]);
}

const reg = await fetch(new URL('/api/auth/register', BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `drain-${randomBytes(4).toString('hex')}@example.org`, password: `pw-${randomBytes(10).toString('hex')}`, name: 'Ingeborg Salazar' }) });
const token = (await reg.json()).token;

const mem0 = memMiB();
let peak = mem0 ?? 0;
for (const [mode, n, auth] of [['slow', 18, true], ['fast', 18, true], ['chunked', 18, true], ['fast', 18, false]]) {
  const runs = Array.from({ length: n }, () => upload(mode, auth ? token : null));
  await sleep(1500);
  const [health, me] = await probe(token);
  const m = memMiB();
  if (m) peak = Math.max(peak, m);
  const res = await Promise.all(runs);
  const statuses = [...new Set(res.map((x) => x.status))];
  const byServer = res.filter((x) => x.closedBy === 'server').length;
  const maxSent = Math.max(...res.map((x) => x.sent)) / MiB;
  const maxOpen = Math.max(...res.map((x) => x.closedAfterMs));
  const label = `${mode}${auth ? '' : ' without a token'}`;
  if (auth) {
    ok(statuses.length === 1 && statuses[0] === 413, `${label}: ${n} uploads of 40 MiB all read the answer 413 (got ${statuses.join(',')})`);
    ok(byServer === n && maxOpen < 13_000, `${label}: the server closed all ${n} connections, the longest within 13 s (${byServer} closed by the server)`);
  } else {
    // 401 comes before the body is read (D1); Node then reads and drops the rest and keeps the connection, like any answered request.
    ok(statuses.length === 1 && statuses[0] === 401, `${label}: ${n} uploads all read 401 before the body (got ${statuses.join(',')})`);
    console.log(`INFO S7 ${label}: ${byServer} of ${n} connections closed by the server within 30 s (kept alive after the answer, as for any request)`);
  }
  // The client counts bytes the host accepted; Docker's port proxy buffers, so this is not what the API read.
  if (mode !== 'slow') console.log(`INFO S7 ${label}: up to ${maxSent.toFixed(1)} MiB accepted by the host before the close (includes the port proxy's buffers)`);
  ok(health === 200 && me === 200, `${label}: health and an authenticated read answered during the uploads (${health}, ${me})`);
}
await sleep(3000);
const mem1 = memMiB();
if (mem0 === null) console.log('NOTRUN S7 container memory: docker stats not readable');
else ok(mem1 - mem0 < 64, `API memory before ${mem0.toFixed(0)} MiB, peak sampled ${peak.toFixed(0)} MiB, after ${mem1.toFixed(0)} MiB (growth under 64 MiB)`);
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
