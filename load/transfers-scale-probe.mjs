// Does latency follow data size? Measures check-in, the attendee list and
// GET /api/me/tickets against small and large data, first with one client and
// then with 50 at once (closed loop, SECONDS each, default 8). Uses the seed of
// load/transfers-perf-seed.mjs and adds 40 events of 100 comp tickets, one
// event of 5,000, and a holder of 60 tickets. Host-side Node client: compare
// the rows with each other, not with the k6 numbers.
//   node load/transfers-scale-probe.mjs /path/seed.json
import './transfers-env.mjs';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { api, createEvent, createTicketType, listAll, percentile, personName, publish, registerUsers, show } from './lib.mjs';

const seed = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const SECONDS = Number(process.env.SECONDS || 8);
const owner = { token: seed.owner };
const org = seed.org_id;

async function eventWith(n, holderEmail) {
  const ev = await createEvent(owner.token, org);
  await createTicketType(owner.token, org, ev.id, { name: 'Door', price_cents: 0, quantity: 1000000 });
  await publish(owner.token, org, ev.id);
  for (let done = 0; done < n; done += 1000) {
    const rows = Array.from({ length: Math.min(1000, n - done) }, (_, i) => {
      const name = personName(done + i);
      return `${holderEmail || `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${randomBytes(4).toString('hex')}@example.com`},${name},Door`;
    });
    const form = new FormData();
    form.append('file', new Blob([['email,name,ticket_type', ...rows].join('\n') + '\n'], { type: 'text/csv' }), 'guests.csv');
    const res = await api('POST', `/api/orgs/${org}/events/${ev.id}/attendees/import`, { token: owner.token, form, timeoutMs: 60000 });
    if (res.status !== 200) throw new Error(`import failed: ${show(res)}`);
  }
  return ev.id;
}
const validCodes = async (eventId) => (await listAll(owner.token, `/api/orgs/${org}/events/${eventId}/attendees`)).filter((t) => t.status === 'valid').map((t) => ({ event: eventId, code: t.code }));

const [small] = await registerUsers(1);
const smallEvents = [];
for (let i = 0; i < 40; i++) smallEvents.push(await eventWith(100, i === 0 ? null : null));
const smallHolderEvent = await eventWith(60, small.email);
const midEvent = await eventWith(5000);
const pools = {
  small: (await Promise.all(smallEvents.map(validCodes))).flat().sort(() => Math.random() - 0.5),
  mid: await validCodes(midEvent),
  big: (await validCodes(seed.door_event)).slice(5000),
};

async function run(name, clients, next) {
  const ms = [];
  const statuses = {};
  const until = Date.now() + (clients === 1 ? 2500 : SECONDS * 1000);
  await Promise.all(Array.from({ length: clients }, async () => {
    while (Date.now() < until) {
      const req = next();
      if (!req) return;
      const r = await api(req[0], req[1], req[2]);
      ms.push(r.ms);
      const k = r.status === 0 ? `no response (${r.text})` : String(r.status);
      statuses[k] = (statuses[k] || 0) + 1;
    }
  }));
  const row = { test: name, clients, requests: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95), max: Math.round(Math.max(...ms)), statuses };
  console.log(JSON.stringify(row));
  return row;
}
const checkin = (pool) => () => { const c = pool.pop(); return c && ['POST', `/api/orgs/${org}/events/${c.event}/check-in`, { token: owner.token, body: { code: c.code } }]; };
const get = (path, token) => () => ['GET', path, { token }];

for (const clients of [1, 50]) {
  await run('check-in, 40 events of 100 tickets', clients, checkin(pools.small));
  await run('check-in, one event of 5,000 tickets', clients, checkin(pools.mid));
  await run('check-in, one event of 80,000 tickets', clients, checkin(pools.big));
  await run('attendee list first page, event of 100 tickets', clients, get(`/api/orgs/${org}/events/${smallEvents[0]}/attendees`, owner.token));
  await run('attendee list first page, event of 5,000 tickets', clients, get(`/api/orgs/${org}/events/${midEvent}/attendees`, owner.token));
  await run('attendee list first page, event of 80,000 tickets', clients, get(`/api/orgs/${org}/events/${seed.door_event}/attendees`, owner.token));
  await run('GET /api/me/tickets first page, holder of 60 tickets', clients, get('/api/me/tickets', small.token));
  await run('GET /api/me/tickets first page, holder of 1,000 tickets', clients, get('/api/me/tickets', seed.recipient));
  await run('GET /api/me/tickets first page, holder of 4,000 tickets', clients, get('/api/me/tickets', seed.holder));
}
