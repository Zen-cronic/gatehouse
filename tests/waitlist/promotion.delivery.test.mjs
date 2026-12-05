// Waitlist and refunds: a refund that promotes someone fires one
// order.refunded and one waitlist.promoted; a replay of the refund fires
// nothing more. Runs only when WEBHOOK_TEST_HOST is set and the stack has
// WEBHOOK_ALLOWED_HOSTS pointing at it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { api, uniq } from '../helpers/api.mjs';
import { registerUser, buyTickets, setupPublishedEvent } from '../helpers/fixtures.mjs';
import { refund, joinWaitlist, ordersFor, eventually } from '../helpers/refunds.mjs';

const HOST = process.env.WEBHOOK_TEST_HOST;
const skip = !HOST && 'needs WEBHOOK_TEST_HOST';
const BASE = Number(process.env.WEBHOOK_RETRY_BASE_SECONDS || 2);

const received = [];
let server;

async function startReceiver() {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        received.push(JSON.parse(raw));
      } catch {
        received.push({ unparsed: raw });
      }
      res.writeHead(200).end('ok');
    });
  });
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  return server.address().port;
}

after(() => server?.close());

// Distinct deliveries of one type for this org's webhook (retries share an id).
const distinct = (type, pred) => {
  const ids = new Set();
  for (const d of received) if (d.type === type && pred(d)) ids.add(d.id);
  return ids.size;
};

test('R-WD1: a promoting refund fires one order.refunded and one waitlist.promoted; a replay fires nothing more', { skip }, async () => {
  const port = await startReceiver();
  const s = await setupPublishedEvent({ quantity: 1, price_cents: 2900 });
  const hook = await api('POST', `/api/orgs/${s.org.id}/webhooks`, {
    token: s.owner.token,
    body: { url: `http://${HOST}:${port}/hooks/${uniq('wd')}`, events: ['order.refunded', 'waitlist.promoted'] },
  });
  assert.equal(hook.status, 201, hook.text);

  const buyer = await registerUser();
  const bought = await buyTickets(buyer.token, s.event.id, s.ticketType.id, 1);
  const waiter = await registerUser();
  assert.equal((await joinWaitlist(waiter.token, s.event.id, s.ticketType.id)).status, 201);

  const key = uniq('refund');
  const first = await refund(s.owner.token, s.org.id, bought.order.id, [bought.tickets[0].id], { key });
  assert.equal(first.status, 201, first.text);
  const promoted = await eventually(async () => (await ordersFor(waiter.token, s.event.id, 'pending'))[0]);
  assert.ok(promoted, 'the person waiting was promoted');

  const isRefund = (d) => d.data?.order?.id === bought.order.id;
  const isPromotion = (d) => d.data?.order?.id === promoted.id;
  const both = await eventually(
    async () => distinct('order.refunded', isRefund) >= 1 && distinct('waitlist.promoted', isPromotion) >= 1,
    15000,
    200,
  );
  assert.ok(both, 'both webhooks arrived');

  const replay = await refund(s.owner.token, s.org.id, bought.order.id, [bought.tickets[0].id], { key });
  assert.equal(replay.status, 201, replay.text);
  // Wait longer than the first retry delay so a stray second delivery would show.
  await new Promise((r) => setTimeout(r, Math.max(3000, BASE * 1000 + 1500)));

  assert.equal(distinct('order.refunded', isRefund), 1, 'one order.refunded');
  assert.equal(distinct('waitlist.promoted', isPromotion), 1, 'one waitlist.promoted');
  assert.equal(distinct('waitlist.promoted', () => true), 1, 'nobody else was promoted');
});
