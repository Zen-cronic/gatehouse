// Reads the data back after load/transfers-perf-k6.mjs: the tickets checked in
// must equal the check-ins that answered 200, nothing may be void, and the
// holder and recipient must still list what the seed left them.
//   node load/transfers-perf-check.mjs /path/seed.json <check-ins that answered 200>
import './transfers-env.mjs';
import { readFileSync } from 'node:fs';
import { listAll } from './lib.mjs';

const seed = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ok200 = Number(process.argv[3]);
const tallyBy = (items, f) => items.reduce((o, t) => { const k = f(t); o[k] = (o[k] || 0) + 1; return o; }, {});
const door = await listAll(seed.owner, `/api/orgs/${seed.org_id}/events/${seed.door_event}/attendees`);
const floor = await listAll(seed.owner, `/api/orgs/${seed.org_id}/events/${seed.holder_event}/attendees`);
const held = await listAll(seed.holder, '/api/me/tickets');
const got = await listAll(seed.recipient, '/api/me/tickets');
const checkedIn = [...door, ...floor].filter((t) => t.status === 'checked_in').length;
const codes = new Set([...door, ...floor].map((t) => t.code));
const out = {
  door_by_status: tallyBy(door, (t) => t.status),
  floor_by_status: tallyBy(floor, (t) => t.status),
  floor_by_transfer_count: tallyBy(floor, (t) => t.transfer_count),
  checked_in: checkedIn,
  checkin_200_answers: ok200,
  checked_in_without_timestamp: [...door, ...floor].filter((t) => t.status === 'checked_in' && !t.checked_in_at).length,
  duplicate_codes: door.length + floor.length - codes.size,
  holder_lists: held.length,
  recipient_lists: got.length,
  recipient_lists_not_transferred: got.filter((t) => t.transfer_count !== 1).length,
  holder_lists_transferred: held.filter((t) => t.transfer_count !== 0).length,
};
const problems = [];
if (checkedIn !== ok200) problems.push(`tickets checked in ${checkedIn} != check-ins that answered 200 ${ok200}`);
if (out.checked_in_without_timestamp) problems.push('checked-in tickets without checked_in_at');
if (out.duplicate_codes) problems.push('duplicate codes');
if (held.length !== seed.counts.holder_tickets || got.length !== seed.counts.recipient_tickets) problems.push(`holder lists ${held.length} (expected ${seed.counts.holder_tickets}), recipient lists ${got.length} (expected ${seed.counts.recipient_tickets})`);
if (out.recipient_lists_not_transferred || out.holder_lists_transferred) problems.push('transfer_count does not match who holds the ticket');
console.log(JSON.stringify({ ...out, problems }, null, 1));
process.exit(problems.length ? 1 : 0);
