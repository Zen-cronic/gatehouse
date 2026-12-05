// Shared pieces for the ticket-transfer security probes (Addendum B, part 4).
// Black-box: everything goes through the HTTP API at BASE_URL.
// Nothing here prints a full ticket code, token or webhook secret.
import { api, uniq } from '../tests/helpers/api.mjs';
import {
  registerUser, createOrg, addMember, createEvent, createTicketType, publishEvent, buyTickets,
} from '../tests/helpers/fixtures.mjs';
import { createTeam, mustAddTeamMember } from '../tests/helpers/teams.mjs';

export { api, uniq, registerUser, buyTickets };

// A ticket code cut down to something safe to print.
export const cut = (code) => (typeof code === 'string' ? `${code.slice(0, 4)}…(len ${code.length})` : String(code));

const results = [];

export function record(id, ok, label, evidence = '') {
  const verdict = ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL';
  results.push({ id, verdict, label, evidence });
  console.log(`${verdict.padEnd(4)} ${id.padEnd(8)} ${label}${evidence ? ` | ${evidence}` : ''}`);
  return ok;
}

export function summary(name) {
  const count = (v) => results.filter((r) => r.verdict === v).length;
  console.log(`\n${name}: ${count('PASS')} pass, ${count('FAIL')} fail, ${count('INFO')} info`);
  for (const r of results.filter((x) => x.verdict === 'FAIL')) console.log(`  FAIL ${r.id} ${r.label} | ${r.evidence}`);
  // A failed check fails the run, so an automated run sees the regression.
  if (count('FAIL') > 0) process.exitCode = 1;
  return results;
}

// Status plus error code, for evidence lines.
export function st(res) {
  const code = res?.body?.error?.code;
  return code ? `${res.status} ${code}` : `${res.status}`;
}

export const transfer = (token, ticketId, body) => api('POST', `/api/tickets/${ticketId}/transfer`, { token, body });
export const getTicket = (token, ticketId) => api('GET', `/api/tickets/${ticketId}`, { token });
export const checkIn = (token, orgId, eventId, code) =>
  api('POST', `/api/orgs/${orgId}/events/${eventId}/check-in`, { token, body: { code } });

// Every attendee row of an event, as an org member sees it.
export async function attendees(token, orgId, eventId) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page += 1) {
    const res = await api('GET', `/api/orgs/${orgId}/events/${eventId}/attendees?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    if (res.status !== 200) throw new Error(`attendees failed: ${st(res)}`);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return items;
  }
  throw new Error('the attendee list never ended');
}

// The ticket as the org owner sees it in the attendee list (current holder, code, count).
export async function ownerView(world, ticketId) {
  const rows = await attendees(world.owner.token, world.org.id, world.event.id);
  return rows.find((r) => r.id === ticketId) ?? null;
}

// True when `value` holds a property named `code` at any depth, other than an error code.
export function hasTicketCodeKey(value, underError = false) {
  if (Array.isArray(value)) return value.some((v) => hasTicketCodeKey(v, underError));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => {
      if (k === 'code' && !underError) return true;
      return hasTicketCodeKey(v, k === 'error');
    });
  }
  return false;
}

// An org with two sibling teams, an event on the first team, and every role
// the access scenarios need. All names are made up for this pass.
export async function makeWorld({ quantity = 200, price_cents = 1800, teams = true } = {}) {
  const tag = uniq('xfer');
  const owner = await registerUser({ name: 'Wilhelmina Oyelaran' });
  const org = await createOrg(owner.token, { name: `Tidewater Playhouse ${tag}` });
  const world = { tag, owner, org };

  const member = async (role, name) => {
    const u = await registerUser({ name });
    const res = await addMember(owner.token, org.id, u.email, role);
    if (res.status !== 201) throw new Error(`addMember failed: ${st(res)}`);
    return u;
  };

  let teamA = null;
  if (teams) {
    teamA = await createTeam(owner.token, org.id, `Mainstage ${tag}`);
    const teamB = await createTeam(owner.token, org.id, `Studio ${tag}`);
    world.teamA = teamA;
    world.teamB = teamB;
    world.owner2 = await member('owner', 'Cornelius Abernathy-Vuong');
    world.staffNoTeam = await member('staff', 'Philippa Okwuosa');
    world.staffTeamA = await member('staff', 'Benedikt Solheim');
    world.staffTeamB = await member('staff', 'Marguerite Tanaka-Ruiz');
    world.leadTeamB = await member('staff', 'Anselm Kowalczyk');
    await mustAddTeamMember(owner.token, org.id, teamA.id, world.staffTeamA.user.id, 'member');
    await mustAddTeamMember(owner.token, org.id, teamB.id, world.staffTeamB.user.id, 'member');
    await mustAddTeamMember(owner.token, org.id, teamB.id, world.leadTeamB.user.id, 'lead');
  }

  const overrides = { title: `Lanternlight Recital ${tag}` };
  if (teamA) overrides.team_id = teamA.id;
  const draft = await createEvent(owner.token, org.id, overrides);
  world.ticketType = await createTicketType(owner.token, org.id, draft.id, { quantity, price_cents, max_per_order: 50 });
  world.event = await publishEvent(owner.token, org.id, draft.id);
  return world;
}

// A second, unrelated org with its own owner.
export async function makeOtherOrg() {
  const owner = await registerUser({ name: 'Ludovica Brandvold' });
  const org = await createOrg(owner.token, { name: `Saltmarsh Arena ${uniq('oth')}` });
  return { owner, org };
}

// Buys `n` tickets for `buyer` in one paid order.
export async function buy(world, buyer, n = 1) {
  return buyTickets(buyer.token, world.event.id, world.ticketType.id, n);
}

// Transfers and throws when it does not succeed (setup steps only).
export async function mustTransfer(holder, ticketId, toEmail) {
  const res = await transfer(holder.token, ticketId, { to_email: toEmail });
  if (res.status !== 200) throw new Error(`setup transfer failed: ${st(res)}`);
  return res.body.ticket;
}

// Runs n requests at once.
export const together = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

export function tally(list) {
  const out = {};
  for (const r of list) out[st(r)] = (out[st(r)] || 0) + 1;
  return out;
}
