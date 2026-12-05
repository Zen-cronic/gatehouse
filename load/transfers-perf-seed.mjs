// Seeds the data for the transfer performance run (load/transfers-perf-k6.mjs)
// through the public API, and prints one line of JSON for k6's SEED variable.
//   - one holder with HOLDER_TICKETS tickets (default 5,000) on one event, who
//     then transfers TRANSFERRED of them (default 1,000) to one recipient
//   - a door event with DOOR_TICKETS comp tickets (default 80,000) that are
//     never transferred, for check-in
//   - a small event with 100 comp tickets, the size of the events the earlier
//     runs listed attendees on (control)
// Made-up names only; comp tickets come from the CSV import (free, no order).
//   node load/transfers-perf-seed.mjs /path/seed.json
import './transfers-env.mjs';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { api, BASE_URL, createEvent, createOrg, createTicketType, listAll, percentile, personName, publish, registerUsers, show } from './lib.mjs';

const HOLDER_TICKETS = Number(process.env.HOLDER_TICKETS || 5000);
const TRANSFERRED = Number(process.env.TRANSFERRED || 1000);
const DOOR_TICKETS = Number(process.env.DOOR_TICKETS || 80000);
const outPath = process.argv[2];
if (!outPath) { console.error('usage: node load/transfers-perf-seed.mjs <seed.json>'); process.exit(2); }

const [owner, holder, recipient] = await registerUsers(3);
const org = await createOrg(owner.token);

async function event(name) {
  const ev = await createEvent(owner.token, org.id);
  await createTicketType(owner.token, org.id, ev.id, { name, price_cents: 0, quantity: 1000000 });
  await publish(owner.token, org.id, ev.id);
  return ev;
}

async function importRows(ev, typeName, rows) {
  const form = new FormData();
  form.append('file', new Blob([['email,name,ticket_type', ...rows].join('\n') + '\n'], { type: 'text/csv' }), 'guests.csv');
  const res = await api('POST', `/api/orgs/${org.id}/events/${ev.id}/attendees/import`, { token: owner.token, form, timeoutMs: 60000 });
  if (res.status !== 200 || res.body.imported !== rows.length) throw new Error(`import failed: ${show(res)}`);
}

async function pool(n, jobs) {
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < jobs.length) await jobs[next++](); }));
}

const holderEvent = await event('Floor');
const doorEvent = await event('Door');
const smallEvent = await event('Lobby');
const started = Date.now();
await pool(2, Array.from({ length: HOLDER_TICKETS / 1000 }, () => () => importRows(holderEvent, 'Floor', Array.from({ length: 1000 }, () => `${holder.email},${holder.name},Floor`))));
await pool(4, Array.from({ length: DOOR_TICKETS / 1000 }, (_, b) => () => importRows(doorEvent, 'Door', Array.from({ length: 1000 }, (_, i) => {
  const name = personName(b * 1000 + i);
  return `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${randomBytes(4).toString('hex')}@example.com,${name},Door`;
}))));
await importRows(smallEvent, 'Lobby', Array.from({ length: 100 }, (_, i) => {
  const name = personName(i * 7);
  return `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${randomBytes(4).toString('hex')}@example.com,${name},Lobby`;
}));
console.error(`imported ${HOLDER_TICKETS} holder tickets and ${DOOR_TICKETS} door tickets in ${Date.now() - started} ms`);

const mine = await listAll(holder.token, '/api/me/tickets');
if (mine.length !== HOLDER_TICKETS) throw new Error(`the holder lists ${mine.length} tickets, expected ${HOLDER_TICKETS}`);
const toMove = mine.slice(0, TRANSFERRED);
const ms = [];
const bad = [];
await pool(10, toMove.map((t) => async () => {
  const res = await api('POST', `/api/tickets/${t.id}/transfer`, { token: holder.token, body: { to_email: recipient.email } });
  if (res.status === 200) ms.push(res.ms); else bad.push(show(res));
}));
const transfer = { requests: toMove.length, ok: ms.length, p50: percentile(ms, 50), p95: percentile(ms, 95), max: Math.round(Math.max(...ms)), failures: bad.slice(0, 5) };
console.error(`transfers at 10 at once: ${JSON.stringify(transfer)}`);

const seed = {
  base_url: BASE_URL,
  org_id: org.id,
  owner: owner.token,
  holder: holder.token,
  recipient: recipient.token,
  holder_event: holderEvent.id,
  door_event: doorEvent.id,
  small_event: smallEvent.id,
  counts: { holder_tickets: HOLDER_TICKETS - ms.length, recipient_tickets: ms.length, door_tickets: DOOR_TICKETS },
  seed_transfer: transfer,
};
// The file holds the three bearer tokens; keep it outside the repo. Print only ids and counts.
writeFileSync(outPath, JSON.stringify(seed), { mode: 0o600 });
const { owner: _o, holder: _h, recipient: _r, ...shown } = seed;
console.log(JSON.stringify({ ...shown, tokens: `written to ${outPath}, not printed` }));
