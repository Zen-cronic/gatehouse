// Addendum A: events and teams: team_id on create and on change, by role.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, saveState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token; const U = (k) => S.users[k].id;
const tm = { ...S.teams, jazzKid: S.X.jazzKid }; const NOID = '00000000-0000-4000-8000-000000000000';
const evBody = (extra) => ({ title: 'J2 draft', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-07-01T10:00', ends_at_local: '2027-07-01T12:00', ...extra });
const mkEv = (u, team) => api('POST', `${O}/events`, { token: T(u), body: team === undefined ? evBody() : evBody({ team_id: team }) });
const mv = (u, ev, team, extra) => api('PATCH', `${O}/events/${ev}`, { token: T(u), body: { team_id: team, ...(extra || {}) } });
const okTeam = (r, team, st = 200) => r.status === st && r.json?.event?.team_id === team;

{ const P = 'Events: team_id on create'; let r;
  expect(P, 'owner: team of another org', await mkEv('own', S.org2.team), 404, 'not_found');
  expect(P, 'owner: unknown team', await mkEv('own', NOID), 404, 'not_found');
  expect(P, 'staff no team: team of another org', await mkEv('sn', S.org2.team), 404, 'not_found');
  expect(P, 'team member: team of another org', await mkEv('mm', S.org2.team), 404, 'not_found');
  expect(P, 'other-org owner creates event in own org with our team', await api('POST', `/orgs/${S.org2.id}/events`, { token: T('xo'), body: evBody({ team_id: tm.tor }) }), 404, 'not_found');
  check(P, 'member of Music creates on Music -> 201 with team_id', okTeam(await mkEv('mm', tm.music), tm.music, 201));
  check(P, 'member of Music creates on Jazz (covered, down)', okTeam(await mkEv('mm', tm.jazz), tm.jazz, 201));
  check(P, 'member of Music creates with no team_id -> team_id null', okTeam(await mkEv('mm'), null, 201));
  check(P, 'member of Music creates with team_id null', okTeam(await mkEv('mm', null), null, 201));
  r = await mkEv('mm', tm.sports); note(`OPEN create on uncovered sibling team (mm -> Sports): ${r.status} ${r.code || ''}`); check(P, 'member of Music creating on Sports is refused', [403, 404].includes(r.status), r.text.slice(0, 150));
  r = await mkEv('mm', tm.tor); note(`OPEN create on uncovered ancestor team (mm -> Toronto): ${r.status} ${r.code || ''}`); check(P, 'member of Music creating on Toronto is refused', [403, 404].includes(r.status), r.text.slice(0, 150));
  r = await mkEv('lj', tm.music); check(P, 'lead of Jazz creating on Music (up) is refused', [403, 404].includes(r.status), r.text.slice(0, 150));
  r = await mkEv('lt', tm.mtl); check(P, 'lead of Toronto creating on Montreal is refused', [403, 404].includes(r.status), r.text.slice(0, 150));
  check(P, 'lead of Jazz creates on deep descendant team', okTeam(await mkEv('lj', tm.jazzKid), tm.jazzKid, 201));
  check(P, 'multi-team user creates on Montreal (member there)', okTeam(await mkEv('mu', tm.mtl), tm.mtl, 201));
  check(P, 'multi-team user creates on Jazz (lead there)', okTeam(await mkEv('mu', tm.jazz), tm.jazz, 201));
  r = await mkEv('mu', tm.music); check(P, 'multi-team user creating on Music is refused', [403, 404].includes(r.status), r.text.slice(0, 150));
  check(P, 'staff in no team creates on Montreal', okTeam(await mkEv('sn', tm.mtl), tm.mtl, 201));
  check(P, 'staff in no team creates on Jazz', okTeam(await mkEv('sn', tm.jazz), tm.jazz, 201));
  check(P, 'owner-in-Sports creates on Montreal', okTeam(await mkEv('own2', tm.mtl), tm.mtl, 201));
  expect(P, 'non-member with team_id', await mkEv('buyer', tm.tor), 404, 'not_found');
  r = await mkEv('own', 123); note(`create with team_id 123 (wrong type) -> ${r.status} ${r.code || ''}`); check(P, 'wrong-type team_id is a 4xx', r.status === 400 || r.status === 404, r.text.slice(0, 150));
  const l = await listAll(`${O}/events`, T('ms'));
  check(P, 'new team events stay invisible to Sports member (list still only none-team + Sports)', l.items.every(e => e.team_id === null || e.team_id === tm.sports), l.items.map(e => e.team_id));
}

const E = {};
for (const [k, t] of [['m', tm.music], ['j', tm.jazz], ['s', tm.sports], ['t', tm.tor], ['n', undefined], ['q', tm.mtl]]) { const r = await mkEv('own', t); E[k] = r.json.event.id; }

{ const P = 'Events: changing team_id'; let r;
  check(P, 'owner: no team -> Music', okTeam(await mv('own', E.n, tm.music), tm.music));
  check(P, 'owner: Music -> no team (null)', okTeam(await mv('own', E.n, null), null));
  check(P, 'owner-in-Sports: Montreal -> Toronto', okTeam(await mv('own2', E.q, tm.tor), tm.tor));
  check(P, 'owner-in-Sports: back to Montreal', okTeam(await mv('own2', E.q, tm.mtl), tm.mtl));
  expect(P, 'owner: team of another org', await mv('own', E.m, S.org2.team), 404, 'not_found');
  expect(P, 'owner: unknown team', await mv('own', E.m, NOID), 404, 'not_found');
  check(P, 'lead of Music: Music -> Jazz (leads both)', okTeam(await mv('lm', E.m, tm.jazz), tm.jazz));
  check(P, 'lead of Music: Jazz -> Music', okTeam(await mv('lm', E.m, tm.music), tm.music));
  check(P, 'lead of Music: Music -> deep descendant', okTeam(await mv('lm', E.m, tm.jazzKid), tm.jazzKid));
  check(P, 'lead of Music: back to Music', okTeam(await mv('lm', E.m, tm.music), tm.music));
  expect(P, 'lead: move led event to no team', await mv('lm', E.m, null), 403, 'forbidden');
  expect(P, 'root lead: move led event to no team', await mv('lt', E.t, null), 403, 'forbidden');
  expect(P, 'lead of Music: Music -> Sports (does not lead new)', await mv('lm', E.m, tm.sports), 403, 'forbidden');
  expect(P, 'lead of Music: Music -> Toronto (ancestor)', await mv('lm', E.m, tm.tor), 403, 'forbidden');
  expect(P, 'lead of Music: Music -> Montreal', await mv('lm', E.m, tm.mtl), 403, 'forbidden');
  expect(P, 'lead of Music: no-team event -> Music (nobody leads no-team)', await mv('lm', E.n, tm.music), 403, 'forbidden');
  expect(P, 'root lead: no-team event -> Toronto', await mv('lt', E.n, tm.tor), 403, 'forbidden');
  expect(P, 'lead of Jazz: Jazz -> Music (does not lead new)', await mv('lj', E.j, tm.music), 403, 'forbidden');
  expect(P, 'lead of Toronto: Toronto -> Montreal', await mv('lt', E.t, tm.mtl), 403, 'forbidden');
  check(P, 'lead of Toronto: Sports -> Jazz (leads both branches)', okTeam(await mv('lt', E.s, tm.jazz), tm.jazz));
  check(P, 'lead of Toronto: back to Sports', okTeam(await mv('lt', E.s, tm.sports), tm.sports));
  expect(P, 'lead: team of another org (404 before 403/200)', await mv('lm', E.m, S.org2.team), 404, 'not_found');
  expect(P, 'lead: unknown team', await mv('lm', E.m, NOID), 404, 'not_found');
  expect(P, 'member of Music: Music -> Jazz', await mv('mm', E.m, tm.jazz), 403, 'forbidden');
  expect(P, 'member of Toronto: Toronto -> Music', await mv('mt', E.t, tm.music), 403, 'forbidden');
  expect(P, 'member: Music -> no team', await mv('mm', E.m, null), 403, 'forbidden');
  expect(P, 'member: no-team event -> Music', await mv('mm', E.n, tm.music), 403, 'forbidden');
  expect(P, 'staff in no team: Music -> Jazz', await mv('sn', E.m, tm.jazz), 403, 'forbidden');
  expect(P, 'staff in no team: no-team -> Music', await mv('sn', E.n, tm.music), 403, 'forbidden');
  expect(P, 'multi-team user: Montreal (member) -> Jazz (lead)', await mv('mu', E.q, tm.jazz), 403, 'forbidden');
  expect(P, 'multi-team user: Jazz (lead) -> Montreal (member)', await mv('mu', E.j, tm.mtl), 403, 'forbidden');
  check(P, 'multi-team user: Jazz -> JazzKid (leads both)', okTeam(await mv('mu', E.j, tm.jazzKid), tm.jazzKid));
  check(P, 'multi-team user: back to Jazz', okTeam(await mv('mu', E.j, tm.jazz), tm.jazz));
  expect(P, 'lead of Montreal: Montreal -> no team', await mv('lmo', E.q, null), 403, 'forbidden');
  expect(P, 'member of Music moves unseen Sports event', await mv('mm', E.s, tm.music), 404, 'not_found');
  expect(P, 'lead of Jazz moves unseen Music event into Jazz', await mv('lj', E.m, tm.jazz), 404, 'not_found');
  expect(P, 'lead of Montreal moves unseen Music event', await mv('lmo', E.m, tm.mtl), 404, 'not_found');
  r = await mv('mm', E.m, tm.jazz, { title: 'smuggled' });
  const g = await api('GET', `${O}/events/${E.m}`, { token: T('own') });
  check(P, 'member PATCH {title, team_id} -> 403 and title not changed', r.status === 403 && g.json.event.title === 'J2 draft' && g.json.event.team_id === tm.music, [r.status, g.json.event.title]);
  r = await api('PATCH', `${O}/events/${E.m}`, { token: T('mm'), body: { title: 'ok title' } });
  check(P, 'member PATCH title only -> 200, team_id kept', r.status === 200 && r.json.event.team_id === tm.music && r.json.event.title === 'ok title', r.text.slice(0, 150));
  r = await mv('mm', E.m, tm.music); note(`OPEN member PATCH team_id equal to current -> ${r.status} ${r.code || ''}`);
  r = await mv('sn', E.m, tm.music); note(`OPEN staff-no-team PATCH team_id equal to current -> ${r.status} ${r.code || ''}`);
  r = await mv('lm', E.n, null); note(`OPEN lead PATCH no-team event with team_id null (unchanged) -> ${r.status} ${r.code || ''}`);
  r = await mv('mm', E.m, 55); note(`member PATCH team_id wrong type -> ${r.status} ${r.code || ''}`);
  // access follows the event
  r = await mv('own', E.n, tm.mtl);
  check(P, 'after owner moves no-team event to Montreal: Music lead gets 404', (await api('GET', `${O}/events/${E.n}`, { token: T('lm') })).status === 404);
  check(P, '... and Montreal lead sees it', (await api('GET', `${O}/events/${E.n}`, { token: T('lmo') })).status === 200);
  await mv('own', E.n, null);
  // ledger follows the event's current team
  const before = (await api('GET', `${O}/ledger`, { token: T('lj') })).json.summary;
  await mv('own', S.events.mtl, tm.jazz);
  const mid = (await api('GET', `${O}/ledger`, { token: T('lj') })).json.summary;
  const lmoMid = await api('GET', `${O}/ledger`, { token: T('lmo') });
  await mv('own', S.events.mtl, tm.mtl);
  const after = (await api('GET', `${O}/ledger`, { token: T('lj') })).json.summary;
  check(P, 'lead ledger follows an event moved into their subtree (gross +4200), and back', mid.gross_cents === before.gross_cents + 4200 && after.gross_cents === before.gross_cents, [before, mid, after]);
  check(P, 'previous lead ledger loses the moved event (still 200, empty summary)', lmoMid.status === 200 && lmoMid.json.summary.gross_cents === 0 && lmoMid.json.items.length === 0, lmoMid.text.slice(0, 200));
}

{ const P = 'rule5/Leads refunds';
  expect(P, 'lead refunds already-void ticket in partially refunded order', await api('POST', `${O}/orders/${S.orders.sports.a.id}/refunds`, { token: T('lt'), headers: { 'Idempotency-Key': `ar-${S.run}` }, body: { ticket_ids: [S.orders.sports.a.tickets[0].id] } }), 409, 'already_refunded');
  expect(P, 'lead refund: ticket from another led order', await api('POST', `${O}/orders/${S.orders.sports.a.id}/refunds`, { token: T('lt'), headers: { 'Idempotency-Key': `ax-${S.run}` }, body: { ticket_ids: [S.orders.tor.b.tickets[0].id] } }), 400, 'validation_error');
  expect(P, 'lead refunds a staff member\'s own order on a led event (mm bought Sports)', await api('POST', `${O}/orders/${S.mmOwnSports.id}/refunds`, { token: T('lt'), headers: { 'Idempotency-Key': `amm-${S.run}` }, body: { ticket_ids: S.mmOwnSports.tickets } }), 201);
  expect(P, 'lead of nothing-in-common: other org lead refunds our order via their org path', await api('POST', `/orgs/${S.org2.id}/orders/${S.orders.jazz.b.id}/refunds`, { token: T('xs'), headers: { 'Idempotency-Key': `ax2-${S.run}` }, body: { ticket_ids: [S.orders.jazz.b.tickets[0].id] } }), 404, 'not_found');
  expect(P, 'lead cannot manage org members (not in rule 5)', await api('POST', `${O}/members`, { token: T('lt'), body: { email: S.users.outsider.email, role: 'staff' } }), 403, 'forbidden');
}
S.E = E; saveState('state', S);
summary();
