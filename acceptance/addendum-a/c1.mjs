// Addendum A: permission rules 1 to 9: who sees and manages which events, orders and door routes.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token;
const EV = ['none','tor','music','jazz','sports','mtl'];
const covers = { own: EV, own2: EV, sn: EV, f1: EV, lt: ['none','tor','music','jazz','sports'], mt: ['none','tor','music','jazz','sports'], lm: ['none','music','jazz'], mm: ['none','music','jazz'], lj: ['none','jazz'], ms: ['none','sports'], mu: ['none','jazz','mtl'], lmo: ['none','mtl'] };
const leads = { lt: ['tor','music','jazz','sports'], lm: ['music','jazz'], lj: ['jazz'], mu: ['jazz'], lmo: ['mtl'] };
const evKey = Object.fromEntries(Object.entries(S.events).map(([k, v]) => [v, k]));
const orderEv = {}; for (const k of EV) for (const o of Object.values(S.orders[k])) orderEv[o.id] = k;
const price = { none: 100, tor: 200, music: 300, jazz: 400, sports: 500, mtl: 600 };

// Routes table: shapes
{
  const P = 'routes';
  let r = await api('GET', `${O}/teams`, { token: T('mm') });
  check(P, 'GET teams as staff-in-team: 200 paginated with id,name,parent_team_id', r.status === 200 && Array.isArray(r.json.items) && 'next_cursor' in r.json && r.json.items.every(t => t.id && t.name && 'parent_team_id' in t), r.text.slice(0, 200));
  note(`GET teams as mm returns ${r.json?.items?.length} teams (org has 5)`);
  const ids = (r.json.items || []).map(t => t.id);
  check(P, 'GET teams lists all 5 org teams for any member', Object.values(S.teams).every(id => ids.includes(id)), ids);
  const jazz = r.json.items.find(t => t.id === S.teams.jazz);
  check(P, 'parent_team_id correct (jazz->music, tor->null)', jazz?.parent_team_id === S.teams.music && r.json.items.find(t => t.id === S.teams.tor)?.parent_team_id === null);
  check(P, 'teams oldest first', ids.indexOf(S.teams.tor) < ids.indexOf(S.teams.music) && ids.indexOf(S.teams.music) < ids.indexOf(S.teams.jazz));
  r = await api('GET', `${O}/teams?limit=2`, { token: T('sn') });
  check(P, 'GET teams ?limit=2 paginates', r.status === 200 && r.json.items.length === 2 && typeof r.json.next_cursor === 'string', r.text.slice(0, 200));
  const r2 = await api('GET', `${O}/teams?limit=2&cursor=${encodeURIComponent(r.json.next_cursor)}`, { token: T('sn') });
  check(P, 'GET teams cursor page 2', r2.status === 200 && r2.json.items.length === 2 && r2.json.items[0].id !== r.json.items[0].id, r2.text.slice(0, 200));
  expect(P, 'GET teams limit=0', await api('GET', `${O}/teams?limit=0`, { token: T('sn') }), 400, 'validation_error');
  expect(P, 'GET teams bad cursor', await api('GET', `${O}/teams?cursor=zzz`, { token: T('sn') }), 400, 'validation_error');
  expect(P, 'GET teams no token', await api('GET', `${O}/teams`), 401, 'unauthenticated');
  expect(P, 'GET teams non-member', await api('GET', `${O}/teams`, { token: T('buyer') }), 404, 'not_found');
  expect(P, 'GET teams other-org member', await api('GET', `${O}/teams`, { token: T('xo') }), 404, 'not_found');
  r = await api('GET', `${O}/teams/${S.teams.sports}/members`, { token: T('mm') });
  check(P, 'GET team members (any org member, sideways team): 200 list of {user, role}', r.status === 200 && r.json.items.length === 2 && r.json.items.every(m => m.user?.id && ['lead','member'].includes(m.role)) && 'next_cursor' in r.json, r.text.slice(0, 300));
  check(P, 'team member user has no password/token fields', r.status === 200 && r.json.items.every(m => !('password' in m.user) && !('password_hash' in m.user) && !('token' in m.user)));
  r = await api('GET', `${O}/teams/${S.teams.jazz}/members`, { token: T('sn') });
  const roles = Object.fromEntries((r.json?.items || []).map(m => [m.user.id, m.role]));
  check(P, 'jazz members: lj lead, mu lead', roles[S.users.lj.id] === 'lead' && roles[S.users.mu.id] === 'lead' && Object.keys(roles).length === 2, roles);
  expect(P, 'GET team members non-member', await api('GET', `${O}/teams/${S.teams.jazz}/members`, { token: T('buyer') }), 404, 'not_found');
  expect(P, 'GET team members no token', await api('GET', `${O}/teams/${S.teams.jazz}/members`), 401, 'unauthenticated');
  expect(P, 'GET members of other-org team via own org path', await api('GET', `${O}/teams/${S.org2.team}/members`, { token: T('own') }), 404, 'not_found');
  expect(P, 'GET members of unknown team', await api('GET', `${O}/teams/00000000-0000-4000-8000-000000000000/members`, { token: T('own') }), 404, 'not_found');
  expect(P, 'GET team members ?limit=1 paginates', await api('GET', `${O}/teams/${S.teams.jazz}/members?limit=1`, { token: T('sn') }), 200);
}

// team_id on every event object
{
  const P = 'event.team_id';
  let r = await api('GET', `${O}/events/${S.events.jazz}`, { token: T('own') });
  check(P, 'org GET event has team_id', r.json?.event?.team_id === S.teams.jazz, r.text.slice(0, 200));
  r = await api('GET', `${O}/events/${S.events.none}`, { token: T('own') });
  check(P, 'org GET no-team event has team_id null', r.json?.event && 'team_id' in r.json.event && r.json.event.team_id === null);
  r = await api('GET', `/events/${S.events.jazz}`);
  check(P, 'public GET event has team_id', r.json?.event?.team_id === S.teams.jazz, r.text.slice(0, 200));
  r = await listAll(`/events?org=${S.slug}`);
  check(P, 'public list events all carry team_id', r.items.length === 6 && r.items.every(e => 'team_id' in e) && r.items.find(e => e.id === S.events.mtl)?.team_id === S.teams.mtl, r.items.length);
  r = await listAll(`${O}/events`, T('own'));
  check(P, 'org list events all carry team_id', r.items.length === 6 && r.items.every(e => 'team_id' in e));
}

// Visibility matrix (rules 2,3,4,6,7,8)
for (const [u, cov] of Object.entries(covers)) {
  const P = ['own','own2'].includes(u) ? 'rule2 owners' : ['sn','f1'].includes(u) ? 'rule3 staff no team' : 'rules4/6/7/8 visibility';
  let l = await listAll(`${O}/events`, T(u));
  const seen = l.items.map(e => evKey[e.id]).sort();
  check(P, `${u}: org event list = [${[...cov].sort()}]`, l.status === 200 && JSON.stringify(seen) === JSON.stringify([...cov].sort()), seen);
  l = await listAll(`${O}/orders`, T(u));
  const oseen = [...new Set(l.items.map(o => evKey[o.event_id]))].sort();
  check(P, `${u}: org order list filtered to covered events (${cov.length * 4} orders)`, l.status === 200 && JSON.stringify(oseen) === JSON.stringify([...cov].sort()) && l.items.length === cov.length * 4, { oseen, n: l.items.length });
  const bad = [];
  for (const k of EV) {
    const want = cov.includes(k) ? 200 : 404;
    const e = S.events[k];
    for (const [name, path] of [['event', `${O}/events/${e}`], ['attendees', `${O}/events/${e}/attendees`], ['csv', `${O}/events/${e}/attendees.csv`], ['order', `/orders/${S.orders[k].a.id}`]]) {
      const r = await api('GET', path, { token: T(u) });
      if (r.status !== want || (want === 404 && r.code !== 'not_found')) bad.push(`${name}:${k} got ${r.status} ${r.code || ''} want ${want}`);
    }
  }
  check(P, `${u}: GET event/attendees/csv/order across 6 events (200 covered, 404 not)`, bad.length === 0, bad);
}

// Rule 9
{
  const P = 'rule9 public+buyers';
  let r = await listAll(`/events?org=${S.slug}`, T('mm'));
  check(P, 'public list with team-staff token shows all 6 published', r.items.length === 6, r.items.length);
  expect(P, 'public GET uncovered event with team-staff token', await api('GET', `/events/${S.events.sports}`, { token: T('mm') }), 200);
  // mm buys on sports (not covered)
  r = await api('POST', `/events/${S.events.sports}/orders`, { token: T('mm'), headers: { 'Idempotency-Key': `mm-own-${S.run}` }, body: { items: [{ ticket_type_id: S.tts.sports, quantity: 1 }] } });
  expect(P, 'team staff buys ticket for uncovered event', r, 201);
  const oid = r.json?.order?.id;
  expect(P, 'buyer (team staff) GETs own order on uncovered event', await api('GET', `/orders/${oid}`, { token: T('mm') }), 200);
  r = await api('POST', `/orders/${oid}/pay`, { token: T('mm'), body: { card_number: '4242424242424242' } });
  expect(P, 'buyer (team staff) pays own order on uncovered event', r, 200);
  S.mmOwnSports = { id: oid, tickets: (r.json?.tickets || []).map(t => t.id) };
  r = await listAll('/me/orders', T('mm'));
  check(P, '/me/orders includes it', r.items.some(o => o.id === oid));
  r = await listAll('/me/tickets', T('mm'));
  check(P, '/me/tickets includes its ticket', r.items.some(t => t.order_id === oid));
  r = await api('POST', `/events/${S.events.mtl}/orders`, { token: T('mm'), headers: { 'Idempotency-Key': `mm-own2-${S.run}` }, body: { items: [{ ticket_type_id: S.tts.mtl, quantity: 1 }] } });
  expect(P, 'buyer (team staff) cancels own pending order on uncovered event', await api('POST', `/orders/${r.json?.order?.id}/cancel`, { token: T('mm') }), 200);
  r = await listAll(`${O}/orders`, T('mm'));
  check(P, "mm's own uncovered-event orders are NOT in the org order list (list filtered)", !r.items.some(o => o.id === oid), 'present');
  expect(P, 'public cover route for uncovered event unaffected (404 no cover / 200)', { status: [200, 404].includes((await api('GET', `/events/${S.events.sports}/cover`, { token: T('mm') })).status) ? 200 : 0, text: '' }, 200);
}

// Rule 8: 404 on every kind of mutating route for unseen events; nothing mutated
{
  const P = 'rule8 404 on routes';
  const csv = () => { const f = new FormData(); f.append('file', new Blob(['email,name,ticket_type\nz@example.com,Zed,GA\n'], { type: 'text/csv' }), 'a.csv'); return f; };
  const png = () => { const f = new FormData(); f.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'a.png'); return f; };
  for (const [u, k] of [['mm', 'sports'], ['mm', 'tor'], ['lm', 'tor'], ['lj', 'music'], ['lt', 'mtl'], ['mu', 'music']]) {
    const e = `${O}/events/${S.events[k]}`; const bad = [];
    const calls = [
      ['PATCH event', 'PATCH', e, { body: { title: 'hacked' } }],
      ['PATCH event team_id', 'PATCH', e, { body: { team_id: S.teams.jazz } }],
      ['publish', 'POST', `${e}/publish`, {}],
      ['cancel', 'POST', `${e}/cancel`, {}],
      ['POST ticket-type', 'POST', `${e}/ticket-types`, { body: { name: 'X', price_cents: 1, quantity: 1 } }],
      ['PATCH ticket-type', 'PATCH', `${e}/ticket-types/${S.tts[k]}`, { body: { name: 'hacked' } }],
      ['check-in', 'POST', `${e}/check-in`, { body: { code: S.orders[k].c.tickets[0].code } }],
      ['attendees?q', 'GET', `${e}/attendees?q=j2`, {}],
      ['import', 'POST', `${e}/attendees/import`, { body: csv(), raw: true }],
      ['csv', 'GET', `${e}/attendees.csv`, {}],
      ['cover PUT', 'PUT', `${e}/cover`, { body: png(), raw: true }],
      ['GET order', 'GET', `/orders/${S.orders[k].p.id}`, {}],
      ['pay other order', 'POST', `/orders/${S.orders[k].p.id}/pay`, { body: { card_number: '4242424242424242' } }],
      ['cancel other order', 'POST', `/orders/${S.orders[k].p.id}/cancel`, {}],
      ['refund', 'POST', `${O}/orders/${S.orders[k].b.id}/refunds`, { body: { ticket_ids: [S.orders[k].b.tickets[0].id] }, headers: { 'Idempotency-Key': `r8-${u}-${k}-${S.run}` } }],
      ['invalid body (404 before 400)', 'PATCH', e, { body: { title: 12345, timezone: 'Nope/Zone' } }],
    ];
    for (const [name, m, p, opt] of calls) {
      const r = await api(m, p, { token: T(u), ...opt });
      if (r.status !== 404 || r.code !== 'not_found') bad.push(`${name}: ${r.status} ${r.text.slice(0, 120)}`);
    }
    check(P, `${u} on uncovered event '${k}': ${calls.length} route kinds all 404 not_found`, bad.length === 0, bad);
  }
  // nothing mutated
  let r = await api('GET', `${O}/events/${S.events.sports}`, { token: T('own') });
  check(P, 'uncovered events untouched after the 404s', r.json?.event?.title === 'Ev sports' && r.json.event.status === 'published' && r.json.event.cover_url === null && r.json.ticket_types.length === 1 && r.json.ticket_types[0].name === 'GA', r.text.slice(0, 300));
  r = await api('GET', `/orders/${S.orders.sports.p.id}`, { token: T('buyer') });
  check(P, "buyer's pending order untouched", r.json?.order?.status === 'pending', r.text.slice(0, 100));
  // covered-but-not-theirs order: 403 (original rule) for staff who cover the event
  expect(P, 'pay order of covered event not theirs (mm, music)', await api('POST', `/orders/${S.orders.music.p.id}/pay`, { token: T('mm'), body: { card_number: '4242424242424242' } }), 403, 'forbidden');
  expect(P, 'cancel order of covered event not theirs (mm, jazz - inherited down)', await api('POST', `/orders/${S.orders.jazz.p.id}/cancel`, { token: T('mm') }), 403, 'forbidden');
  expect(P, 'cancel event covered by staff member (mm, music) stays 403', await api('POST', `${O}/events/${S.events.music}/cancel`, { token: T('mm') }), 403, 'forbidden');
  expect(P, 'cancel event by its lead (lm, music): cancel not in rule 5', await api('POST', `${O}/events/${S.events.music}/cancel`, { token: T('lm') }), 403, 'forbidden');
  // check-in with code from an uncovered event through a covered event path
  expect(P, 'check-in uncovered ticket code via covered event path', await api('POST', `${O}/events/${S.events.music}/check-in`, { token: T('mm'), body: { code: S.orders.sports.c.tickets[0].code } }), 404, 'not_found');
}

// Rule 6: positive management on covered events
{
  const P = 'rule6 member manages covered';
  let r = await api('PATCH', `${O}/events/${S.events.jazz}`, { token: T('mm'), body: { description: 'edited by mm' } });
  check(P, 'member of Music PATCHes Jazz event (down the tree) -> 200, team_id kept', r.status === 200 && r.json.event.description === 'edited by mm' && r.json.event.team_id === S.teams.jazz, r.text.slice(0, 200));
  r = await api('POST', `${O}/events/${S.events.jazz}/check-in`, { token: T('mm'), body: { code: S.orders.jazz.c.tickets[0].code } });
  expect(P, 'member of Music checks in a Jazz ticket', r, 200);
  r = await api('POST', `${O}/events/${S.events.none}/ticket-types`, { token: T('ms'), body: { name: 'VIP', price_cents: 5000, quantity: 5 } });
  expect(P, 'team member adds ticket type on no-team event', r, 201);
  r = await api('POST', `${O}/events/${S.events.mtl}/check-in`, { token: T('mu'), body: { code: S.orders.mtl.c.tickets[0].code } });
  expect(P, 'multi-team user (member in Montreal) checks in Montreal ticket', r, 200);
  r = await api('POST', `${O}/events/${S.events.sports}/publish`, { token: T('mt'), });
  expect(P, 'member of root Toronto publishes (no-op) Sports event', r, 200);
  r = await api('POST', `${O}/events/${S.events.mtl}/check-in`, { token: T('sn'), body: { code: S.orders.mtl.c.tickets[1].code } });
  expect('rule3 staff no team', 'staff in no team checks in on a team event', r, 200);
}

// Ledger + refunds (rule 5, Leads)
async function ledgerCheck(P, u, led, tag) {
  const l = await listAll(`${O}/ledger`, T(u));
  if (l.status !== 200) { check(P, `${u} ledger ${tag}: 200`, false, `got ${l.status} ${l.r.text.slice(0,150)}`); return; }
  const evs = [...new Set(l.items.map(i => orderEv[i.order_id] || '?'))].sort();
  check(P, `${u} ledger ${tag}: entries only for [${[...led].sort()}]`, JSON.stringify(evs) === JSON.stringify([...led].sort()), evs);
  const gross = l.items.filter(i => i.type === 'payment').reduce((a, i) => a + i.amount_cents, 0);
  const ref = l.items.filter(i => i.type === 'refund').reduce((a, i) => a + i.amount_cents, 0);
  const s = l.r.json.summary;
  check(P, `${u} ledger ${tag}: summary matches the same entries (gross ${gross}, refunded ${ref})`, s && s.gross_cents === gross && s.refunded_cents === ref && s.net_cents === gross - ref, s);
  return { gross, ref, n: l.items.length };
}
{
  const P = 'rule5/Leads ledger';
  for (const [u, led] of Object.entries(leads)) {
    const x = await ledgerCheck(P, u, led, 'before refunds');
    const expectGross = led.reduce((a, k) => a + 7 * price[k], 0) + (led.includes('sports') ? 500 : 0);
    check(P, `${u} ledger gross = expected ${expectGross}`, x?.gross === expectGross, x);
  }
  for (const u of ['own', 'own2']) await ledgerCheck('rule2 owners', u, EV, '(owner sees all)');
  for (const u of ['mm', 'ms', 'mt', 'sn']) expect(P, `non-lead staff ${u} ledger`, await api('GET', `${O}/ledger`, { token: T(u) }), 403, 'forbidden');
  expect(P, 'non-member ledger', await api('GET', `${O}/ledger`, { token: T('buyer') }), 404, 'not_found');
  // pagination: summary constant over pages
  const p1 = await api('GET', `${O}/ledger?limit=2`, { token: T('lj') });
  const p2 = await api('GET', `${O}/ledger?limit=2&cursor=${encodeURIComponent(p1.json?.next_cursor || '')}`, { token: T('lj') });
  check(P, 'lead ledger paginates; summary same on each page and covers whole led set', p1.status === 200 && p2.status === 200 && p1.json.items.length === 2 && JSON.stringify(p1.json.summary) === JSON.stringify(p2.json.summary) && p1.json.summary.gross_cents === 2800, [p1.text.slice(0, 200), p2.text.slice(0, 200)]);
}
{
  const P = 'rule5/Leads refunds';
  const rf = (u, k, o, i, key) => api('POST', `${O}/orders/${S.orders[k][o].id}/refunds`, { token: T(u), headers: { 'Idempotency-Key': key || `rf-${u}-${k}-${o}-${i}-${S.run}` }, body: { ticket_ids: [S.orders[k][o].tickets[i].id] } });
  let r = await rf('lm', 'jazz', 'a', 0);
  check(P, 'lead of Music refunds Jazz order (subtree) -> 201 {refund, order}', r.status === 201 && r.json.refund && r.json.order?.status === 'partially_refunded', r.text.slice(0, 300));
  const again = await rf('lm', 'jazz', 'a', 0);
  check(P, 'lead refund idempotent replay returns same response', again.status === 201 && again.text === r.text, again.text.slice(0, 200));
  expect(P, 'lead of Jazz refunds Jazz order', await rf('lj', 'jazz', 'a', 1), 201);
  expect(P, 'multi-team user (lead Jazz) refunds Jazz order', await rf('mu', 'jazz', 'a', 2), 201);
  expect(P, 'lead of Toronto refunds Sports order', await rf('lt', 'sports', 'a', 0), 201);
  expect(P, 'lead of Toronto refunds Toronto order', await rf('lt', 'tor', 'a', 0), 201);
  expect(P, 'lead of Montreal refunds Montreal order', await rf('lmo', 'mtl', 'a', 0), 201);
  expect(P, 'lead of Jazz refunds Music order (up)', await rf('lj', 'music', 'a', 0), 404, 'not_found');
  expect(P, 'lead of Music refunds Sports order (sideways)', await rf('lm', 'sports', 'a', 1), 404, 'not_found');
  expect(P, 'lead of Music refunds Toronto order (up)', await rf('lm', 'tor', 'a', 1), 404, 'not_found');
  expect(P, 'lead of Toronto refunds Montreal order (other root)', await rf('lt', 'mtl', 'a', 1), 404, 'not_found');
  expect(P, 'lead refunds no-team event order (covers, nobody leads)', await rf('lm', 'none', 'a', 0), 403, 'forbidden');
  expect(P, 'root lead refunds no-team event order', await rf('lt', 'none', 'a', 0), 403, 'forbidden');
  expect(P, 'multi-team user refunds Montreal order (member there, lead elsewhere)', await rf('mu', 'mtl', 'a', 1), 403, 'forbidden');
  expect(P, 'member refunds covered order', await rf('mm', 'music', 'a', 0), 403, 'forbidden');
  expect(P, 'member refunds uncovered order', await rf('mm', 'sports', 'a', 1), 404, 'not_found');
  expect(P, 'staff in no team refunds', await rf('sn', 'music', 'a', 0), 403, 'forbidden');
  expect('rule2 owners', 'owner-in-Sports refunds Montreal order', await rf('own2', 'mtl', 'a', 2), 201);
  expect('rule2 owners', 'owner refunds no-team order', await rf('own', 'none', 'a', 1), 201);
  expect(P, 'lead refund without Idempotency-Key', await api('POST', `${O}/orders/${S.orders.jazz.b.id}/refunds`, { token: T('lj'), body: { ticket_ids: [S.orders.jazz.b.tickets[0].id] } }), 400, 'validation_error');
  expect(P, 'lead refund of checked-in ticket', await rf('lj', 'jazz', 'c', 0), 409, 'ticket_checked_in');
  expect(P, 'lead refund already-refunded ticket', await rf('lj', 'jazz', 'a', 0, `again-${S.run}`), 409, 'already_refunded');
  // lead refunds mm's own order on Sports via lt
  const P2 = 'rule5/Leads ledger';
  const exp = { lt: { g: 7 * (200 + 300 + 400 + 500) + 500, r: 1200 + 500 + 200 }, lm: { g: 7 * 700, r: 1200 }, lj: { g: 2800, r: 1200 }, mu: { g: 2800, r: 1200 }, lmo: { g: 4200, r: 1200 } };
  for (const [u, led] of Object.entries(leads)) {
    const x = await ledgerCheck(P2, u, led, 'after refunds');
    check(P2, `${u} ledger after refunds: gross ${exp[u].g}, refunded ${exp[u].r}`, x?.gross === exp[u].g && x?.ref === exp[u].r, x);
  }
  const x = await ledgerCheck('rule2 owners', 'own2', EV, 'after refunds');
  check('rule2 owners', 'owner-in-team summary covers the whole org', x?.gross === 7 * 2100 + 500 && x?.ref === 1200 + 500 + 200 + 1200 + 100, x);
}
summary();
import('./lib.mjs').then(m => m.saveState('state', S));
