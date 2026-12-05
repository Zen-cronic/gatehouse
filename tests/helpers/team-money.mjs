// Helpers for the team-access tests on org orders, refunds, the ledger and
// webhooks (Addendum A). Built on the shared team fixture in teams.mjs.
import assert from 'node:assert/strict';
import { api, brief, uniq } from './api.mjs';
import { buyTickets, createOrder, registerUser } from './fixtures.mjs';
import { refund } from './refunds.mjs';
import {
  EVENT_KEYS, LEADS, SEES, USER_KEYS, addOrgUser, addTeamMember, createTeam, mustAddTeamMember, removeTeamMember, setupTeamOrg,
} from './teams.mjs';

export { EVENT_KEYS, LEADS, SEES, USER_KEYS, brief, refund };

// Staff of the world who lead nothing.
export const NON_LEADS = Object.keys(LEADS).filter((k) => LEADS[k].length === 0);

// A fresh world from the shared fixture (see teams.mjs). Each event already
// has one paid order of `tickets` tickets by `w.buyer`.
export async function teamWorld(opts) {
  return setupTeamOrg(opts);
}

// A new buyer pays for `quantity` tickets of the event `key`.
export async function paid(w, key, quantity = 1, buyer) {
  const who = buyer ?? (await registerUser());
  const { event, ticketType } = w.events[key];
  const { order, tickets } = await buyTickets(who.token, event.id, ticketType.id, quantity);
  assert.equal(order.status, 'paid', `the order on ${key} is paid`);
  return { key, buyer: who, order, tickets };
}

// A new buyer holds a pending order of one ticket on the event `key`.
export async function pending(w, key, buyer) {
  const who = buyer ?? (await registerUser());
  const { event, ticketType } = w.events[key];
  const res = await createOrder(who.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]);
  assert.equal(res.status, 201, `pending order on ${key}: ${brief(res)}`);
  return { key, buyer: who, order: res.body.order };
}

// Refunds `tickets` as `token` and asserts 201.
export async function mustRefund(token, w, order, ticketIds) {
  const res = await refund(token, w.org.id, order.id, ticketIds);
  assert.equal(res.status, 201, `refund: ${brief(res)}`);
  return res.body;
}

// Every page of a list route, asserting 200 on each page.
export async function walk(token, path, limit = 100) {
  const items = [];
  let cursor = null;
  let last = null;
  for (let page = 0; page < 200; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await api('GET', `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    assert.equal(res.status, 200, `list: ${brief(res)}`);
    items.push(...res.body.items);
    last = res;
    cursor = res.body.next_cursor;
    if (!cursor) return { items, pages: page + 1, last };
  }
  throw new Error(`the list ${path} never ended`);
}

export const orgOrders = (token, orgId, limit) => walk(token, `/api/orgs/${orgId}/orders`, limit);

export function getLedger(token, orgId, query = '') {
  return api('GET', `/api/orgs/${orgId}/ledger${query ? `?${query}` : ''}`, { token });
}

// Every ledger page: { items, summaries } with the summary of each page.
export async function ledgerPages(token, orgId, limit = 100) {
  const items = [];
  const summaries = [];
  let cursor = null;
  for (let page = 0; page < 200; page += 1) {
    const res = await getLedger(token, orgId, `limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(res.status, 200, `ledger: ${brief(res)}`);
    items.push(...res.body.items);
    summaries.push(res.body.summary);
    cursor = res.body.next_cursor;
    if (!cursor) return { items, summaries };
  }
  throw new Error('the ledger never ended');
}

// The summary that a list of ledger entries adds up to.
export function summaryOf(entries) {
  const gross = entries.filter((e) => e.type === 'payment').reduce((a, e) => a + e.amount_cents, 0);
  const refunded = entries.filter((e) => e.type === 'refund').reduce((a, e) => a + e.amount_cents, 0);
  return { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded };
}

// Asserts a ledger summary: gross_cents, refunded_cents and net_cents equal the
// expected ones; fees_cents and tax_cents (Addendum B) may be absent, and when
// present are the integer 0 (no fee or tax in these tests); no other key.
const CORE = ['gross_cents', 'refunded_cents', 'net_cents'];
const LATER = ['fees_cents', 'tax_cents'];
export function assertSummary(actual, expected, label = 'summary') {
  assert.ok(actual && typeof actual === 'object', `${label} is an object`);
  for (const k of Object.keys(actual)) assert.ok(CORE.includes(k) || LATER.includes(k), `${label} has no unknown key "${k}"`);
  for (const k of CORE) assert.equal(actual[k], expected[k], `${label}.${k}`);
  for (const k of LATER) {
    if (k in actual) assert.ok(Number.isInteger(actual[k]) && actual[k] === 0, `${label}.${k} is 0 when present`);
  }
}

// A sortable key for a ledger entry without its id.
export const entryKey = (e) => `${e.type}:${e.order_id}:${e.amount_cents}`;

// Records the ledger entries a test expects: one payment per paid order, one
// refund per refund call. `byEvent[key]` holds the entries of that event.
export function money() {
  const byEvent = Object.fromEntries(EVENT_KEYS.map((k) => [k, []]));
  return {
    byEvent,
    payment(p) {
      byEvent[p.key].push({ type: 'payment', order_id: p.order.id, amount_cents: p.order.total_cents });
    },
    refund(p, ticketIds) {
      const amount = p.tickets.filter((t) => ticketIds.includes(t.id)).reduce((a, t) => a + t.price_cents, 0);
      byEvent[p.key].push({ type: 'refund', order_id: p.order.id, amount_cents: amount });
    },
    // The paid order the fixture made on each event.
    fixture(w) {
      for (const k of EVENT_KEYS) if (w.events[k].order) this.payment({ key: k, order: w.events[k].order });
    },
    of(keys) {
      return keys.flatMap((k) => byEvent[k]);
    },
  };
}

// Team membership changes, done by an org owner.
export async function mustRemoveFromTeam(token, orgId, teamId, userId) {
  const res = await removeTeamMember(token, orgId, teamId, userId);
  assert.equal(res.status, 204, `remove from team: ${brief(res)}`);
}

export { addTeamMember, mustAddTeamMember, removeTeamMember };

export async function mustMoveEvent(token, orgId, eventId, teamId) {
  const res = await api('PATCH', `/api/orgs/${orgId}/events/${eventId}`, { token, body: { team_id: teamId } });
  assert.equal(res.status, 200, `move event: ${brief(res)}`);
  assert.equal(res.body.event.team_id, teamId, 'the event shows its new team');
}

// A new org member (staff) who leads a new team under Jazz that has no events.
export async function leadOfEmptyTeam(w) {
  const lead = await addOrgUser(w.owner.token, w.org.id, 'staff');
  const team = await createTeam(w.owner.token, w.org.id, `Quiet Room ${uniq('t')}`, w.teams.jazz.id);
  await mustAddTeamMember(w.owner.token, w.org.id, team.id, lead.id, 'lead');
  return { lead, team };
}

// The event key an order belongs to in this world, or null.
export function keyOf(w, eventId) {
  return EVENT_KEYS.find((k) => w.events[k].event.id === eventId) ?? null;
}
