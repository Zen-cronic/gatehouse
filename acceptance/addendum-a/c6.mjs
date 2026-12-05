// Addendum A: team_id on every event object, and lead actions after payments, refunds and cancel.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token; const U = (k) => S.users[k].id;
const tm = S.teams; const E = S.E; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let r;
r = await api('POST', `${O}/teams/${tm.mtl}/members`, { token: T('own'), body: { team_id: tm.mtl, user_id: U('f2'), role: 'member' } }); note(`POST team member with extra body field team_id -> ${r.status} ${r.code || ''}`); if (r.status === 201) await api('DELETE', `${O}/teams/${tm.mtl}/members/${U('f2')}`, { token: T('own') });
r = await api('PATCH', `${O}/teams/${tm.mtl}`, { token: T('own'), body: { id: tm.mtl, name: 'Montreal', parent_team_id: null } }); note(`PATCH team echoing id+name+parent -> ${r.status} ${r.code || ''}`);
r = await api('POST', `${O}/events/${E.j}/publish`, { token: T('lj') }); note(`publish draft without ticket types by lead -> ${r.status} ${r.code || ''}`);
r = await api('POST', `${O}/events/${S.events.jazz}/publish`, { token: T('lj') }); check('event.team_id', 'publish response carries team_id', r.status === 200 && r.json.event.team_id === tm.jazz, r.text.slice(0, 120));
// webhooks: other event types through the attempt log
const all = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'];
const H = {};
for (const u of ['own', 'lm', 'lmo']) { r = await api('POST', `${O}/webhooks`, { token: T(u), body: { url: `https://j2-tester-b-${u}-nonexistent.invalid/hook`, events: all } }); H[u] = r.json.webhook.id; }
const types = async (u) => { const d = await listAll(`${O}/webhooks/${H[u]}/deliveries`, T(u)); const o = {}; for (const i of d.items) { o[i.event_type] ??= new Set(); o[i.event_type].add(i.event_id); } return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.size])); };
// music: pay pending order (order.paid), refund by lead lm (order.refunded), cancel draft E.m by owner (event.cancelled)
r = await api('POST', `/orders/${S.orders.music.p.id}/pay`, { token: T('buyer'), body: { card_number: '4242424242424242' } }); if (r.status !== 200) note('pay music p ' + r.text);
r = await api('POST', `${O}/orders/${S.orders.music.a.id}/refunds`, { token: T('lm'), headers: { 'Idempotency-Key': `c6-${S.run}` }, body: { ticket_ids: [S.orders.music.a.tickets[0].id] } }); if (r.status !== 201) note('refund music ' + r.text);
r = await api('POST', `${O}/events/${E.m}/cancel`, { token: T('own') }); if (r.status !== 200) note('cancel E.m ' + r.text); else check('event.team_id', 'cancel response carries team_id', r.json.event.team_id === tm.music);
// sports: same three, not led by lm or lmo
r = await api('POST', `/orders/${S.orders.sports.p.id}/pay`, { token: T('buyer'), body: { card_number: '4242424242424242' } }); if (r.status !== 200) note('pay sports p ' + r.text);
r = await api('POST', `${O}/orders/${S.orders.sports.b.id}/refunds`, { token: T('lt'), headers: { 'Idempotency-Key': `c6s-${S.run}` }, body: { ticket_ids: [S.orders.sports.b.tickets[0].id] } }); if (r.status !== 201) note('refund sports ' + r.text);
r = await api('POST', `${O}/events/${E.s}/cancel`, { token: T('own') });
// no-team: pay
r = await api('POST', `/orders/${S.orders.none.p.id}/pay`, { token: T('buyer'), body: { card_number: '4242424242424242' } });
await sleep(8000);
const o = await types('own'), a = await types('lm'), b = await types('lmo');
note(`logical deliveries by type: owner ${JSON.stringify(o)} | Music lead ${JSON.stringify(a)} | Montreal lead ${JSON.stringify(b)}`);
const D = 'Leads: webhook delivery scope (attempt log, unresolvable host)';
check(D, 'owner webhook: 3 order.paid, 2 order.refunded, 2 event.cancelled (everything)', o['order.paid'] === 3 && o['order.refunded'] === 2 && o['event.cancelled'] === 2, o);
check(D, 'Music lead webhook: exactly 1 order.paid, 1 order.refunded, 1 event.cancelled (Music only)', a['order.paid'] === 1 && a['order.refunded'] === 1 && a['event.cancelled'] === 1 && Object.keys(a).length === 3, a);
check(D, 'Montreal lead webhook: nothing', Object.keys(b).length === 0, b);
for (const u of ['own', 'lm', 'lmo']) await api('DELETE', `${O}/webhooks/${H[u]}`, { token: T(u) });
summary();
