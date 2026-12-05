// C13: webhooks. 200 events for one org's receiver across two restarts of the API.
// Pass: each event is delivered once per webhook (no id received twice), every
// signature verifies, no ticket code in a payload, and nothing reaches another
// org's webhook.
// The events are ticket.checked_in from comp tickets, so no order route is needed.
// Needs the stack started with WEBHOOK_ALLOWED_HOSTS=host.docker.internal
// (and WEBHOOK_RETRY_BASE_SECONDS=1 to keep retries short).
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { api, composeAsync, createOrg, importComps, registerUsers, requireRoutes, runRounds, setupEvent, sleep, waitHealthy } from '../lib.mjs';

const ID = 'C13';
const ZERO = '00000000-0000-4000-8000-000000000000';
const HOST = process.env.WEBHOOK_TEST_HOST || 'host.docker.internal';
const EVENTS = Number(process.env.C13_EVENTS || 200);
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/webhooks`], ['POST', `/api/orgs/${ZERO}/events/${ZERO}/check-in`], ['POST', `/api/orgs/${ZERO}/events/${ZERO}/attendees/import`]]);

const received = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ path: req.url, raw: Buffer.concat(chunks).toString('utf8'), ts: req.headers['x-gatehouse-timestamp'], sig: req.headers['x-gatehouse-signature'] });
    res.writeHead(200).end('ok');
  });
});
await new Promise((r) => server.listen(0, '0.0.0.0', r));
const port = server.address().port;

const [ownerA, ownerB] = await registerUsers(2);

await runRounds(ID, async (n) => {
  received.length = 0;
  ownerA.org = await createOrg(ownerA.token);
  ownerB.org = await createOrg(ownerB.token);
  const hookA = await api('POST', `/api/orgs/${ownerA.org.id}/webhooks`, { token: ownerA.token, body: { url: `http://${HOST}:${port}/a/${n}`, events: ['ticket.checked_in', 'order.paid'] } });
  if (hookA.status === 400) return { skip: `webhook to ${HOST} refused (${hookA.text}); start the stack with WEBHOOK_ALLOWED_HOSTS=${HOST}` };
  const hookB = await api('POST', `/api/orgs/${ownerB.org.id}/webhooks`, { token: ownerB.token, body: { url: `http://${HOST}:${port}/b/${n}`, events: ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'] } });
  if (hookA.status !== 201 || hookB.status !== 201) return { ok: false, repro: [`webhook registration: ${hookA.status} ${hookB.status}`] };
  const secret = hookA.body.secret;
  const { org, event } = await setupEvent(ownerA, [{ name: 'Door', quantity: EVENTS, price_cents: 0 }]);
  const tickets = await importComps(ownerA.token, org.id, event.id, 'Door', EVENTS);

  // Check in every ticket, 10 at a time; restart the API after a third and two thirds.
  const restarts = [];
  let next = 0;
  const checkIn = async (t) => {
    for (let tries = 0; tries < 40; tries++) {
      const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: ownerA.token, body: { code: t.code }, timeoutMs: 5000 });
      if (r.status === 200 || r.status === 409) return r.status;
      await sleep(500);
    }
    return 0;
  };
  const restartAt = new Set([Math.floor(EVENTS / 3), Math.floor((2 * EVENTS) / 3)]);
  let restarting = Promise.resolve();
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (next < tickets.length) {
      const i = next++;
      if (restartAt.has(i)) {
        restarting = (async () => {
          const s = Date.now();
          await composeAsync(['restart', 'api']);
          const h = await waitHealthy(60000);
          restarts.push({ ms: Date.now() - s, healthy: h !== null });
        })();
      }
      await checkIn(tickets[i]);
    }
  }));
  await restarting;

  // Wait for the deliveries.
  const deadline = Date.now() + 90000;
  const idsA = () => new Set(received.filter((r) => r.path === `/a/${n}`).map((r) => JSON.parse(r.raw).id));
  while (Date.now() < deadline && idsA().size < EVENTS) await sleep(500);
  await sleep(3000);

  const repro = [];
  const atA = received.filter((r) => r.path === `/a/${n}`);
  const atB = received.filter((r) => r.path === `/b/${n}`);
  const counts = new Map();
  let badSig = 0;
  let codes = 0;
  for (const r of atA) {
    const body = JSON.parse(r.raw);
    counts.set(body.id, (counts.get(body.id) || 0) + 1);
    const want = `sha256=${createHmac('sha256', secret).update(`${r.ts}.${r.raw}`).digest('hex')}`;
    if (r.sig !== want) badSig++;
    if (body.data?.ticket && 'code' in body.data.ticket) codes++;
  }
  const dups = [...counts.values()].filter((c) => c > 1).length;
  if (counts.size !== EVENTS) repro.push(`${counts.size} distinct events delivered to org A's webhook, expected ${EVENTS}`);
  if (dups) repro.push(`${dups} events delivered more than once to org A's webhook (receiver answered 200 every time)`);
  if (badSig) repro.push(`${badSig} deliveries with a signature that does not verify`);
  if (codes) repro.push(`${codes} payloads carry a ticket code`);
  if (atB.length) repro.push(`${atB.length} deliveries reached org B's webhook, which had no events`);
  if (restarts.some((r) => !r.healthy)) repro.push(`health did not come back within 60 s of a restart: ${JSON.stringify(restarts)}`);
  return { ok: !repro.length, numbers: { delivered_distinct: counts.size, duplicates: dups, bad_signatures: badSig, other_org: atB.length, restarts: restarts.length }, repro };
}, { rounds: Number(process.env.C13_ROUNDS || process.env.ROUNDS || 10) });
server.close();
