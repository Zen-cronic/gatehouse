// Addendum A: managing teams: who may create, add and remove, first and last team, rule 3 again.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, saveState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token; const U = (k) => S.users[k].id;
const evKey = Object.fromEntries(Object.entries(S.events).map(([k, v]) => [v, k]));
const seen = async (u) => { const l = await listAll(`${O}/events`, T(u)); return l.status === 200 ? l.items.map(e => evKey[e.id] || 'x').sort().join(',') : `status ${l.status}`; };
const mk = (u, name, parent) => api('POST', `${O}/teams`, { token: T(u), body: parent === undefined ? { name } : { name, parent_team_id: parent } });
const add = (u, team, user, role) => api('POST', `${O}/teams/${team}/members`, { token: T(u), body: { user_id: user, role } });
const rm = (u, team, user) => api('DELETE', `${O}/teams/${team}/members/${user}`, { token: T(u) });
const patch = (u, team, body) => api('PATCH', `${O}/teams/${team}`, { token: T(u), body });
const tm = S.teams; const X = {};
const NOID = '00000000-0000-4000-8000-000000000000';

{ const P = 'Managing: create teams'; let r;
  expect(P, 'staff (no team) creates root', await mk('sn', 'R'), 403, 'forbidden');
  expect(P, 'lead creates root', await mk('lt', 'R'), 403, 'forbidden');
  expect(P, 'lead creates root with parent_team_id null', await mk('lt', 'R', null), 403, 'forbidden');
  expect(P, 'member creates root', await mk('mm', 'R'), 403, 'forbidden');
  r = await mk('lt', 'TorKid', tm.tor);
  check(P, 'lead creates child under own team -> 201 {team} with parent', r.status === 201 && r.json.team?.id && r.json.team.name === 'TorKid' && r.json.team.parent_team_id === tm.tor, r.text.slice(0, 200)); X.torKid = r.json?.team?.id;
  r = await mk('lt', 'JazzKid', tm.jazz); expect(P, 'lead of ancestor (Toronto) creates child under Jazz', r, 201); X.jazzKid = r.json?.team?.id;
  r = await mk('lm', 'MusicKid', tm.music); expect(P, 'lead of Music creates child under Music', r, 201); X.musicKid = r.json?.team?.id;
  r = await mk('mu', 'JazzKid2', tm.jazz); expect(P, 'multi-team user (lead Jazz) creates child under Jazz', r, 201); X.jazzKid2 = r.json?.team?.id;
  expect(P, 'multi-team user (member Montreal) creates child under Montreal', await mk('mu', 'N', tm.mtl), 403, 'forbidden');
  expect(P, 'lead of Music creates child under Toronto (up)', await mk('lm', 'N', tm.tor), 403, 'forbidden');
  expect(P, 'lead of Music creates child under Sports (sideways)', await mk('lm', 'N', tm.sports), 403, 'forbidden');
  expect(P, 'lead of Music creates child under Montreal', await mk('lm', 'N', tm.mtl), 403, 'forbidden');
  expect(P, 'lead of Jazz creates child under Music (up)', await mk('lj', 'N', tm.music), 403, 'forbidden');
  expect(P, 'member of Music creates child under Music', await mk('mm', 'N', tm.music), 403, 'forbidden');
  expect(P, 'staff no team creates child', await mk('sn', 'N', tm.tor), 403, 'forbidden');
  r = await mk('own2', 'D1'); expect(P, 'second owner (in a team) creates root', r, 201); X.d1 = r.json?.team?.id;
  check(P, 'root team has parent_team_id null', r.json?.team?.parent_team_id === null);
  expect(P, 'owner: parent in other org', await mk('own', 'N', S.org2.team), 404, 'not_found');
  expect(P, 'lead: parent in other org', await mk('lm', 'N', S.org2.team), 404, 'not_found');
  expect(P, 'owner: unknown parent', await mk('own', 'N', NOID), 404, 'not_found');
  expect(P, 'owner: missing name', await api('POST', `${O}/teams`, { token: T('own'), body: {} }), 400, 'validation_error');
  expect(P, 'owner: name wrong type', await api('POST', `${O}/teams`, { token: T('own'), body: { name: 123 } }), 400, 'validation_error');
  expect(P, 'owner: malformed JSON', await api('POST', `${O}/teams`, { token: T('own'), body: '{"name":', raw: true, headers: { 'Content-Type': 'application/json' } }), 400, 'validation_error');
  expect(P, 'staff without right + invalid body (403 before 400)', await api('POST', `${O}/teams`, { token: T('sn'), body: {} }), 403, 'forbidden');
  expect(P, 'non-member', await mk('buyer', 'N'), 404, 'not_found');
  expect(P, 'no token', await api('POST', `${O}/teams`, { body: { name: 'N' } }), 401, 'unauthenticated');
  expect(P, 'owner of org1 creates team in org2', await api('POST', `/orgs/${S.org2.id}/teams`, { token: T('own'), body: { name: 'N' } }), 404, 'not_found');
}

{ const P = 'Constraints: depth'; let r;
  let parent = X.d1; X.d = [X.d1];
  for (let i = 2; i <= 5; i++) { r = await mk('own', `D${i}`, parent); if (i === 5) expect(P, 'create level 5', r, 201); parent = r.json?.team?.id; X.d.push(parent); }
  expect(P, 'owner creates level 6', await mk('own', 'D6', X.d[4]), 400, 'team_too_deep');
  r = await add('own', X.d[4], U('f5'), 'lead');
  expect(P, 'lead of a level-5 team creates child (has right, so 400)', await mk('f5', 'D6', X.d[4]), 400, 'team_too_deep');
  r = await mk('lt', 'L5', X.jazzKid); expect(P, 'lead creates level 5 under Toronto>Music>Jazz>JazzKid', r, 201); X.l5 = r.json?.team?.id;
  expect(P, 'lead creates level 6 there', await mk('lt', 'L6', X.l5), 400, 'team_too_deep');
  r = await mk('own', 'M1'); X.m1 = r.json.team.id; r = await mk('own', 'M2', X.m1); X.m2 = r.json.team.id;
  expect(P, 'move M1(+child) under level 4: child would be level 6', await patch('own', X.m1, { parent_team_id: X.d[3] }), 400, 'team_too_deep');
  r = await patch('own', X.m1, { parent_team_id: X.d[2] });
  check(P, 'move M1(+child) under level 3 -> 200 {team}', r.status === 200 && r.json.team?.parent_team_id === X.d[2] && r.json.team.name === 'M1', r.text.slice(0, 200));
  r = await patch('own', X.m1, { parent_team_id: null });
  check(P, 'move M1 back to root with parent_team_id null -> 200', r.status === 200 && r.json.team?.parent_team_id === null, r.text.slice(0, 200));
  expect(P, 'move leaf M2 under level 5', await patch('own', X.m2, { parent_team_id: X.d[4] }), 400, 'team_too_deep');
  expect(P, 'move Toronto (5 levels tall) under Montreal', await patch('own', tm.tor, { parent_team_id: tm.mtl }), 400, 'team_too_deep');
  r = await api('GET', `${O}/teams?limit=100`, { token: T('own') });
  check(P, 'failed moves changed nothing', r.json.items.find(t => t.id === tm.tor)?.parent_team_id === null && r.json.items.find(t => t.id === X.m2)?.parent_team_id === X.m1);
}

{ const P = 'Constraints: cycle'; let r;
  expect(P, 'parent = itself', await patch('own', tm.tor, { parent_team_id: tm.tor }), 400, 'team_cycle');
  expect(P, 'parent = child', await patch('own', tm.tor, { parent_team_id: tm.music }), 400, 'team_cycle');
  expect(P, 'parent = deep descendant', await patch('own', tm.music, { parent_team_id: X.l5 }), 400, 'team_cycle');
  expect(P, 'D1 parent = its level-5 descendant', await patch('own', X.d1, { parent_team_id: X.d[4] }), 400, 'team_cycle');
}

{ const P = 'Routes: PATCH team'; let r;
  expect(P, 'lead PATCHes own team name', await patch('lt', tm.tor, { name: 'X' }), 403, 'forbidden');
  expect(P, 'lead PATCHes with a cycle (403 before 400)', await patch('lt', tm.tor, { parent_team_id: tm.tor }), 403, 'forbidden');
  expect(P, 'lead PATCHes team they created', await patch('lm', X.musicKid, { name: 'X' }), 403, 'forbidden');
  expect(P, 'member PATCH', await patch('mm', tm.music, { name: 'X' }), 403, 'forbidden');
  expect(P, 'staff no team PATCH', await patch('sn', tm.music, { name: 'X' }), 403, 'forbidden');
  expect(P, 'non-member PATCH', await patch('buyer', tm.music, { name: 'X' }), 404, 'not_found');
  expect(P, 'no token PATCH', await api('PATCH', `${O}/teams/${tm.music}`, { body: { name: 'X' } }), 401, 'unauthenticated');
  r = await patch('own', X.musicKid, { name: 'MusicKid2' });
  check(P, 'owner renames -> 200, parent unchanged', r.status === 200 && r.json.team?.name === 'MusicKid2' && r.json.team.parent_team_id === tm.music, r.text.slice(0, 200));
  r = await patch('own2', X.musicKid, { name: 'MK3', parent_team_id: tm.sports });
  check(P, 'second owner sets name and parent together -> 200', r.status === 200 && r.json.team?.name === 'MK3' && r.json.team.parent_team_id === tm.sports, r.text.slice(0, 200));
  expect(P, 'owner: parent in other org', await patch('own', X.musicKid, { parent_team_id: S.org2.team }), 404, 'not_found');
  expect(P, 'owner: unknown parent', await patch('own', X.musicKid, { parent_team_id: NOID }), 404, 'not_found');
  expect(P, 'owner: unknown team', await patch('own', NOID, { name: 'X' }), 404, 'not_found');
  expect(P, 'owner: other-org team through own org path', await patch('own', S.org2.team, { name: 'X' }), 404, 'not_found');
  expect(P, 'other-org owner PATCHes our team through their org path', await api('PATCH', `/orgs/${S.org2.id}/teams/${tm.tor}`, { token: T('xo'), body: { name: 'X' } }), 404, 'not_found');
  expect(P, 'owner: name wrong type', await patch('own', X.musicKid, { name: 5 }), 400, 'validation_error');
  r = await patch('own', X.musicKid, {}); note(`PATCH team with empty body {} -> ${r.status} ${r.code || ''}`);
  r = await patch('own', X.musicKid, { parent_team_id: 7 }); note(`PATCH team parent_team_id: 7 -> ${r.status} ${r.code || ''}`);
}

{ const P = 'Inheritance follows a moved team'; let r;
  r = await patch('own', tm.jazz, { parent_team_id: tm.sports }); expect(P, 'owner moves Jazz under Sports', r, 200);
  check(P, 'member of Sports now covers Jazz event', (await api('GET', `${O}/events/${S.events.jazz}`, { token: T('ms') })).status === 200);
  r = await api('GET', `${O}/events/${S.events.jazz}`, { token: T('mm') });
  check(P, 'member of Music no longer sees Jazz event (404)', r.status === 404, r.status);
  r = await api('GET', `${O}/ledger`, { token: T('lm') });
  check(P, 'lead of Music ledger summary drops Jazz entries', r.status === 200 && r.json.summary.gross_cents === 2100, r.json?.summary);
  check(P, 'lead of Toronto still sees Jazz', (await seen('lt')) === 'jazz,music,none,sports,tor', await seen('lt'));
  r = await patch('own', tm.jazz, { parent_team_id: tm.music }); expect(P, 'owner moves Jazz back', r, 200);
  check(P, 'member of Music sees Jazz again', (await seen('mm')) === 'jazz,music,none', await seen('mm'));
}

{ const P = 'Routes: DELETE team / team_not_empty'; let r;
  const del = (u, t) => api('DELETE', `${O}/teams/${t}`, { token: T(u) });
  expect(P, 'lead deletes child they created', await del('lt', X.torKid), 403, 'forbidden');
  expect(P, 'member deletes', await del('mm', X.torKid), 403, 'forbidden');
  expect(P, 'staff no team deletes', await del('sn', X.torKid), 403, 'forbidden');
  expect(P, 'non-member deletes', await del('buyer', X.torKid), 404, 'not_found');
  expect(P, 'no token', await api('DELETE', `${O}/teams/${X.torKid}`), 401, 'unauthenticated');
  expect(P, 'owner deletes team with children and events', await del('own', tm.tor), 409, 'team_not_empty');
  expect(P, 'owner deletes team with children only', await del('own', X.d1), 409, 'team_not_empty');
  expect(P, 'owner deletes leaf team with an event', await del('own', tm.mtl), 409, 'team_not_empty');
  expect(P, 'lead deletes non-empty team (403 before 409)', await del('lt', tm.tor), 403, 'forbidden');
  r = await del('own', X.jazzKid2); check(P, 'owner deletes empty team -> 204 no body', r.status === 204 && r.text === '', r.text);
  expect(P, 'delete again', await del('own', X.jazzKid2), 404, 'not_found');
  expect(P, 'other-org team via own path', await del('own', S.org2.team), 404, 'not_found');
  expect(P, 'unknown team', await del('own', NOID), 404, 'not_found');
  // team Z: only membership -> delete removes memberships -> rule 3 again
  r = await mk('own', 'Z'); X.z = r.json.team.id; await add('own', X.z, U('f4'), 'lead');
  check(P, 'f4 (lead of empty team Z only) sees only no-team events', (await seen('f4')) === 'none', await seen('f4'));
  r = await api('POST', `${O}/events`, { token: T('own'), body: { title: 'Z ev', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-06-01T10:00', ends_at_local: '2027-06-01T12:00', team_id: X.z } });
  const zev = r.json.event.id;
  expect(P, 'delete Z holding a draft event', await del('own', X.z), 409, 'team_not_empty');
  r = await api('PATCH', `${O}/events/${zev}`, { token: T('own'), body: { team_id: null } });
  check(P, 'owner moves the event to no team (team_id null) -> 200', r.status === 200 && r.json.event.team_id === null, r.text.slice(0, 200));
  expect(P, 'delete Z with members but no events/children', await del('own', X.z), 204);
  expect(P, 'members of deleted team', await api('GET', `${O}/teams/${X.z}/members`, { token: T('own') }), 404, 'not_found');
  r = await api('GET', `${O}/teams?limit=100`, { token: T('own') });
  check(P, 'deleted team gone from list', !r.json.items.some(t => t.id === X.z));
  check('Managing: last team / rule 3 again', 'after their only team is deleted, f4 sees every event again', (await seen('f4')).split(',').filter(k => k !== 'x').join(',') === 'jazz,месте'.slice(0,0) + 'jazz,mtl,music,none,sports,tor', await seen('f4'));
  expect('Managing: last team / rule 3 again', 'f4 no longer a lead: ledger', await api('GET', `${O}/ledger`, { token: T('f4') }), 403, 'forbidden');
}

{ const P = 'Managing: add members'; let r;
  r = await add('own', tm.music, U('f1'), 'member');
  check(P, 'owner adds staff to first team -> 201 {team_id, user, role}', r.status === 201 && r.json.team_id === tm.music && r.json.user?.id === U('f1') && r.json.role === 'member' && r.json.user.email === S.users.f1.email, r.text.slice(0, 200));
  check(P, 'f1 now limited to covered events (rule 4)', (await seen('f1')) === 'jazz,music,none', await seen('f1'));
  expect(P, 'add same user again, other role', await add('own', tm.music, U('f1'), 'lead'), 409, 'already_member');
  expect(P, 'add same user again, same role', await add('own', tm.music, U('f1'), 'member'), 409, 'already_member');
  expect(P, 'invalid role "owner"', await add('own', tm.music, U('f2'), 'owner'), 400, 'validation_error');
  expect(P, 'invalid role "staff"', await add('own', tm.music, U('f2'), 'staff'), 400, 'validation_error');
  expect(P, 'missing role', await api('POST', `${O}/teams/${tm.music}/members`, { token: T('own'), body: { user_id: U('f2') } }), 400, 'validation_error');
  expect(P, 'missing user_id', await api('POST', `${O}/teams/${tm.music}/members`, { token: T('own'), body: { role: 'member' } }), 400, 'validation_error');
  expect(P, 'rule 1: registered user not in org', await add('own', tm.music, U('outsider'), 'member'), 404, 'not_found');
  expect(P, 'rule 1: member of another org only', await add('own', tm.music, U('xs'), 'member'), 404, 'not_found');
  expect(P, 'rule 1: unknown user id', await add('own', tm.music, NOID, 'member'), 404, 'not_found');
  expect(P, 'unknown team', await add('own', NOID, U('f2'), 'member'), 404, 'not_found');
  expect(P, 'other-org team via own path', await add('own', S.org2.team, U('f2'), 'member'), 404, 'not_found');
  expect(P, 'other-org owner adds to our team via their path', await api('POST', `/orgs/${S.org2.id}/teams/${tm.music}/members`, { token: T('xo'), body: { user_id: U('xs'), role: 'member' } }), 404, 'not_found');
  expect(P, 'non-member adds', await add('buyer', tm.music, U('f2'), 'member'), 404, 'not_found');
  expect(P, 'no token', await api('POST', `${O}/teams/${tm.music}/members`, { body: { user_id: U('f2'), role: 'member' } }), 401, 'unauthenticated');
  r = await add('own', tm.mtl, U('own'), 'lead'); expect(P, 'owner adds an owner (themself) to a team as lead', r, 201);
  check('rule2 owners', 'owner who is lead of Montreal still sees every event', (await seen('own')).replace(/x,?/g, '').replace(/,$/, '') === 'jazz,mtl,music,none,sports,tor', await seen('own'));
  // lead rights
  expect(P, 'lead adds user with no team (first team)', await add('lm', tm.music, U('f2'), 'member'), 403, 'forbidden');
  expect(P, 'lead adds user whose only team is outside the subtree (Sports)', await add('lm', tm.music, U('ms'), 'member'), 403, 'forbidden');
  expect(P, 'lead adds user whose only team is an ancestor (Toronto)', await add('lm', tm.music, U('lt'), 'member'), 403, 'forbidden');
  r = await add('lm', tm.jazz, U('mm'), 'lead'); expect(P, 'lead of Music adds Music member to Jazz as lead', r, 201);
  r = await add('lm', tm.music, U('lj'), 'member'); expect(P, 'lead of Music adds Jazz lead to Music as member', r, 201);
  expect(P, 'lead adds someone already there', await add('lm', tm.music, U('lj'), 'lead'), 409, 'already_member');
  expect(P, 'lead of Jazz adds to Music (ancestor team)', await add('lj', tm.music, U('mu'), 'member'), 403, 'forbidden');
  expect(P, 'lead of Music adds to Sports (sibling team)', await add('lm', tm.sports, U('mm'), 'member'), 403, 'forbidden');
  expect(P, 'lead of Music adds to Montreal', await add('lm', tm.mtl, U('mm'), 'member'), 403, 'forbidden');
  expect(P, 'member (not lead) adds', await add('f1', tm.music, U('lj'), 'member'), 403, 'forbidden');
  expect(P, 'staff in no team adds', await add('sn', tm.music, U('f2'), 'member'), 403, 'forbidden');
  expect(P, 'staff without right + invalid body (403 before 400)', await api('POST', `${O}/teams/${tm.music}/members`, { token: T('sn'), body: { role: 'boss' } }), 403, 'forbidden');
  r = await add('lt', tm.sports, U('mm'), 'member');
  note(`OPEN: lead of Toronto adds a Music member (in lead's subtree, not in target team's subtree) to Sports -> ${r.status} ${r.code || ''}`);
  X.ltAddedMm = r.status === 201;
  r = await add('lm', tm.music, U('outsider'), 'member'); note(`OPEN: lead adds non-org user -> ${r.status} ${r.code || ''}`);
  r = await add('sn', tm.music, U('outsider'), 'member'); note(`OPEN: staff with no right adds non-org user -> ${r.status} ${r.code || ''}`);
  r = await add('sn', NOID, U('f2'), 'member'); expect(P, 'staff without right, unknown team (404 before 403)', r, 404, 'not_found');
}

{ const P = 'Managing: remove members'; let r;
  expect(P, 'lead removes user from their last team', await rm('lm', tm.music, U('f1')), 403, 'forbidden');
  expect(P, 'lead removes themself from their only team', await rm('lmo', tm.mtl, U('lmo')), 403, 'forbidden');
  expect(P, 'lead of Jazz... lead of Music removes user from Sports', await rm('lm', tm.sports, U('ms')), 403, 'forbidden');
  expect(P, 'lead of Music removes lead of Toronto (up)', await rm('lm', tm.tor, U('lt')), 403, 'forbidden');
  expect(P, 'lead of Jazz removes from Music (up)', await rm('mu', tm.music, U('f1')), 403, 'forbidden');
  expect(P, 'member removes themself', await rm('ms', tm.sports, U('ms')), 403, 'forbidden');
  expect(P, 'member removes another', await rm('f1', tm.music, U('lj')), 403, 'forbidden');
  expect(P, 'staff no team removes', await rm('sn', tm.music, U('f1')), 403, 'forbidden');
  expect(P, 'non-member removes', await rm('buyer', tm.music, U('f1')), 404, 'not_found');
  expect(P, 'no token', await api('DELETE', `${O}/teams/${tm.music}/members/${U('f1')}`), 401, 'unauthenticated');
  expect(P, 'owner removes someone not in the team', await rm('own', tm.music, U('ms')), 404, 'not_found');
  expect(P, 'owner removes unknown user', await rm('own', tm.music, NOID), 404, 'not_found');
  expect(P, 'lead removes someone not in the team', await rm('lm', tm.jazz, U('f1')), 404, 'not_found');
  expect(P, 'other-org team', await rm('own', S.org2.team, U('xs')), 404, 'not_found');
  r = await rm('lm', tm.jazz, U('mm')); check(P, 'lead removes a lead who still has another team -> 204', r.status === 204 && r.text === '', `${r.status} ${r.text}`);
  expect(P, 'removed again', await rm('lm', tm.jazz, U('mm')), 404, 'not_found');
  r = await rm('lj', tm.jazz, U('lj')); note(`lead of Jazz (also member of Music) removes themself from Jazz -> ${r.status} ${r.code || ''}`);
  check(P, 'lead with another team removes themself -> 204', r.status === 204, r.text);
  check(P, 'former Jazz lead, now only Music member: ledger 403', (await api('GET', `${O}/ledger`, { token: T('lj') })).status === 403);
  check(P, 'and covers Music subtree as a member', (await seen('lj')) === 'jazz,music,none', await seen('lj'));
  r = await rm('lm', tm.jazz, U('mu')); note(`OPEN: lead of Music removes user from Jazz whose other team (Montreal) is outside the lead's subtree -> ${r.status} ${r.code || ''}`);
  X.muRemoved = r.status === 204;
  // owner removes from last team -> rule 3 again
  r = await rm('own', tm.music, U('f1')); expect('Managing: last team / rule 3 again', 'owner removes user from their last team', r, 204);
  check('Managing: last team / rule 3 again', 'that staff member now sees every event in the org', (await seen('f1')).replace(/x,?/g, '').replace(/,$/, '') === 'jazz,mtl,music,none,sports,tor', await seen('f1'));
  check('Managing: last team / rule 3 again', 'and can manage an event on any team (PATCH Montreal event)', (await api('PATCH', `${O}/events/${S.events.mtl}`, { token: T('f1'), body: { description: 'f1' } })).status === 200);
}

{ const P = 'Managing: org removal clears teams'; let r;
  await add('own', tm.music, U('f3'), 'lead'); await add('own', tm.mtl, U('f3'), 'member');
  check(P, 'f3 in two teams sees their union', (await seen('f3')) === 'jazz,mtl,music,none', await seen('f3'));
  r = await api('DELETE', `${O}/members/${U('f3')}`, { token: T('own') }); expect(P, 'owner removes f3 from org', r, 204);
  const a = await listAll(`${O}/teams/${tm.music}/members`, T('own')); const b = await listAll(`${O}/teams/${tm.mtl}/members`, T('own'));
  check(P, 'f3 gone from both team member lists', !a.items.some(m => m.user.id === U('f3')) && !b.items.some(m => m.user.id === U('f3')));
  expect(P, 'removed user: org events', await api('GET', `${O}/events`, { token: T('f3') }), 404, 'not_found');
  expect(P, 'removed user: teams', await api('GET', `${O}/teams`, { token: T('f3') }), 404, 'not_found');
  expect(P, 'removed user: ledger (was a lead)', await api('GET', `${O}/ledger`, { token: T('f3') }), 404, 'not_found');
  expect(P, 'removed user cannot be re-added to a team (rule 1)', await add('own', tm.music, U('f3'), 'member'), 404, 'not_found');
  r = await api('POST', `${O}/members`, { token: T('own'), body: { email: S.users.f3.email, role: 'staff' } });
  check(P, 'after rejoining the org, f3 is in no team: sees all events', r.status === 201 && (await seen('f3')).replace(/x,?/g, '').replace(/,$/, '') === 'jazz,mtl,music,none,sports,tor', await seen('f3'));
  expect(P, 'and is not a lead any more: ledger', await api('GET', `${O}/ledger`, { token: T('f3') }), 403, 'forbidden');
  expect(P, 'and a lead cannot add them (first team again)', await add('lm', tm.music, U('f3'), 'member'), 403, 'forbidden');
}

// restore base memberships
{ let r;
  if (X.ltAddedMm) await rm('own', tm.sports, U('mm'));
  await rm('own', tm.music, U('lj')); r = await add('own', tm.jazz, U('lj'), 'lead'); if (r.status !== 201) note('restore lj failed ' + r.text);
  if (X.muRemoved) { r = await add('own', tm.jazz, U('mu'), 'lead'); if (r.status !== 201) note('restore mu failed ' + r.text); }
  await rm('own', tm.mtl, U('own'));
  note(`restored: lj sees ${await seen('lj')}; mm sees ${await seen('mm')}; mu sees ${await seen('mu')}`);
}
S.X = X; saveState('state', S);
summary();
