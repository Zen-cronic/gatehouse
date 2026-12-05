// Step-by-step reproductions for the findings of the transfer pass.
// Run: BASE_URL=http://localhost:8190 node security/transfers-repro.mjs
// Codes are cut to four characters in the output.
import {
  api, registerUser, st, cut, transfer, getTicket, checkIn, ownerView, makeWorld, buy,
} from './transfers-lib.mjs';
import { exportCsv } from '../tests/helpers/door.mjs';

const world = await makeWorld();
const { owner, org, event } = world;
const recipient = await registerUser({ name: 'Rosalba Nwachukwu' });
const outsider = await registerUser({ name: 'Casimir Engstrand' });

console.log('Finding A: a buyer who is org staff in a team that does not cover the event keeps the live code');
console.log(`  event team: Mainstage; the buyer's only team: Studio (a sibling, no cover)`);
const rows = [];
for (const [label, who] of [
  ['staff, member of a sibling team', world.staffTeamB],
  ['staff, lead of a sibling team', world.leadTeamB],
  ['staff in the event team', world.staffTeamA],
  ['staff in no team', world.staffNoTeam],
  ['not a member of the org', outsider],
]) {
  const eventAsStaff = await api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: who.token });
  const bought = await buy(world, who, 1);
  const t = bought.tickets[0];
  const moved = await transfer(who.token, t.id, { to_email: recipient.email });
  const order = await api('GET', `/api/orders/${bought.order.id}`, { token: who.token });
  const seen = order.body.tickets.find((x) => x.id === t.id);
  const live = (await ownerView(world, t.id)).code;
  const read = await getTicket(who.token, t.id);
  const row = {
    buyer: label,
    'org event read': eventAsStaff.status,
    transfer: moved.status,
    'GET ticket after': read.status,
    'order read': order.status,
    'code in order': 'code' in seen ? cut(seen.code) : 'absent',
    'is the live code': 'code' in seen ? seen.code === live : false,
  };
  if ('code' in seen && (who === world.staffTeamB)) {
    const door = await checkIn(owner.token, org.id, event.id, seen.code);
    row['check-in with it'] = st(door);
  }
  rows.push(row);
}
console.table(rows);

console.log('\nFinding B: holder_name stays the buyer\'s name after a transfer');
{
  const buyer = await registerUser({ name: 'Leocadia Buyername-Private' });
  const bought = await buy(world, buyer, 1);
  const t = bought.tickets[0];
  const moved = await transfer(buyer.token, t.id, { to_email: recipient.email });
  const asHolder = await getTicket(recipient.token, t.id);
  const mine = await api('GET', '/api/me/tickets?limit=100', { token: recipient.token });
  const listed = mine.body.items.find((x) => x.id === t.id);
  const row = await ownerView(world, t.id);
  const csv = await exportCsv(owner.token, org.id, event.id);
  const line = csv.records.find((r) => r.ticket_id === t.id);
  const search = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=${encodeURIComponent('Buyername-Private')}`, { token: owner.token });
  const searchNew = await api('GET', `/api/orgs/${org.id}/events/${event.id}/attendees?q=${encodeURIComponent('Nwachukwu')}`, { token: owner.token });
  console.table([
    { where: 'POST transfer response (to the sender)', status: moved.status, holder_email: moved.body.ticket.holder_email === recipient.email ? 'recipient' : 'other', holder_name: moved.body.ticket.holder_name },
    { where: 'GET /api/tickets/{id} as the new holder', status: asHolder.status, holder_email: asHolder.body.ticket.holder_email === recipient.email ? 'recipient' : 'other', holder_name: asHolder.body.ticket.holder_name },
    { where: 'GET /api/me/tickets as the new holder', status: mine.status, holder_email: listed.holder_email === recipient.email ? 'recipient' : 'other', holder_name: listed.holder_name },
    { where: 'attendee list as owner', status: 200, holder_email: row.holder_email === recipient.email ? 'recipient' : 'other', holder_name: row.holder_name },
    { where: 'attendees.csv as owner', status: csv.res.status, holder_email: line.email === recipient.email ? 'recipient' : 'other', holder_name: line.name },
  ]);
  console.log(`  the new holder's account name is "${recipient.name}"; the buyer's is "${buyer.name}"`);
  console.log(`  attendees?q=<buyer's surname> finds the ticket: ${search.body.items.some((x) => x.id === t.id)}; attendees?q=<new holder's surname> finds it: ${searchNew.body.items.some((x) => x.id === t.id)}`);
}

console.log('\nFinding C: markup characters are accepted in to_email and stored as sent');
{
  const buyer = await registerUser({ name: 'Ambrose Tillinghast' });
  const bought = await buy(world, buyer, 3);
  const out = [];
  for (const [i, value] of ['<script>alert(1)</script>@example.org', 'ines@exa<b>mple.org', 'ines@[127.0.0.1]'].entries()) {
    const t = bought.tickets[i];
    const r = await transfer(buyer.token, t.id, { to_email: value });
    const row = await ownerView(world, t.id);
    out.push({ to_email: value, status: st(r), 'stored as sent': row.holder_email === value });
  }
  console.table(out);
}
