// R2 (reviewer scenario): the owner edits an event (PATCH of its description)
// every 200 ms while 40 clients check tickets in at the same event, for 30 s.
// Pass: the median PATCH answers in under 150 ms; no 5xx anywhere.
import { api, createOrg, importComps, percentile, registerUsers, requireRoutes, finish, setupEvent, sleep, tally } from '../lib.mjs';

const ID = 'R2';
const SECONDS = Number(process.env.R2_SECONDS || 30);
await requireRoutes(ID, [['POST', '/api/orgs/00000000-0000-4000-8000-000000000000/events/00000000-0000-4000-8000-000000000000/check-in']]);
const [owner] = await registerUsers(1);
owner.org = await createOrg(owner.token);
const { org, event } = await setupEvent(owner, [{ name: 'Door', quantity: 5000, price_cents: 0 }]);
let tickets = [];
for (let i = 0; i < 4; i++) tickets = await importComps(owner.token, org.id, event.id, 'Door', 1000);
console.log(`${tickets.length} comp tickets ready`);

let stop = false;
let next = 0;
const checkins = [];
const patches = [];
const clients = Array.from({ length: 40 }, async () => {
  while (!stop) {
    const t = tickets[next++ % tickets.length];
    checkins.push(await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: owner.token, body: { code: t.code } }));
  }
});
const editor = (async () => {
  const end = Date.now() + SECONDS * 1000;
  let k = 0;
  while (Date.now() < end) {
    const started = Date.now();
    patches.push(await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { description: `Doors open thirty minutes before the start. Update ${++k}.` } }));
    await sleep(Math.max(0, 200 - (Date.now() - started)));
  }
  stop = true;
})();
await Promise.all([editor, ...clients]);

const pms = patches.map((r) => r.ms);
const cms = checkins.map((r) => r.ms);
const median = percentile(pms, 50);
const repro = [];
if (median >= 150) repro.push(`median PATCH /api/orgs/${org.id}/events/${event.id} under 40 check-in clients: ${median} ms (p95 ${percentile(pms, 95)} ms, max ${Math.round(Math.max(...pms))} ms)`);
const bad = [...patches, ...checkins].filter((r) => r.status >= 500 || r.status === 0);
if (bad.length) repro.push(`${bad.length} 5xx, e.g. ${bad[0].method} ${bad[0].path} -> ${bad[0].status} ${bad[0].text.slice(0, 200)}`);
if (patches.some((r) => r.status !== 200)) repro.push(`PATCH answers: ${JSON.stringify(tally(patches))}`);
finish({
  id: ID,
  status: repro.length ? 'fail' : 'pass',
  rounds: 1,
  bad_rounds: repro.length ? 1 : 0,
  numbers: {
    patches: patches.length,
    patch_ms: { p50: median, p95: percentile(pms, 95), max: Math.round(Math.max(...pms)) },
    checkins: checkins.length,
    checkin_ms: { p50: percentile(cms, 50), p95: percentile(cms, 95) },
    checkin_responses: tally(checkins),
  },
  repro,
});
