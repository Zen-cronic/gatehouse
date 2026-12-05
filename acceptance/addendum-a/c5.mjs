// Addendum A: constraints (depth, cycles, non-empty teams) and the team routes' error codes.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, saveState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token; const U = (k) => S.users[k].id;
const tm = S.teams; const E = S.E; const NOID = '00000000-0000-4000-8000-000000000000';
const evKey = Object.fromEntries(Object.entries(S.events).map(([k, v]) => [v, k]));
const seen = async (u) => { const l = await listAll(`${O}/events`, T(u)); return l.status === 200 ? [...new Set(l.items.map(e => evKey[e.id]).filter(Boolean))].sort().join(',') : `status ${l.status}`; };
const mk = (u, name, parent) => api('POST', `${O}/teams`, { token: T(u), body: parent === undefined ? { name } : { name, parent_team_id: parent } });
const add = (u, team, user, role) => api('POST', `${O}/teams/${team}/members`, { token: T(u), body: { user_id: user, role } });
const rm = (u, team, user) => api('DELETE', `${O}/teams/${team}/members/${user}`, { token: T(u) });
const patch = (u, team, body) => api('PATCH', `${O}/teams/${team}`, { token: T(u), body });
const mv = (u, ev, team) => api('PATCH', `${O}/events/${ev}`, { token: T(u), body: { team_id: team } });
let r, l;

{ const P = 'rule2 owner role vs teams';
  await add('own', tm.mtl, U('f2'), 'member');
  check(P, 'staff f2 in Montreal only: limited', (await seen('f2')) === 'mtl,none', await seen('f2'));
  r = await api('PATCH', `${O}/members/${U('f2')}`, { token: T('own'), body: { role: 'owner' } });
  check(P, 'promoted to owner while in a team: sees everything', r.status === 200 && (await seen('f2')) === 'jazz,mtl,music,none,sports,tor', await seen('f2'));
  l = await api('GET', `${O}/ledger`, { token: T('f2') }); const full = (await api('GET', `${O}/ledger`, { token: T('own') })).json.summary;
  check(P, 'promoted owner ledger = whole org', l.status === 200 && JSON.stringify(l.json.summary) === JSON.stringify(full), l.json?.summary);
  r = await api('PATCH', `${O}/members/${U('f2')}`, { token: T('own'), body: { role: 'staff' } });
  check(P, 'demoted to staff: team limits apply again', r.status === 200 && (await seen('f2')) === 'mtl,none', await seen('f2'));
  expect(P, 'demoted: ledger (member, not lead)', await api('GET', `${O}/ledger`, { token: T('f2') }), 403, 'forbidden');
  await rm('own', tm.mtl, U('f2'));
}

{ const P = 'Lead of two disjoint teams';
  await add('own', tm.sports, U('f2'), 'lead'); await add('own', tm.mtl, U('f2'), 'lead');
  check(P, 'covers the union', (await seen('f2')) === 'mtl,none,sports', await seen('f2'));
  l = await listAll(`${O}/ledger`, T('f2')); const orderEv = {}; for (const k of Object.keys(S.orders)) for (const o of Object.values(S.orders[k])) orderEv[o.id] = k; orderEv[S.mmOwnSports.id] = 'sports';
  const evs = [...new Set(l.items.map(i => orderEv[i.order_id] || '?'))].sort().join(',');
  const g = l.items.filter(i => i.type === 'payment').reduce((a, i) => a + i.amount_cents, 0), rf = l.items.filter(i => i.type === 'refund').reduce((a, i) => a + i.amount_cents, 0);
  check(P, 'ledger = entries of both led teams, summary matches', evs === 'mtl,sports' && l.r.json.summary.gross_cents === g && l.r.json.summary.refunded_cents === rf && g === 3500 + 500 + 4200, [evs, l.r.json.summary]);
  r = await mv('f2', E.s, tm.mtl); check(P, 'moves event Sports -> Montreal (leads both through different teams)', r.status === 200 && r.json.event.team_id === tm.mtl, r.text.slice(0, 150));
  r = await mv('f2', E.s, tm.sports); check(P, 'and back', r.status === 200, r.status);
  expect(P, 'cannot move it to Music', await mv('f2', E.s, tm.music), 403, 'forbidden');
  r = await add('f2', tm.mtl, U('ms'), 'member'); expect(P, 'adds a Sports member to Montreal (user already in a team of their subtrees)', r, 201);
  await rm('own', tm.mtl, U('ms'));
  await rm('own', tm.sports, U('f2')); await rm('own', tm.mtl, U('f2'));
}

{ const P = 'rule8 after losing access: idempotent replay';
  const key = `rf-mu-jazz-a-2-${S.run}`; const body = { ticket_ids: [S.orders.jazz.a.tickets[2].id] };
  r = await api('POST', `${O}/orders/${S.orders.jazz.a.id}/refunds`, { token: T('mu'), headers: { 'Idempotency-Key': key }, body });
  check(P, 'baseline: lead replays own refund key -> 201', r.status === 201, r.status);
  await rm('own', tm.jazz, U('mu'));
  r = await api('POST', `${O}/orders/${S.orders.jazz.a.id}/refunds`, { token: T('mu'), headers: { 'Idempotency-Key': key }, body });
  check(P, 'after removal from Jazz, replay of the old key is 404 (event no longer visible)', r.status === 404 && r.code === 'not_found', `${r.status} ${r.text.slice(0, 150)}`);
  expect(P, 'and GET of that order', await api('GET', `/orders/${S.orders.jazz.a.id}`, { token: T('mu') }), 404, 'not_found');
  await add('own', tm.jazz, U('mu'), 'member');
  r = await api('POST', `${O}/orders/${S.orders.jazz.a.id}/refunds`, { token: T('mu'), headers: { 'Idempotency-Key': key }, body });
  check(P, 'as plain member of Jazz, replay of the old lead key is 403', r.status === 403, `${r.status} ${r.text.slice(0, 150)}`);
  await rm('own', tm.jazz, U('mu')); await add('own', tm.jazz, U('mu'), 'lead');
}

{ const P = 'rule6 positives (import, cover, lists)';
  const f = new FormData(); f.append('file', new Blob(['email,name,ticket_type\nimp@example.com,Imp,GA\n'], { type: 'text/csv' }), 'a.csv');
  r = await api('POST', `${O}/events/${S.events.jazz}/attendees/import`, { token: T('mm'), body: f, raw: true });
  check(P, 'member of Music imports attendees on Jazz event', r.status === 200 && r.json.imported === 1, r.text.slice(0, 150));
  const p = new FormData(); p.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'a.png');
  r = await api('PUT', `${O}/events/${S.events.music}/cover`, { token: T('lm'), body: p, raw: true });
  check(P, 'lead of Music uploads cover on Music event', r.status === 200 && r.json.cover_url, r.text.slice(0, 150));
  r = await api('GET', `${O}/orders?limit=3`, { token: T('mm') });
  check(P, 'filtered org order list paginates (limit 3, cursor, only covered)', r.status === 200 && r.json.items.length === 3 && r.json.next_cursor && r.json.items.every(o => ['none', 'music', 'jazz'].includes(evKey[o.event_id])), r.text.slice(0, 100));
  l = await listAll(`${O}/orders?limit=5`, T('mm')); check(P, 'walking the cursor yields exactly the covered orders (12), no duplicates', l.items.length === 12 && new Set(l.items.map(o => o.id)).size === 12 && l.items.every(o => ['none', 'music', 'jazz'].includes(evKey[o.event_id])), l.items.length);
  l = await listAll(`${O}/events?limit=2`, T('ms')); check(P, 'filtered event list paginates without leaking', l.items.every(e => e.team_id === null || e.team_id === tm.sports) && new Set(l.items.map(e => e.id)).size === l.items.length, l.items.length);
  r = await api('GET', `${O}/teams/${tm.tor}/members?limit=1`, { token: T('ms') }); const r2 = await api('GET', `${O}/teams/${tm.tor}/members?limit=1&cursor=${encodeURIComponent(r.json?.next_cursor || '')}`, { token: T('ms') });
  check('routes', 'team member list cursor works', r.status === 200 && r.json.items.length === 1 && r2.status === 200 && r2.json.items.length === 1 && r2.json.items[0].user.id !== r.json.items[0].user.id && r2.json.next_cursor === null, [r.text.slice(0, 80), r2.text.slice(0, 80)]);
}

{ const P = 'robustness (4xx, never 500)'; const bad = [];
  const tries = [
    ['GET', `${O}/teams/not-a-uuid/members`, 'own', undefined], ['DELETE', `${O}/teams/not-a-uuid`, 'own', undefined], ['PATCH', `${O}/teams/not-a-uuid`, 'own', { name: 'x' }],
    ['POST', `${O}/teams/${tm.music}/members`, 'own', { user_id: 'abc', role: 'member' }], ['POST', `${O}/teams/${tm.music}/members`, 'own', { user_id: 12, role: 'member' }],
    ['POST', `${O}/teams/${tm.music}/members`, 'own', { user_id: U('sn'), role: ['lead'] }], ['POST', `${O}/teams/${tm.music}/members`, 'own', [1, 2]],
    ['DELETE', `${O}/teams/${tm.music}/members/not-a-uuid`, 'own', undefined], ['POST', `${O}/teams`, 'own', { name: 'x', parent_team_id: 'abc' }], ['POST', `${O}/teams`, 'own', { name: 'x', parent_team_id: { a: 1 } }],
    ['POST', `${O}/teams`, 'own', { name: 'A'.repeat(200000) }], ['POST', `${O}/teams`, 'own', { name: null }], ['POST', `${O}/teams`, 'own', 'null'], ['POST', `${O}/teams`, 'own', { name: 'x\u0000y' }],
    ['PATCH', `${O}/teams/${tm.music}`, 'own', { parent_team_id: 'abc' }], ['PATCH', `${O}/events/${E.m}`, 'own', { team_id: 'abc' }], ['PATCH', `${O}/events/${E.m}`, 'own', { team_id: { x: 1 } }],
    ['POST', `${O}/events`, 'own', { title: 'x', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-07-01T10:00', ends_at_local: '2027-07-01T12:00', team_id: [tm.tor] }],
  ];
  for (const [m, p, u, b] of tries) { const x = await api(m, p, { token: T(u), body: b }); if (x.status >= 500 || x.status < 400 || !x.code) bad.push(`${m} ${p.replace(O, '')} ${JSON.stringify(b)?.slice(0, 50)} -> ${x.status} ${x.text.slice(0, 80)}`); else if (!['validation_error', 'not_found', 'payload_too_large'].includes(x.code)) bad.push(`${m} ${p.replace(O, '')} -> ${x.status} ${x.code}`); }
  check(P, `${tries.length} malformed team/team_id inputs all give 4xx with the spec error body`, bad.length === 0, bad);
  r = await mk('own', ''); note(`POST team name "" -> ${r.status} ${r.code || ''}`); if (r.status === 201) await api('DELETE', `${O}/teams/${r.json.team.id}`, { token: T('own') });
  r = await api('POST', `${O}/teams`, { token: T('own'), body: { name: 'Extra', bogus: 1 } }); note(`POST team with unexpected field -> ${r.status} ${r.code || ''}`); if (r.status === 201) await api('DELETE', `${O}/teams/${r.json.team.id}`, { token: T('own') });
}

{ const P = 'small no-ops and self-service';
  r = await patch('own', tm.music, { parent_team_id: tm.tor }); check(P, 'PATCH team to its current parent -> 200', r.status === 200 && r.json.team.parent_team_id === tm.tor, r.text.slice(0, 120));
  r = await patch('own', tm.mtl, { parent_team_id: null }); check(P, 'PATCH root to null parent -> 200', r.status === 200 && r.json.team.parent_team_id === null, r.text.slice(0, 120));
  r = await add('lm', tm.jazz, U('lm'), 'member'); check(P, 'lead adds themself to a team in their subtree -> 201', r.status === 201, `${r.status} ${r.text.slice(0, 100)}`);
  r = await rm('lm', tm.jazz, U('lm')); check(P, 'lead removes themself from it again (not their last team) -> 204', r.status === 204, r.status);
  // cancelled event and team_not_empty
  r = await mk('own', 'CancelT'); const ct = r.json.team.id;
  r = await api('POST', `${O}/events`, { token: T('own'), body: { title: 'c', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-07-01T10:00', ends_at_local: '2027-07-01T12:00', team_id: ct } }); const ce = r.json.event.id;
  await api('POST', `${O}/events/${ce}/cancel`, { token: T('own') });
  r = await api('DELETE', `${O}/teams/${ct}`, { token: T('own') }); note(`OPEN delete team whose only event is cancelled -> ${r.status} ${r.code || ''}`);
  r = await mv('own', ce, null); note(`OPEN owner moves a cancelled event to no team -> ${r.status} ${r.code || ''}`);
}

{ const P = 'races (a few rounds, two requests each)'; let cyc = 0, deep = 0, dup = [], last = 0; const N = 4;
  r = await mk('own', 'RA'); const A = r.json.team.id; r = await mk('own', 'RB'); const B = r.json.team.id;
  for (let i = 0; i < N; i++) {
    const [x, y] = await Promise.all([patch('own', A, { parent_team_id: B }), patch('own2', B, { parent_team_id: A })]);
    const t = (await listAll(`${O}/teams?limit=100`, T('own'))).items; const pa = t.find(z => z.id === A).parent_team_id, pb = t.find(z => z.id === B).parent_team_id;
    if (pa === B && pb === A) cyc++; if (x.status >= 500 || y.status >= 500) cyc += 100;
    await patch('own', A, { parent_team_id: null }); await patch('own', B, { parent_team_id: null });
  }
  check(P, `concurrent A-under-B and B-under-A never forms a cycle (${N} rounds)`, cyc === 0, cyc);
  // depth race: P1>P2>P3 ; Q1>Q2 ; move Q1 under P3 while adding child under Q2
  r = await mk('own', 'P1'); const P1 = r.json.team.id; r = await mk('own', 'P2', P1); const P2 = r.json.team.id; r = await mk('own', 'P3', P2); const P3 = r.json.team.id;
  r = await mk('own', 'Q1'); const Q1 = r.json.team.id; r = await mk('own', 'Q2', Q1); const Q2 = r.json.team.id;
  for (let i = 0; i < N; i++) {
    const [x, y] = await Promise.all([patch('own', Q1, { parent_team_id: P3 }), mk('own2', `Q3-${i}`, Q2)]);
    if (x.status === 200 && y.status === 201) deep++; if (x.status >= 500 || y.status >= 500) deep += 100;
    if (y.status === 201) await api('DELETE', `${O}/teams/${y.json.team.id}`, { token: T('own') });
    await patch('own', Q1, { parent_team_id: null });
  }
  check(P, `concurrent move + child create never exceeds 5 levels (${N} rounds)`, deep === 0, deep);
  for (let i = 0; i < N; i++) {
    const [x, y] = await Promise.all([add('own', A, U('f2'), 'member'), add('own2', A, U('f2'), 'lead')]);
    dup.push([x.status, y.status].sort().join('/')); await rm('own', A, U('f2'));
  }
  check(P, `concurrent double add: exactly one 201 and one 409 (${N} rounds)`, dup.every(d => d === '201/409'), dup);
  // last-team race: f2 in music + jazz, lead of Music removes both at once
  for (let i = 0; i < N; i++) {
    await add('own', tm.music, U('f2'), 'member'); await add('own', tm.jazz, U('f2'), 'member');
    const [x, y] = await Promise.all([rm('lm', tm.music, U('f2')), rm('lm', tm.jazz, U('f2'))]);
    if (x.status === 204 && y.status === 204) last++; if (x.status >= 500 || y.status >= 500) last += 100;
    await rm('own', tm.music, U('f2')); await rm('own', tm.jazz, U('f2'));
  }
  check(P, `a lead removing a user from both of their teams at once never empties them (${N} rounds)`, last === 0, last);
  check(P, 'f2 back in no team: sees everything', (await seen('f2')) === 'jazz,mtl,music,none,sports,tor', await seen('f2'));
}
note(`final base state: lm ${await seen('lm')}; mu ${await seen('mu')}; mm ${await seen('mm')}; lmo ${await seen('lmo')}`);
summary();
