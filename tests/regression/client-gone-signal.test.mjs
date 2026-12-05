// Regression: the signal a handler gets for "the client has gone away" is
// already aborted when the client left before the handler started (while
// the token, the path or the body was read). Before, the signal was only
// set by a `close` that came later, so a dead export kept its slot and read
// every page. Unit-style: the pipeline builds the signal with this one
// function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { clientGoneSignal } from '../../src/http/client-signal.ts';

async function withServer(onRequest, run) {
  const server = http.createServer(onRequest);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(server.address().port);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function send(port) {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('error', () => undefined);
  socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
  return socket;
}

test('a client that left before the signal is made: aborted at once', async () => {
  let signal;
  const made = Promise.withResolvers();
  await withServer(
    async (req, res) => {
      // The gate's work: the client leaves while it runs.
      await once(req.socket, 'close');
      await sleep(20);
      signal = clientGoneSignal(res);
      made.resolve();
    },
    async (port) => {
      const socket = send(port);
      await sleep(50);
      socket.destroy();
      await made.promise;
      assert.equal(signal.aborted, true);
    },
  );
});

test('a client that is still there: not aborted, then aborted when it leaves', async () => {
  let signal;
  const made = Promise.withResolvers();
  await withServer(
    (req, res) => {
      signal = clientGoneSignal(res);
      made.resolve();
    },
    async (port) => {
      const socket = send(port);
      await made.promise;
      assert.equal(signal.aborted, false);
      socket.destroy();
      await once(signal, 'abort');
      assert.equal(signal.aborted, true);
    },
  );
});

test('a response that was sent in full does not abort the signal', async () => {
  let signal;
  await withServer(
    (req, res) => {
      signal = clientGoneSignal(res);
      res.end('done');
    },
    async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: 'close' } });
      assert.equal(await res.text(), 'done');
      await sleep(50);
      assert.equal(signal.aborted, false);
    },
  );
});
