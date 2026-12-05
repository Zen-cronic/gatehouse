// Addendum A, sentence by sentence: team routes, the permission rules, managing
// teams, events and teams, leads, constraints.
import { api, reg, mkOrg, mkEvent, mkTT, publish, buy, addMember, key, uniq, check, expect, summary } from './lib.mjs';
const owner = await reg('Olive Owner'); const org = await mkOrg(owner.token); const T = `/api/orgs/${org.id}/teams`; const E = `/api/orgs/${org.id}/events`;
const mk = async (n) => { const u = await reg(n); await addMember(owner.token, org.id, u.email, 'staff'); return u; };
const team = async (name, parent, tok = owner.token) => api('POST', T, { token: tok, body: parent ? { name, parent_team_id: parent } : { name } });
const add = (teamId, u, role, tok = owner.token) => api('POST', `${T}/${teamId}/members`, { token: tok, body: { user_id: u.user.id, role } });
const rem = (teamId, u, tok = owner.token) => api('DELETE', `${T}/${teamId}/members/${u.user.id}`, { token: tok });
const leadT = await mk('Lena Lead Toronto'); const memM = await mk('Mia Member Music'); const memS = await mk('Sol Member Sports'); const loose = await mk('Lou Loose'); const out = await reg('Otto Outside');
// routes and shapes
const tor = await team('Toronto'); expect('owner creates a root team', tor, 201); check('team shape id, name, parent_team_id null', tor.body.team.name === 'Toronto' && tor.body.team.parent_team_id === null && tor.body.team.id);
const music = (await team('Music', tor.body.team.id)).body.team; const sports = (await team('Sports', tor.body.team.id)).body.team; const ott = (await team('Ottawa')).body.team; const TOR = tor.body.team;
check('child has parent_team_id', music.parent_team_id === TOR.id);
expect('staff creates a root -> 403', await team('Root', null, loose.token), 403, 'forbidden'); expect('outsider creates -> 404', await team('Root', null, out.token), 404, 'not_found'); expect('no token -> 401', await api('POST', T, { body: { name: 'x' } }), 401, 'unauthenticated');
expect('parent of another org -> 404', await team('X', (await (async () => { const o2 = await reg(); const g = await mkOrg(o2.token); return (await api('POST', `/api/orgs/${g.id}/teams`, { token: o2.token, body: { name: 'Else' } })).body.team.id; })())), 404, 'not_found');
const a1 = await add(TOR.id, leadT, 'lead'); expect('owner adds a lead', a1, 201); check('answer {team_id, user, role}', a1.body.team_id === TOR.id && a1.body.user.id === leadT.user.id && a1.body.role === 'lead' && Object.keys(a1.body).sort().join() === 'role,team_id,user');
expect('add again, other role -> 409 already_member', await add(TOR.id, leadT, 'member'), 409, 'already_member'); expect('bad role -> 400', await add(TOR.id, memM, 'boss'), 400, 'validation_error');
expect('rule 1: a user who is not an org member -> 404', await add(TOR.id, out, 'member'), 404, 'not_found');
await add(music.id, memM, 'member'); await add(sports.id, memS, 'member');
const tl = await api('GET', T, { token: memS.token }); check('any member lists every team (4), creation order', tl.status === 200 && tl.body.items.length === 4 && tl.body.items[0].id === TOR.id && tl.body.items.every((t) => 'parent_team_id' in t && t.name && t.id), String(tl.body.items?.length));
const tm = await api('GET', `${T}/${music.id}/members`, { token: memS.token }); check('any member lists a team\'s members {user, role}', tm.status === 200 && tm.body.items.length === 1 && tm.body.items[0].role === 'member' && tm.body.items[0].user.id === memM.user.id);
expect('outsider lists teams -> 404', await api('GET', T, { token: out.token }), 404, 'not_found');
// managing teams
const jazz = await team('Jazz', music.id, leadT.token); expect('lead of an ancestor creates a child', jazz, 201);
expect('lead creates under a team outside their subtree -> 403', await team('X', ott.id, leadT.token), 403, 'forbidden'); expect('team member (not lead) creates a child -> 403', await team('X', music.id, memM.token), 403, 'forbidden');
expect('lead PATCH team -> 403 (owner only)', await api('PATCH', `${T}/${music.id}`, { token: leadT.token, body: { name: 'M' } }), 403, 'forbidden'); expect('lead DELETE team -> 403', await api('DELETE', `${T}/${jazz.body.team.id}`, { token: leadT.token }), 403, 'forbidden');
expect('lead adds a user already in a team of the subtree', await add(sports.id, memM, 'lead', leadT.token), 201);
expect('lead adds a user in no team (first team) -> 403', await add(music.id, loose, 'member', leadT.token), 403, 'forbidden');
const ottM = await mk('Ona Ottawa'); await add(ott.id, ottM, 'member'); expect('lead adds a user who is only in a team outside the subtree -> 403', await add(music.id, ottM, 'member', leadT.token), 403, 'forbidden');
expect('lead adds in a team outside the subtree -> 403', await add(ott.id, memM, 'member', leadT.token), 403, 'forbidden');
expect('lead removes a member who stays in another team', await rem(sports.id, memM, leadT.token), 204);
expect('lead removes a user from their last team -> 403', await rem(music.id, memM, leadT.token), 403, 'forbidden'); expect('lead removes self from last team -> 403', await rem(TOR.id, leadT, leadT.token), 403, 'forbidden');
expect('remove someone not in the team -> 404', await rem(sports.id, loose), 404, 'not_found'); expect('plain staff removes -> 403', await rem(music.id, memM, loose.token), 403, 'forbidden');
// constraints
let p = jazz.body.team.id; const l4 = (await team('L4', p)).body.team; const l5 = (await team('L5', l4.id)).body.team; expect('level 6 -> 400 team_too_deep', await team('L6', l5.id), 400, 'team_too_deep');
expect('move making a descendant too deep -> team_too_deep', await api('PATCH', `${T}/${ott.id}`, { token: owner.token, body: { parent_team_id: l5.id } }), 400, 'team_too_deep');
const sub = (await team('Capital', ott.id)).body.team; expect('move a 2-level tree under level 4 -> too deep', await api('PATCH', `${T}/${ott.id}`, { token: owner.token, body: { parent_team_id: l4.id } }), 400, 'team_too_deep');
expect('parent = self -> team_cycle', await api('PATCH', `${T}/${TOR.id}`, { token: owner.token, body: { parent_team_id: TOR.id } }), 400, 'team_cycle'); expect('parent = descendant -> team_cycle', await api('PATCH', `${T}/${TOR.id}`, { token: owner.token, body: { parent_team_id: l5.id } }), 400, 'team_cycle');
const mv = await api('PATCH', `${T}/${sub.id}`, { token: owner.token, body: { name: 'Capital East', parent_team_id: null } }); check('PATCH both: rename and make root', mv.status === 200 && mv.body.team.name === 'Capital East' && mv.body.team.parent_team_id === null);
expect('delete a team with children -> 409 team_not_empty', await api('DELETE', `${T}/${TOR.id}`, { token: owner.token }), 409, 'team_not_empty');
// events and teams; rules 3 to 8
const C = (tok, over = {}) => api('POST', E, { token: tok, body: { title: 'Night', timezone: 'America/Toronto', starts_at_local: '2027-06-11T19:00', ends_at_local: '2027-06-11T22:00', ...over } });
const eM = await C(memM.token, { team_id: music.id }); expect('team staff creates in their own team', eM, 201); check('team_id returned', eM.body.event.team_id === music.id);
expect('team staff creates in a sibling team -> 403', await C(memM.token, { team_id: sports.id }), 403, 'forbidden'); expect('team staff creates in the parent -> 403 (no flow up)', await C(memM.token, { team_id: TOR.id }), 403, 'forbidden');
expect('team staff creates with no team', await C(memM.token, {}), 201); expect('staff in no team sets any team', await C(loose.token, { team_id: sports.id }), 201); expect('team of another org / unknown -> 404', await C(owner.token, { team_id: crypto.randomUUID() }), 404, 'not_found');
const eS = (await C(owner.token, { team_id: sports.id })).body.event; const eT = (await C(owner.token, { team_id: TOR.id })).body.event; const eN = (await C(owner.token)).body.event; const eJ = (await C(owner.token, { team_id: jazz.body.team.id })).body.event;
for (const [n, id, st] of [['own team', eM.body.event.id, 200], ['descendant (Jazz)', eJ.id, 200], ['no team', eN.id, 200], ['sibling (Sports)', eS.id, 404], ['parent (Toronto)', eT.id, 404]]) expect(`rule 4/7: Music member reads ${n} event -> ${st}`, await api('GET', `${E}/${id}`, { token: memM.token }), st, st === 404 ? 'not_found' : undefined);
const lm = (await api('GET', `${E}?limit=100`, { token: memM.token })).body.items.map((e) => e.id); check('rule 8: event list filtered (no Sports, no Toronto)', !lm.includes(eS.id) && !lm.includes(eT.id) && lm.includes(eJ.id) && lm.includes(eN.id), String(lm.length));
check('rule 3: staff in no team sees every event', (await api('GET', `${E}?limit=100`, { token: loose.token })).body.items.length === (await api('GET', `${E}?limit=100`, { token: owner.token })).body.items.length);
expect('rule 8: uncovered staff PATCH -> 404', await api('PATCH', `${E}/${eS.id}`, { token: memM.token, body: { title: 'x' } }), 404, 'not_found'); expect('... add ticket type -> 404', await api('POST', `${E}/${eS.id}/ticket-types`, { token: memM.token, body: { name: 'G', price_cents: 1, quantity: 1 } }), 404, 'not_found'); expect('... attendees -> 404', await api('GET', `${E}/${eS.id}/attendees`, { token: memM.token }), 404, 'not_found'); expect('... export -> 404', await api('GET', `${E}/${eS.id}/attendees.csv`, { token: memM.token }), 404, 'not_found');
// changing team_id
const PE = (tok, id, team_id) => api('PATCH', `${E}/${id}`, { token: tok, body: { team_id } });
expect('member (not lead) moves an event they see -> 403', await PE(memM.token, eM.body.event.id, jazz.body.team.id), 403, 'forbidden'); expect('same team_id is not a change -> 200', await PE(memM.token, eM.body.event.id, music.id), 200);
expect('lead of both teams moves it', await PE(leadT.token, eM.body.event.id, sports.id), 200); expect('lead moves to no team -> 403', await PE(leadT.token, eM.body.event.id, null), 403, 'forbidden'); expect('lead moves to a team they do not lead -> 403', await PE(leadT.token, eM.body.event.id, ott.id), 403, 'forbidden');
expect('lead gives a team to a no-team event -> 403 (nobody leads it)', await PE(leadT.token, eN.id, music.id), 403, 'forbidden'); expect('owner moves to no team', await PE(owner.token, eM.body.event.id, null), 200);
expect('delete a team with events -> 409', await api('DELETE', `${T}/${sports.id}`, { token: owner.token }), 409, 'team_not_empty');
// leads: refunds, ledger, webhooks; plain team staff get 403
const tt = await mkTT(owner.token, org.id, eS.id); await publish(owner.token, org.id, eS.id); const ttN = await mkTT(owner.token, org.id, eN.id); await publish(owner.token, org.id, eN.id);
const b = await reg('Bo Buyer'); const gS = await buy(b.token, eS.id, tt.id, 2); const gN = await buy(b.token, eN.id, ttN.id, 1);
const R = (tok, g, i = 0) => api('POST', `/api/orgs/${org.id}/orders/${g.order.id}/refunds`, { token: tok, body: { ticket_ids: [g.tickets[i].id] }, headers: { 'idempotency-key': key() } });
expect('lead refunds an order of an event they lead', await R(leadT.token, gS), 201); expect('lead refunds a no-team event order -> 403', await R(leadT.token, gN), 403, 'forbidden'); expect('team member refunds -> 403', await R(memS.token, gS, 1), 403, 'forbidden'); expect('uncovered staff refund -> 404', await R(memM.token, gS, 1), 404, 'not_found');
const ll = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: leadT.token })).body; const lo = (await api('GET', `/api/orgs/${org.id}/ledger`, { token: owner.token })).body;
check('lead ledger: only led events (payment 5000, refund 2500), summary over the same', ll.items.length === 2 && ll.summary.gross_cents === 5000 && ll.summary.refunded_cents === 2500 && ll.summary.net_cents === 2500 && lo.summary.gross_cents === 7500, JSON.stringify([ll.items.length, ll.summary, lo.summary]));
expect('team member ledger -> 403', await api('GET', `/api/orgs/${org.id}/ledger`, { token: memS.token }), 403, 'forbidden'); expect('staff in no team ledger -> 403', await api('GET', `/api/orgs/${org.id}/ledger`, { token: loose.token }), 403, 'forbidden');
const W = `/api/orgs/${org.id}/webhooks`; const hk = (tok) => api('POST', W, { token: tok, body: { url: `https://${uniq('h')}.invalid/x`, events: ['order.paid'] } });
const hL = await hk(leadT.token); const hO = await hk(owner.token); expect('lead creates a webhook', hL, 201); expect('team member creates a webhook -> 403', await hk(memS.token), 403, 'forbidden');
check('lead lists only their own; owner lists both', (await api('GET', W, { token: leadT.token })).body.items.length === 1 && (await api('GET', W, { token: owner.token })).body.items.length === 2);
expect('lead deletes the owner\'s webhook -> 404', await api('DELETE', `${W}/${hO.body.webhook.id}`, { token: leadT.token }), 404, 'not_found'); expect('owner deletes the lead\'s webhook', await api('DELETE', `${W}/${hL.body.webhook.id}`, { token: owner.token }), 204);
expect('lead cancels an event they lead -> 403 (owner only)', await api('POST', `${E}/${eS.id}/cancel`, { token: leadT.token }), 403, 'forbidden');
// orders: rule 8 and 9
expect('rule 8: uncovered staff reads the order -> 404', await api('GET', `/api/orders/${gS.order.id}`, { token: memM.token }), 404, 'not_found'); expect('covered staff reads it', await api('GET', `/api/orders/${gS.order.id}`, { token: memS.token }), 200);
check('org order list filtered for the Music member (only the no-team order)', (await api('GET', `/api/orgs/${org.id}/orders`, { token: memM.token })).body.items.map((o) => o.id).join() === gN.order.id);
expect('rule 9: buyer reads own order', await api('GET', `/api/orders/${gS.order.id}`, { token: b.token }), 200); expect('rule 9: public detail unaffected', await api('GET', `/api/events/${eS.id}`), 200);
// leaving the last team; leaving the org
expect('owner removes the Music member from their last team', await rem(music.id, memM), 204); expect('rule 3 applies again: sees the Sports event', await api('GET', `${E}/${eS.id}`, { token: memM.token }), 200);
expect('remove the lead from the org', await api('DELETE', `/api/orgs/${org.id}/members/${leadT.user.id}`, { token: owner.token }), 204);
check('... removes them from its teams', !(await api('GET', `${T}/${TOR.id}/members`, { token: owner.token })).body.items.some((m) => m.user.id === leadT.user.id)); expect('... and they get 404 on the org', await api('GET', T, { token: leadT.token }), 404, 'not_found');
expect('owner deletes a leaf team (memberships go with it)', await api('DELETE', `${T}/${l5.id}`, { token: owner.token }), 204); expect('deleted team -> 404', await api('GET', `${T}/${l5.id}/members`, { token: owner.token }), 404, 'not_found');
summary();
