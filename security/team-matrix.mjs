// Team authorization matrix for Addendum A of SPEC.md (teams) and section C
// of DECISIONS.md. Run on its own or at the end of tenant-matrix.mjs.
//
// Fixture, all built fresh through the API:
//
//   org A   R1 (root) > C1 > G1, R1 > C2, and a second root R2
//           owner        creates everything, in no team
//           ownerT       a second owner, member of G1 (rule 2: changes nothing)
//           leadR1       lead of R1          (leads R1, C1, C2, G1)
//           leadC1       lead of C1          (leads C1, G1; not R1 or C2)
//           memC2        member of C2        (covers C2 only)
//           memG1        member of G1
//           leadR2       lead of R2
//           staffFree    staff in no team    (rule 3: sees every event)
//           crossLead    member of C2 in A, lead of TB in org B
//   org B   TB (root), ownerB, crossLead as lead of TB, an event in TB
//   events  one published event per team of A and one with no team, each
//           with a paid order of 6 tickets bought by a separate buyer (the
//           sixth is kept for probes that must not touch it)
//
// Checks, each against the expected answer the rules give for that caller:
//
//   T1  every route that takes an event or something inside it: 200 when the
//       caller covers the event, 404 (never 403) when not; denied calls
//       change nothing (rules 4, 6, 7, 8)
//   T2  lists filtered by the same rule: events, orders, and the ledger
//       (only entries of events the caller leads, summary over the same)
//   T3  a lead's rights only on events they lead: refunds (201, 403 if
//       covered but not led, 404 if not covered), the ledger and webhooks
//       (a lead sees and deletes only their own; deliveries only for events
//       they lead; a former lead gets 403 and their webhooks receive nothing)
//   T4  no access across orgs through team ids or `team_id`: 404 everywhere
//   T5  setting and changing an event's `team_id` (Events and teams; A6 to A8)
//   T6  managing teams and team members: who may, 403 versus 404, first and
//       last team, already_member
//   T7  mass assignment on the team routes: org_id, role beyond lead and
//       member, id, created_at are 400 and change nothing
//   T8  the last-team and first-team rules under a race (A18, A19)
//   T9  public routes and buyers are not affected (rule 9, A13)
//
// When the team routes are not built (GET /api/orgs/{orgId}/teams answers 404
// to an owner), everything is skipped and the skip is printed.
//
//   node security/team-matrix.mjs     # BASE_URL defaults to http://localhost:8187
//
// WEBHOOK_TEST_HOST (default host.docker.internal) must be in the stack's
// WEBHOOK_ALLOWED_HOSTS for the delivery checks; without it they are skipped.
// Node 24, no dependencies.

import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { api, BASE_URL, localTime, uniq } from './setup-tenants.mjs';

const RECEIVER_HOST = process.env.WEBHOOK_TEST_HOST ?? 'host.docker.internal';
const LEAK = /\bat [\w.<>]+ \(|node_modules|\bSELECT\b|\bINSERT\b|syntax error|relation "|stack/i;

export async function runTeamMatrix(out = defaultOut()) {
  const { pass, fail, skip } = out;
  const ok = (id, cond, text) => (cond ? pass(id, text) : fail(id, text));
  const describe = (res) => `${res.status}${res.body?.error?.code ? ` ${res.body.error.code}` : ''}`;

  function expect(step, res, status) {
    if (res.status !== status) throw new Error(`team setup "${step}" expected ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
    return res.body;
  }
  async function register(name) {
    const email = `${uniq(name.toLowerCase())}@example.org`;
    const body = expect('register', await api('POST', '/api/auth/register', { body: { email, password: `pw-${randomBytes(12).toString('hex')}`, name } }), 201);
    return { id: body.user.id, email, name, token: body.token };
  }
  async function listAll(path, token) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 50; page += 1) {
      const sep = path.includes('?') ? '&' : '?';
      const res = await api('GET', `${path}${sep}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
      if (res.status !== 200) return { status: res.status, res, items };
      items.push(...res.body.items);
      if (!res.body.next_cursor) return { status: 200, res, items, body: res.body };
      cursor = res.body.next_cursor;
    }
    return { status: 200, items };
  }

  // Users and orgs.
  const owner = await register('Owner');
  const U = { owner };
  for (const name of ['ownerT', 'leadR1', 'leadC1', 'memC2', 'memG1', 'leadR2', 'staffFree', 'crossLead', 'formerLead', 'pool', 'newbie']) U[name] = await register(name);
  const buyer = await register('Buyer');
  const outsider = await register('Outsider');
  const ownerB = await register('OwnerB');

  const orgA = expect('org A', await api('POST', '/api/orgs', { token: owner.token, body: { name: 'Lakeshore Live', slug: uniq('teams-a') } }), 201).org;
  const orgB = expect('org B', await api('POST', '/api/orgs', { token: ownerB.token, body: { name: 'Riverside Hall', slug: uniq('teams-b') } }), 201).org;
  const A = `/api/orgs/${orgA.id}`;
  const B = `/api/orgs/${orgB.id}`;

  const built = await api('GET', `${A}/teams`, { token: owner.token });
  if (built.status === 404 && built.body?.error?.code === 'not_found') {
    skip('T*', `team routes are not built on ${BASE_URL} (GET /api/orgs/{orgId}/teams is 404 to an owner); every team check skipped`);
    return;
  }

  expect('ownerT', await api('POST', `${A}/members`, { token: owner.token, body: { email: U.ownerT.email, role: 'owner' } }), 201);
  for (const name of ['leadR1', 'leadC1', 'memC2', 'memG1', 'leadR2', 'staffFree', 'crossLead', 'formerLead', 'pool', 'newbie']) {
    expect(`member ${name}`, await api('POST', `${A}/members`, { token: owner.token, body: { email: U[name].email, role: 'staff' } }), 201);
  }
  expect('crossLead in B', await api('POST', `${B}/members`, { token: ownerB.token, body: { email: U.crossLead.email, role: 'staff' } }), 201);

  // Teams, and the model the expectations are computed from.
  const T = {};
  async function makeTeam(label, parent, token = owner.token, org = A) {
    const body = { name: `${label} team` };
    if (parent) body.parent_team_id = T[parent].id;
    const team = expect(`team ${label}`, await api('POST', `${org}/teams`, { token, body }), 201).team;
    T[label] = { id: team.id, parent: parent ?? null, org };
    return team;
  }
  await makeTeam('R1');
  await makeTeam('C1', 'R1');
  await makeTeam('C2', 'R1');
  await makeTeam('G1', 'C1');
  await makeTeam('R2');
  const TB = expect('team TB', await api('POST', `${B}/teams`, { token: ownerB.token, body: { name: 'TB team' } }), 201).team;

  const teamsOf = new Map(); // user name -> Map(team label -> role)
  async function join(user, team, role, token = owner.token) {
    expect(`join ${user} ${team}`, await api('POST', `${A}/teams/${T[team].id}/members`, { token, body: { user_id: U[user].id, role } }), 201);
    if (!teamsOf.has(user)) teamsOf.set(user, new Map());
    teamsOf.get(user).set(team, role);
  }
  await join('ownerT', 'G1', 'member');
  await join('leadR1', 'R1', 'lead');
  await join('leadC1', 'C1', 'lead');
  await join('memC2', 'C2', 'member');
  await join('memG1', 'G1', 'member');
  await join('leadR2', 'R2', 'lead');
  await join('crossLead', 'C2', 'member');
  await join('formerLead', 'C2', 'lead');
  await join('formerLead', 'R2', 'member');
  await join('pool', 'G1', 'member');
  expect('crossLead lead of TB', await api('POST', `${B}/teams/${TB.id}/members`, { token: ownerB.token, body: { user_id: U.crossLead.id, role: 'lead' } }), 201);

  const PROBE = 5;
  const isOwner = (u) => u === 'owner' || u === 'ownerT';
  function subtree(label) {
    const out = new Set([label]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [name, t] of Object.entries(T)) if (!out.has(name) && t.parent && out.has(t.parent)) { out.add(name); grew = true; }
    }
    return out;
  }
  function covers(u, ev) {
    if (isOwner(u)) return true;
    const mine = teamsOf.get(u);
    if (!mine || mine.size === 0 || !ev.team) return true;
    return [...mine.keys()].some((t) => subtree(t).has(ev.team));
  }
  function leads(u, ev) {
    if (!ev.team) return false;
    return [...(teamsOf.get(u) ?? new Map())].some(([t, role]) => role === 'lead' && subtree(t).has(ev.team));
  }
  const leadsAny = (u) => [...(teamsOf.get(u) ?? new Map()).values()].includes('lead');

  // Events: one per team and one with none, each published with a paid order.
  const E = {};
  async function makeEvent(label, team) {
    const event = expect(`event ${label}`, await api('POST', `${A}/events`, {
      token: owner.token,
      body: { title: `${label} night`, timezone: 'America/Toronto', starts_at_local: localTime(40, 19), ends_at_local: localTime(40, 22), team_id: team ? T[team].id : null },
    }), 201).event;
    const tt = expect(`tt ${label}`, await api('POST', `${A}/events/${event.id}/ticket-types`, { token: owner.token, body: { name: 'General Admission', price_cents: 1000, quantity: 100 } }), 201).ticket_type;
    expect(`publish ${label}`, await api('POST', `${A}/events/${event.id}/publish`, { token: owner.token }), 200);
    const order = expect(`order ${label}`, await api('POST', `/api/events/${event.id}/orders`, {
      token: buyer.token, headers: { 'idempotency-key': uniq('team') }, body: { items: [{ ticket_type_id: tt.id, quantity: 6 }] },
    }), 201).order;
    const paid = expect(`pay ${label}`, await api('POST', `/api/orders/${order.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } }), 200);
    E[label] = { id: event.id, team, tt: tt.id, order: paid.order.id, tickets: paid.tickets.map((t) => ({ id: t.id, code: t.code })), used: 0, orders: [paid.order.id] };
    return E[label];
  }
  await makeEvent('None', null);
  for (const t of ['R1', 'C1', 'C2', 'G1', 'R2']) await makeEvent(t, t);
  const eventB = expect('event B', await api('POST', `${B}/events`, {
    token: ownerB.token,
    body: { title: 'B night', timezone: 'America/Toronto', starts_at_local: localTime(40, 19), ends_at_local: localTime(40, 22), team_id: TB.id },
  }), 201).event;
  for (const [label, ev] of Object.entries(E)) {
    const res = await api('GET', `${A}/events/${ev.id}`, { token: owner.token });
    ok('T0', res.status === 200 && res.body.event.team_id === (ev.team ? T[ev.team].id : null), `event ${label} carries team_id ${ev.team ?? 'null'}`);
  }
  ok('T0', eventB.team_id === TB.id, "org B's event carries TB's id");

  // The state of org A as its owner sees it, for "nothing changed".
  async function stateA() {
    const parts = [];
    for (const path of [`${A}/teams?limit=100`, `${A}/events?limit=100`, `${A}/webhooks?limit=100`, `${A}/ledger?limit=100`, `${A}/members?limit=100`]) {
      parts.push((await api('GET', path, { token: owner.token })).text);
    }
    for (const t of Object.values(T)) if (t.org === A) parts.push((await api('GET', `${A}/teams/${t.id}/members?limit=100`, { token: owner.token })).text);
    for (const e of Object.values(E)) {
      parts.push((await api('GET', `${A}/events/${e.id}`, { token: owner.token })).text);
      if (e.tickets.length) parts.push((await api('GET', `${A}/events/${e.id}/attendees?limit=100`, { token: owner.token })).text);
    }
    parts.push((await api('GET', `${B}/teams/${TB.id}/members?limit=100`, { token: ownerB.token })).text);
    parts.push((await api('GET', `${B}/events/${eventB.id}`, { token: ownerB.token })).text);
    return parts.join('\n');
  }
  async function denied(id, label, method, path, opts, status, code) {
    const before = await stateA();
    const res = await api(method, path, opts);
    const after = await stateA();
    const leak = LEAK.test(res.text);
    const statuses = Array.isArray(status) ? status : [status];
    const good = statuses.includes(res.status) && (!code || res.body?.error?.code === code) && before === after && !leak;
    ok(id, good, `${label} -> ${describe(res)}${before === after ? ', nothing changed' : ', STATE CHANGED'}${leak ? ', internal detail in body' : ''} (want ${statuses.join(' or ')}${code ? ` ${code}` : ''})`);
    return res;
  }

  const staffCallers = ['ownerT', 'leadR1', 'leadC1', 'memC2', 'memG1', 'leadR2', 'staffFree', 'crossLead'];
  const tok = (u) => U[u].token;

  // T1: every route that takes an event, for every caller and event.
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR', 'latin1'),
    Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), Buffer.alloc(4), Buffer.from([0, 0, 0, 0]), Buffer.from('IEND', 'latin1'), Buffer.alloc(4),
  ]);
  const form = (bytes, name, type) => {
    const f = new FormData();
    f.append('file', new Blob([bytes], { type }), name);
    return f;
  };
  for (const u of staffCallers) {
    for (const [label, ev] of Object.entries(E)) {
      const sees = covers(u, ev);
      const want = sees ? 200 : 404;
      const who = `${u} on event ${label}`;
      for (const [route, path] of [
        ['GET event', `${A}/events/${ev.id}`],
        ['GET attendees', `${A}/events/${ev.id}/attendees`],
        ['GET attendees.csv', `${A}/events/${ev.id}/attendees.csv`],
        ['GET order', `/api/orders/${ev.order}`],
      ]) {
        const res = await api('GET', path, { token: tok(u) });
        ok('T1', res.status === want && (sees || res.body?.error?.code === 'not_found'), `${route} as ${who} -> ${describe(res)} (want ${want})`);
      }
      if (sees) continue;
      // Writes on an event the caller cannot see: 404 and nothing changed.
      await denied('T1', `PATCH event as ${who}`, 'PATCH', `${A}/events/${ev.id}`, { token: tok(u), body: { description: 'changed' } }, 404, 'not_found');
      await denied('T1', `POST ticket-types as ${who}`, 'POST', `${A}/events/${ev.id}/ticket-types`, { token: tok(u), body: { name: 'Balcony', price_cents: 500, quantity: 5 } }, 404, 'not_found');
      await denied('T1', `PATCH ticket type as ${who}`, 'PATCH', `${A}/events/${ev.id}/ticket-types/${ev.tt}`, { token: tok(u), body: { quantity: 99 } }, 404, 'not_found');
      await denied('T1', `POST publish as ${who}`, 'POST', `${A}/events/${ev.id}/publish`, { token: tok(u) }, 404, 'not_found');
      await denied('T1', `POST cancel as ${who}`, 'POST', `${A}/events/${ev.id}/cancel`, { token: tok(u) }, 404, 'not_found');
      await denied('T1', `POST check-in with a valid code as ${who}`, 'POST', `${A}/events/${ev.id}/check-in`, { token: tok(u), body: { code: ev.tickets[PROBE].code } }, 404, 'not_found');
      await denied('T1', `PUT cover as ${who}`, 'PUT', `${A}/events/${ev.id}/cover`, { token: tok(u), form: form(pngBytes, 'c.png', 'image/png') }, 404, 'not_found');
      await denied('T1', `POST attendees/import as ${who}`, 'POST', `${A}/events/${ev.id}/attendees/import`, { token: tok(u), form: form(Buffer.from(`email,name,ticket_type\n${uniq('g')}@example.org,Lena Park,General Admission\n`), 'a.csv', 'text/csv') }, 404, 'not_found');
      await denied('T1', `POST refund as ${who}`, 'POST', `${A}/orders/${ev.order}/refunds`, { token: tok(u), headers: { 'idempotency-key': uniq('t') }, body: { ticket_ids: [ev.tickets[PROBE].id] } }, 404, 'not_found');
    }
  }
  // Writes on events the caller can see still work (one per caller, harmless).
  for (const u of staffCallers) {
    const ev = Object.values(E).find((e) => e.team && covers(u, e)) ?? E.None;
    const res = await api('PATCH', `${A}/events/${ev.id}`, { token: tok(u), body: { description: `checked by ${u}` } });
    ok('T1', res.status === 200, `PATCH event ${ev.team ?? 'None'} as ${u}, who covers it -> ${describe(res)} (want 200)`);
    if (!isOwner(u)) {
      const c = await api('POST', `${A}/events/${ev.id}/cancel`, { token: tok(u) });
      ok('T1', c.status === 403, `POST cancel on a covered event as staff ${u} -> ${describe(c)} (want 403: visible, owner only)`);
    }
  }

  // T2: lists.
  for (const u of ['owner', ...staffCallers]) {
    const wantEvents = Object.values(E).filter((e) => covers(u, e)).map((e) => e.id).sort();
    const ev = await listAll(`${A}/events`, tok(u));
    const got = ev.items.map((e) => e.id).filter((id) => Object.values(E).some((e) => e.id === id)).sort();
    ok('T2', ev.status === 200 && JSON.stringify(got) === JSON.stringify(wantEvents) && ev.items.length === got.length,
      `event list as ${u}: ${got.length} of ${Object.keys(E).length} events, want ${wantEvents.length}`);
    const orders = await listAll(`${A}/orders`, tok(u));
    const wantOrders = Object.values(E).filter((e) => covers(u, e)).flatMap((e) => e.orders).sort();
    const gotOrders = orders.items.map((o) => o.id).sort();
    ok('T2', orders.status === 200 && JSON.stringify(gotOrders) === JSON.stringify(wantOrders), `order list as ${u}: ${gotOrders.length} orders, want ${wantOrders.length}`);
  }
  const orderEvent = new Map(Object.values(E).flatMap((e) => e.orders.map((o) => [o, e])));
  async function checkLedger(u, note = '') {
    const res = await listAll(`${A}/ledger`, tok(u));
    if (!isOwner(u) && !leadsAny(u)) {
      ok('T2', res.status === 403, `ledger as ${u}, who leads nothing${note} -> ${describe(res.res ?? res)} (want 403)`);
      return;
    }
    const foreign = res.items.filter((x) => { const e = orderEvent.get(x.order_id); return !e || !(isOwner(u) || leads(u, e)); });
    const wantPaid = Object.values(E).filter((e) => isOwner(u) || leads(u, e)).flatMap((e) => e.orders);
    const missing = wantPaid.filter((o) => !res.items.some((x) => x.order_id === o && x.type === 'payment'));
    const sum = (type) => res.items.filter((x) => x.type === type).reduce((a, x) => a + Math.abs(x.amount_cents), 0);
    const s = res.body?.summary ?? {};
    const summaryOk = isOwner(u) || (s.gross_cents === sum('payment') && s.refunded_cents === sum('refund'));
    ok('T2', res.status === 200 && foreign.length === 0 && missing.length === 0 && summaryOk,
      `ledger as ${u}${note}: ${res.items.length} entries, ${foreign.length} of events they do not lead, ${missing.length} led payments missing, summary ${JSON.stringify(s)}`);
  }

  // T3: refunds by leads.
  for (const u of staffCallers) {
    for (const [label, ev] of Object.entries(E)) {
      if (!covers(u, ev)) continue; // 404 checked in T1
      const ticket = ev.tickets[ev.used];
      if (isOwner(u) || leads(u, ev)) {
        if (ev.used >= PROBE) continue;
        const res = await api('POST', `${A}/orders/${ev.order}/refunds`, { token: tok(u), headers: { 'idempotency-key': uniq('t') }, body: { ticket_ids: [ticket.id] } });
        ok('T3', res.status === 201, `refund on event ${label} as ${u}, who ${isOwner(u) ? 'owns the org' : 'leads it'} -> ${describe(res)} (want 201)`);
        if (res.status === 201) ev.used += 1;
      } else {
        await denied('T3', `refund on event ${label} as ${u}, who covers but does not lead it`, 'POST', `${A}/orders/${ev.order}/refunds`,
          { token: tok(u), headers: { 'idempotency-key': uniq('t') }, body: { ticket_ids: [ticket.id] } }, 403, 'forbidden');
      }
    }
  }
  for (const u of ['owner', ...staffCallers]) await checkLedger(u);

  // T3: webhooks.
  const deliveries = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { deliveries.push({ path: req.url, raw: Buffer.concat(chunks).toString('utf8') }); res.writeHead(204).end(); });
  });
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  const port = server.address().port;
  const hooks = {};
  let receiving = true;
  for (const u of ['owner', 'leadR1', 'leadC1', 'leadR2', 'formerLead']) {
    let res = await api('POST', `${A}/webhooks`, { token: tok(u), body: { url: `http://${RECEIVER_HOST}:${port}/${u}`, events: ['order.paid', 'order.refunded'] } });
    if (res.status === 400 && u === 'owner') {
      receiving = false;
      skip('T3', `webhook receiver host ${RECEIVER_HOST} is not allowed by the stack; delivery checks skipped`);
    }
    if (!receiving) res = await api('POST', `${A}/webhooks`, { token: tok(u), body: { url: `https://team-check.invalid/${u}`, events: ['order.paid'] } });
    ok('T3', res.status === 201, `webhook create as ${u} -> ${describe(res)} (want 201)`);
    hooks[u] = res.body?.webhook;
  }
  for (const u of ['memC2', 'memG1', 'staffFree', 'crossLead']) {
    await denied('T3', `webhook create as ${u}, who leads nothing in this org`, 'POST', `${A}/webhooks`, { token: tok(u), body: { url: 'https://team-check.invalid/x', events: ['order.paid'] } }, 403, 'forbidden');
    const l = await api('GET', `${A}/webhooks`, { token: tok(u) });
    ok('T3', l.status === 403, `webhook list as ${u} -> ${describe(l)} (want 403)`);
  }
  for (const u of ['leadR1', 'leadC1', 'leadR2', 'formerLead']) {
    const l = await listAll(`${A}/webhooks`, tok(u));
    const ids = l.items.map((h) => h.id);
    ok('T3', l.status === 200 && ids.length === 1 && ids[0] === hooks[u]?.id, `webhook list as ${u}: only their own (${ids.length} listed)`);
    for (const other of ['owner', 'leadR1', 'leadC1', 'leadR2'].filter((o) => o !== u)) {
      if (!hooks[other]) continue;
      await denied('T3', `DELETE ${other}'s webhook as ${u}`, 'DELETE', `${A}/webhooks/${hooks[other].id}`, { token: tok(u) }, 404, 'not_found');
      const d = await api('GET', `${A}/webhooks/${hooks[other].id}/deliveries`, { token: tok(u) });
      ok('T3', d.status === 404, `GET ${other}'s webhook deliveries as ${u} -> ${describe(d)} (want 404)`);
    }
  }
  const ownerList = await listAll(`${A}/webhooks`, owner.token);
  ok('T3', ownerList.items.length === 5, `webhook list as the owner shows ${ownerList.items.length} webhooks (want all 5)`);
  const ownerTList = await listAll(`${A}/webhooks`, tok('ownerT'));
  ok('T3', ownerTList.items.length === 5, `webhook list as ownerT, an owner in a team, shows ${ownerTList.items.length} webhooks (want all 5)`);

  // A former lead: removed from the team they led (they stay in R2).
  expect('remove formerLead from C2', await api('DELETE', `${A}/teams/${T.C2.id}/members/${U.formerLead.id}`, { token: owner.token }), 204);
  teamsOf.get('formerLead').delete('C2');
  const fl = await api('GET', `${A}/webhooks`, { token: tok('formerLead') });
  ok('T3', fl.status === 403, `webhook list as a former lead -> ${describe(fl)} (want 403, A12)`);
  await checkLedger('formerLead', ' after losing their lead role');

  // Fire one paid order per event, then check who received what.
  const firedOrders = new Map();
  for (const [label, ev] of Object.entries(E)) {
    const o = expect(`fire ${label}`, await api('POST', `/api/events/${ev.id}/orders`, { token: buyer.token, headers: { 'idempotency-key': uniq('fire') }, body: { items: [{ ticket_type_id: ev.tt, quantity: 1 }] } }), 201).order;
    expect(`fire pay ${label}`, await api('POST', `/api/orders/${o.id}/pay`, { token: buyer.token, body: { card_number: '4242424242424242' } }), 200);
    firedOrders.set(o.id, ev);
    ev.orders.push(o.id);
  }
  if (receiving) {
    const paidTo = (u) => deliveries.filter((d) => d.path === `/${u}`).map((d) => JSON.parse(d.raw)).filter((p) => p.type === 'order.paid' && firedOrders.has(p.data?.order?.id));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && paidTo('owner').length < firedOrders.size) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 1500));
    for (const u of ['owner', 'leadR1', 'leadC1', 'leadR2', 'formerLead']) {
      const got = paidTo(u).map((p) => firedOrders.get(p.data.order.id).team ?? 'None').sort();
      const want = [...firedOrders.values()].filter((e) => isOwner(u) || leads(u, e)).map((e) => e.team ?? 'None').sort();
      ok('T3', JSON.stringify(got) === JSON.stringify(want), `order.paid deliveries to ${u}'s webhook: [${got.join(', ')}], want [${want.join(', ')}]`);
    }
  }
  server.close();

  // T4: across orgs through team ids and team_id.
  const evBody = (team_id) => ({ title: 'Cross', timezone: 'America/Toronto', starts_at_local: localTime(41, 19), ends_at_local: localTime(41, 22), team_id });
  await denied('T4', "create an event in A with B's team as A's owner", 'POST', `${A}/events`, { token: owner.token, body: evBody(TB.id) }, 404, 'not_found');
  await denied('T4', "set B's team on A's event as A's owner", 'PATCH', `${A}/events/${E.None.id}`, { token: owner.token, body: { team_id: TB.id } }, 404, 'not_found');
  await denied('T4', "create a team in A under B's team", 'POST', `${A}/teams`, { token: owner.token, body: { name: 'x', parent_team_id: TB.id } }, 404, 'not_found');
  await denied('T4', "move A's team under B's team", 'PATCH', `${A}/teams/${T.C2.id}`, { token: owner.token, body: { parent_team_id: TB.id } }, 404, 'not_found');
  await denied('T4', "B's team through A's path: PATCH", 'PATCH', `${A}/teams/${TB.id}`, { token: owner.token, body: { name: 'taken' } }, 404, 'not_found');
  await denied('T4', "B's team through A's path: DELETE", 'DELETE', `${A}/teams/${TB.id}`, { token: owner.token }, 404, 'not_found');
  await denied('T4', "B's team through A's path: add a member", 'POST', `${A}/teams/${TB.id}/members`, { token: owner.token, body: { user_id: U.memC2.id, role: 'member' } }, 404, 'not_found');
  await denied('T4', "B's team through A's path: remove crossLead", 'DELETE', `${A}/teams/${TB.id}/members/${U.crossLead.id}`, { token: owner.token }, 404, 'not_found');
  const tbm = await api('GET', `${A}/teams/${TB.id}/members`, { token: owner.token });
  ok('T4', tbm.status === 404, `B's team members through A's path -> ${describe(tbm)} (want 404)`);
  await denied('T4', "A's team through B's path as B's owner", 'DELETE', `${B}/teams/${T.R2.id}/members/${U.leadR2.id}`, { token: ownerB.token }, 404, 'not_found');
  const at = await api('GET', `${A}/teams`, { token: ownerB.token });
  ok('T4', at.status === 404, `A's team list as B's owner (not a member) -> ${describe(at)} (want 404)`);
  await denied('T4', "add a user of B only to A's team", 'POST', `${A}/teams/${T.R2.id}/members`, { token: owner.token, body: { user_id: ownerB.id, role: 'member' } }, 404, 'not_found');
  await denied('T4', "crossLead (lead in B) adds an A user to B's team", 'POST', `${B}/teams/${TB.id}/members`, { token: tok('crossLead'), body: { user_id: U.memC2.id, role: 'member' } }, 404, 'not_found');
  await denied('T4', "crossLead's lead role in B does not let them refund in A", 'POST', `${A}/orders/${E.C2.order}/refunds`,
    { token: tok('crossLead'), headers: { 'idempotency-key': uniq('t') }, body: { ticket_ids: [E.C2.tickets[PROBE].id] } }, 403, 'forbidden');
  await denied('T4', 'an unknown team id on an event', 'PATCH', `${A}/events/${E.None.id}`, { token: owner.token, body: { team_id: randomUUID() } }, 404, 'not_found');
  await denied('T4', 'a team id that is not a UUID', 'PATCH', `${A}/events/${E.None.id}`, { token: owner.token, body: { team_id: 'R1' } }, [400, 404]);

  // T5: setting and changing an event's team.
  async function create(u, team, want) {
    const res = await (want === 201 ? api('POST', `${A}/events`, { token: tok(u), body: evBody(team ? T[team].id : null) })
      : denied('T5', `create an event in team ${team ?? 'none'} as ${u}`, 'POST', `${A}/events`, { token: tok(u), body: evBody(team ? T[team].id : null) }, want));
    if (want === 201) {
      ok('T5', res.status === 201 && res.body.event.team_id === (team ? T[team].id : null), `create an event in team ${team ?? 'none'} as ${u} -> ${describe(res)} (want 201)`);
      if (res.status === 201) E[`made-${u}-${team}`] = { id: res.body.event.id, team, orders: [], tickets: [] };
    }
    return res;
  }
  await create('memC2', 'C2', 201);
  await create('memC2', null, 201);
  await create('memC2', 'R1', 403);
  await create('memC2', 'R2', 403);
  await create('leadC1', 'G1', 201);
  await create('leadC1', 'C2', 403);
  await create('staffFree', 'R2', 201);
  const moveEvent = expect('move event', await api('POST', `${A}/events`, { token: owner.token, body: evBody(T.G1.id) }), 201).event;
  E.move = { id: moveEvent.id, team: 'G1', orders: [], tickets: [] };
  const move = async (u, team, want, note) => {
    const body = { team_id: team ? T[team].id : null };
    if (want === 200) {
      const res = await api('PATCH', `${A}/events/${E.move.id}`, { token: tok(u), body });
      ok('T5', res.status === 200 && res.body.event.team_id === body.team_id, `move an event ${E.move.team} -> ${team ?? 'none'} as ${u}${note} -> ${describe(res)} (want 200)`);
      if (res.status === 200) E.move.team = team;
    } else {
      await denied('T5', `move an event ${E.move.team} -> ${team ?? 'none'} as ${u}${note}`, 'PATCH', `${A}/events/${E.move.id}`, { token: tok(u), body }, want);
    }
  };
  await move('leadC1', 'C1', 200, ', who leads both');
  await move('leadC1', 'C2', 403, ', who does not lead the new team');
  await move('leadC1', null, 403, ' (leads cannot move to no team)');
  await move('memG1', 'G1', 404, ', who cannot see an event in C1 (upward)');
  await denied('T5', "change event C2's team to R1 as memC2, who sees it but leads nothing", 'PATCH', `${A}/events/${E.C2.id}`, { token: tok('memC2'), body: { team_id: T.R1.id } }, 403);
  await move('leadR1', 'C2', 200, ', who leads both');
  await move('leadC1', 'G1', 404, ', who can no longer see it');
  await move('staffFree', 'R2', 403, ', staff in no team (A8)');
  const same = await api('PATCH', `${A}/events/${E.C2.id}`, { token: tok('memC2'), body: { team_id: T.C2.id } });
  ok('T5', same.status === 200, `send an event's current team_id as memC2 -> ${describe(same)} (want 200, A7)`);
  await denied('T5', 'give a team to an event with none as staffFree', 'PATCH', `${A}/events/${E.None.id}`, { token: tok('staffFree'), body: { team_id: T.R2.id } }, 403);
  await move('owner', null, 200, ' as the owner');

  // T6: managing teams and team members.
  await denied('T6', 'create a root team as a lead', 'POST', `${A}/teams`, { token: tok('leadC1'), body: { name: 'Root by lead' } }, 403, 'forbidden');
  await denied('T6', 'create a root team as staff in no team', 'POST', `${A}/teams`, { token: tok('staffFree'), body: { name: 'Root by staff' } }, 403, 'forbidden');
  await denied('T6', 'create a child of C2 as a member of C2', 'POST', `${A}/teams`, { token: tok('memC2'), body: { name: 'x', parent_team_id: T.C2.id } }, 403, 'forbidden');
  await denied('T6', 'create a child of R1 (upward) as leadC1', 'POST', `${A}/teams`, { token: tok('leadC1'), body: { name: 'x', parent_team_id: T.R1.id } }, 403, 'forbidden');
  await denied('T6', 'create a child of C2 (sideways) as leadC1', 'POST', `${A}/teams`, { token: tok('leadC1'), body: { name: 'x', parent_team_id: T.C2.id } }, 403, 'forbidden');
  await denied('T6', 'create a child of R2 as leadR1', 'POST', `${A}/teams`, { token: tok('leadR1'), body: { name: 'x', parent_team_id: T.R2.id } }, 403, 'forbidden');
  const child = await api('POST', `${A}/teams`, { token: tok('leadC1'), body: { name: 'Under G1', parent_team_id: T.G1.id } });
  ok('T6', child.status === 201 && child.body.team.parent_team_id === T.G1.id, `create a child of G1 as leadC1, who leads C1 -> ${describe(child)} (want 201)`);
  if (child.status === 201) T.H1 = { id: child.body.team.id, parent: 'G1', org: A };
  await denied('T6', 'rename a team as its lead (owner only)', 'PATCH', `${A}/teams/${T.C1.id}`, { token: tok('leadC1'), body: { name: 'renamed' } }, 403, 'forbidden');
  await denied('T6', 'delete a team as its parent lead (owner only)', 'DELETE', `${A}/teams/${T.C2.id}`, { token: tok('leadR1') }, 403, 'forbidden');
  await denied('T6', 'delete a team with child teams', 'DELETE', `${A}/teams/${T.R1.id}`, { token: owner.token }, 409, 'team_not_empty');
  await denied('T6', 'delete a team with events', 'DELETE', `${A}/teams/${T.R2.id}`, { token: owner.token }, 409, 'team_not_empty');
  await denied('T6', 'move R1 under its grandchild G1', 'PATCH', `${A}/teams/${T.R1.id}`, { token: owner.token, body: { parent_team_id: T.G1.id } }, 400, 'team_cycle');
  await denied('T6', 'move R1 under itself', 'PATCH', `${A}/teams/${T.R1.id}`, { token: owner.token, body: { parent_team_id: T.R1.id } }, 400, 'team_cycle');
  for (const u of ['memC2', 'staffFree']) {
    const l = await api('GET', `${A}/teams`, { token: tok(u) });
    const m = await api('GET', `${A}/teams/${T.R2.id}/members`, { token: tok(u) });
    ok('T6', l.status === 200 && m.status === 200, `team list and R2's members as ${u} -> ${l.status}, ${m.status} (want 200, A3)`);
  }
  const outsiderList = await api('GET', `${A}/teams`, { token: outsider.token });
  ok('T6', outsiderList.status === 404, `team list as a non-member -> ${describe(outsiderList)} (want 404)`);

  // Members: who may add and remove.
  await denied('T6', 'add a non-member of the org to a team as the owner', 'POST', `${A}/teams/${T.C1.id}/members`, { token: owner.token, body: { user_id: outsider.id, role: 'member' } }, 404, 'not_found');
  await denied('T6', 'add a non-member of the org as leadC1 (404 before 403)', 'POST', `${A}/teams/${T.C1.id}/members`, { token: tok('leadC1'), body: { user_id: outsider.id, role: 'member' } }, 404, 'not_found');
  await denied('T6', 'add a user in no team as leadC1 (first team)', 'POST', `${A}/teams/${T.G1.id}/members`, { token: tok('leadC1'), body: { user_id: U.newbie.id, role: 'member' } }, 403, 'forbidden');
  await denied('T6', 'add memC2 (only in C2, outside the subtree) to G1 as leadC1', 'POST', `${A}/teams/${T.G1.id}/members`, { token: tok('leadC1'), body: { user_id: U.memC2.id, role: 'member' } }, 403, 'forbidden');
  await denied('T6', 'add pool (in G1) to C2, outside the subtree, as leadC1', 'POST', `${A}/teams/${T.C2.id}/members`, { token: tok('leadC1'), body: { user_id: U.pool.id, role: 'member' } }, 403, 'forbidden');
  await denied('T6', 'add pool to C1 as memG1, a plain member', 'POST', `${A}/teams/${T.C1.id}/members`, { token: tok('memG1'), body: { user_id: U.pool.id, role: 'member' } }, 403, 'forbidden');
  const addPool = await api('POST', `${A}/teams/${T.C1.id}/members`, { token: tok('leadC1'), body: { user_id: U.pool.id, role: 'lead' } });
  ok('T6', addPool.status === 201 && addPool.body.team_id === T.C1.id && addPool.body.role === 'lead', `add pool (in G1) to C1 as lead, as leadC1 -> ${describe(addPool)} (want 201)`);
  if (addPool.status === 201) teamsOf.get('pool').set('C1', 'lead');
  await denied('T6', 'add pool to C1 again with another role', 'POST', `${A}/teams/${T.C1.id}/members`, { token: owner.token, body: { user_id: U.pool.id, role: 'member' } }, 409, 'already_member');
  await denied('T6', 'remove a user who is not in the team', 'DELETE', `${A}/teams/${T.C2.id}/members/${U.pool.id}`, { token: owner.token }, 404, 'not_found');
  await denied('T6', 'remove memC2 from their last team as leadR1', 'DELETE', `${A}/teams/${T.C2.id}/members/${U.memC2.id}`, { token: tok('leadR1') }, 403, 'forbidden');
  await denied('T6', 'leadR2 removes themselves from their last team', 'DELETE', `${A}/teams/${T.R2.id}/members/${U.leadR2.id}`, { token: tok('leadR2') }, 403, 'forbidden');
  await denied('T6', 'remove leadR1 from R1 as leadC1 (upward)', 'DELETE', `${A}/teams/${T.R1.id}/members/${U.leadR1.id}`, { token: tok('leadC1') }, 403, 'forbidden');
  const rmPool = await api('DELETE', `${A}/teams/${T.G1.id}/members/${U.pool.id}`, { token: tok('leadC1') });
  ok('T6', rmPool.status === 204, `remove pool from G1 (still in C1) as leadC1 -> ${describe(rmPool)} (want 204)`);
  if (rmPool.status === 204) teamsOf.get('pool').delete('G1');
  await denied('T6', 'remove pool from C1, now their last team, as leadR1', 'DELETE', `${A}/teams/${T.C1.id}/members/${U.pool.id}`, { token: tok('leadR1') }, 403, 'forbidden');
  // Removing a user from the org removes their team memberships.
  expect('remove pool from org', await api('DELETE', `${A}/members/${U.pool.id}`, { token: owner.token }), 204);
  teamsOf.delete('pool');
  const c1m = await listAll(`${A}/teams/${T.C1.id}/members`, owner.token);
  ok('T6', !c1m.items.some((m) => m.user.id === U.pool.id), 'a user removed from the org is gone from every team');
  const poolEvent = await api('GET', `${A}/events/${E.C1.id}`, { token: U.pool.token });
  ok('T6', poolEvent.status === 404, `a user removed from the org reads a team event -> ${describe(poolEvent)} (want 404)`);

  // T7: mass assignment on the team routes.
  const extras = { org_id: orgB.id, id: randomUUID(), created_at: '2020-01-01T00:00:00Z', role: 'owner' };
  for (const [k, v] of Object.entries(extras)) {
    await denied('T7', `POST team with ${k}`, 'POST', `${A}/teams`, { token: owner.token, body: { name: 'extra', [k]: v } }, 400, 'validation_error');
    await denied('T7', `PATCH team with ${k}`, 'PATCH', `${A}/teams/${T.R2.id}`, { token: owner.token, body: { name: 'extra', [k]: v } }, 400, 'validation_error');
    if (k !== 'role') await denied('T7', `POST team member with ${k}`, 'POST', `${A}/teams/${T.R2.id}/members`, { token: owner.token, body: { user_id: U.staffFree.id, role: 'member', [k]: v } }, 400, 'validation_error');
  }
  for (const role of ['owner', 'staff', 'admin', 'LEAD', 'Lead', ' lead', '', null, 1]) {
    await denied('T7', `POST team member with role ${JSON.stringify(role)}`, 'POST', `${A}/teams/${T.R2.id}/members`, { token: owner.token, body: { user_id: U.staffFree.id, role } }, 400, 'validation_error');
  }
  await denied('T7', 'POST team member with team_id of another team', 'POST', `${A}/teams/${T.R2.id}/members`, { token: owner.token, body: { user_id: U.staffFree.id, role: 'member', team_id: T.R1.id } }, 400, 'validation_error');
  await denied('T7', 'PATCH team with neither field', 'PATCH', `${A}/teams/${T.R2.id}`, { token: owner.token, body: {} }, 400, 'validation_error');
  await denied('T7', 'POST event with an extra team field', 'POST', `${A}/events`, { token: owner.token, body: { ...evBody(null), team: T.R1.id } }, 400, 'validation_error');

  // T8: races. Two leads remove one user from their two teams at once; only
  // one may succeed (A19). Then a lead adds while another removes.
  const ROUNDS = Number(process.env.TEAM_RACE_ROUNDS ?? 10);
  let raceBad = 0;
  let firstBad = 0;
  for (let i = 0; i < ROUNDS; i += 1) {
    const r = await register(`race${i}`);
    expect('race member', await api('POST', `${A}/members`, { token: owner.token, body: { email: r.email, role: 'staff' } }), 201);
    expect('race C1', await api('POST', `${A}/teams/${T.C1.id}/members`, { token: owner.token, body: { user_id: r.id, role: 'member' } }), 201);
    expect('race G1', await api('POST', `${A}/teams/${T.G1.id}/members`, { token: owner.token, body: { user_id: r.id, role: 'member' } }), 201);
    const [a, b] = await Promise.all([
      api('DELETE', `${A}/teams/${T.C1.id}/members/${r.id}`, { token: tok('leadR1') }),
      api('DELETE', `${A}/teams/${T.G1.id}/members/${r.id}`, { token: tok('leadC1') }),
    ]);
    const inC1 = (await listAll(`${A}/teams/${T.C1.id}/members`, owner.token)).items.some((m) => m.user.id === r.id);
    const inG1 = (await listAll(`${A}/teams/${T.G1.id}/members`, owner.token)).items.some((m) => m.user.id === r.id);
    const statuses = [a.status, b.status].sort().join(',');
    if (statuses !== '204,403' || (!inC1 && !inG1)) {
      raceBad += 1;
      fail('T8', `last-team race round ${i + 1}: answers ${statuses}, left in C1 ${inC1}, G1 ${inG1} (want one 204, one 403, still in a team)`);
    }
    // First team: the user is now in one team. A lead adds them to a sibling
    // subtree team while another lead removes them from the team they are in.
    const stayed = inC1 ? 'C1' : 'G1';
    const [add, rm] = await Promise.all([
      api('POST', `${A}/teams/${T.H1?.id ?? T.G1.id}/members`, { token: tok('leadC1'), body: { user_id: r.id, role: 'member' } }),
      api('DELETE', `${A}/teams/${T[stayed].id}/members/${r.id}`, { token: tok('leadR1') }),
    ]);
    const teams = [];
    for (const t of ['C1', 'G1', 'H1']) if (T[t] && (await listAll(`${A}/teams/${T[t].id}/members`, owner.token)).items.some((m) => m.user.id === r.id)) teams.push(t);
    // Valid: the add sees the user still in a team of the subtree (201); the
    // removal is 403 when it runs first (last team) or 204 when the add has
    // committed. A lead must never leave the user in no team.
    const addOk = add.status === 201 || (!T.H1 && stayed === 'G1' && add.status === 409);
    if (teams.length === 0 || !addOk || ![204, 403].includes(rm.status)) {
      firstBad += 1;
      fail('T8', `first-team race round ${i + 1}: add ${add.status}, remove ${rm.status}, teams now [${teams.join(', ')}] (want the user never left in no team by a lead)`);
    }
  }
  ok('T8', raceBad === 0, `last-team race: ${ROUNDS - raceBad} of ${ROUNDS} rounds had exactly one removal and left the user in a team`);
  ok('T8', firstBad === 0, `first-team race: ${ROUNDS - firstBad} of ${ROUNDS} rounds never left the user in no team through a lead`);

  // T9: public routes and buyers are not affected.
  const pub = await api('GET', `/api/events/${E.R2.id}`, {});
  ok('T9', pub.status === 200 && pub.body.event.team_id === T.R2.id, `public event in a team -> ${describe(pub)}, team_id ${pub.body?.event?.team_id === T.R2.id ? 'included' : 'missing'} (A13)`);
  const mine = await api('GET', `/api/orders/${E.R2.order}`, { token: buyer.token });
  ok('T9', mine.status === 200, `the buyer reads their order of a team event -> ${describe(mine)} (want 200)`);
  const tickets = await listAll('/api/me/tickets', buyer.token);
  ok('T9', tickets.items.filter((t) => t.event_id === E.R2.id).length >= 1, `the buyer lists their tickets of team events (${tickets.items.length} tickets)`);
}

function defaultOut() {
  const results = { pass: 0, fail: 0, skip: 0 };
  return {
    results,
    pass: (id, text) => { results.pass += 1; console.log(`PASS ${id} ${text}`); },
    fail: (id, text) => { results.fail += 1; console.log(`FAIL ${id} ${text}`); },
    skip: (id, text) => { results.skip += 1; console.log(`SKIP ${id} ${text}`); },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = defaultOut();
  await runTeamMatrix(out);
  console.log(`\n${out.results.pass} passed, ${out.results.fail} failed, ${out.results.skip} skipped on ${BASE_URL}`);
  process.exit(out.results.fail > 0 ? 1 : 0);
}
