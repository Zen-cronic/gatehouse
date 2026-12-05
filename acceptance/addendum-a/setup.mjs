// Addendum A: builds the fixture: users, two orgs, a team tree, events per team and orders.
// Saves it to state.json next to this file for c1.mjs to c7.mjs (state.json is not committed).
import { api, RUN, saveState } from './lib.mjs';
const S = { run: RUN, users: {}, teams: {}, events: {}, tts: {}, orders: {}, org2: {} };
async function reg(key) {
  const email = `j2-${key}-${RUN}@example.com`;
  const r = await api('POST', '/auth/register', { body: { email, password: 'Tester-pass-12345', name: `J2 ${key}` } });
  if (r.status !== 201) throw new Error('register ' + key + ' ' + r.text);
  S.users[key] = { id: r.json.user.id, email, token: r.json.token };
}
const keys = ['own','own2','lt','lm','lj','mm','ms','sn','mu','lmo','mt','buyer','f1','f2','f3','f4','f5','outsider','xo','xs'];
for (const k of keys) await reg(k);
const T = (k) => S.users[k].token;
let r = await api('POST', '/orgs', { token: T('own'), body: { name: 'J2 Org', slug: `j2-a-${RUN}` } });
S.org = r.json.org.id; S.slug = r.json.org.slug;
const O = `/orgs/${S.org}`;
for (const k of ['own2','lt','lm','lj','mm','ms','sn','mu','lmo','mt','f1','f2','f3','f4','f5']) {
  r = await api('POST', `${O}/members`, { token: T('own'), body: { email: S.users[k].email, role: k === 'own2' ? 'owner' : 'staff' } });
  if (r.status !== 201) throw new Error('member ' + k + ' ' + r.text);
}
async function team(key, name, parent) {
  const body = { name }; if (parent) body.parent_team_id = S.teams[parent];
  const r = await api('POST', `${O}/teams`, { token: T('own'), body });
  if (r.status !== 201) throw new Error('team ' + key + ' ' + r.text);
  S.teams[key] = r.json.team.id;
}
await team('tor', 'Toronto'); await team('music', 'Music', 'tor'); await team('jazz', 'Jazz', 'music'); await team('sports', 'Sports', 'tor'); await team('mtl', 'Montreal');
async function tm(teamKey, userKey, role) {
  const r = await api('POST', `${O}/teams/${S.teams[teamKey]}/members`, { token: T('own'), body: { user_id: S.users[userKey].id, role } });
  if (r.status !== 201) throw new Error(`tm ${teamKey} ${userKey} ${r.text}`);
}
await tm('sports','own2','member'); await tm('tor','lt','lead'); await tm('music','lm','lead'); await tm('jazz','lj','lead');
await tm('music','mm','member'); await tm('sports','ms','member'); await tm('jazz','mu','lead'); await tm('mtl','mu','member');
await tm('mtl','lmo','lead'); await tm('tor','mt','member');
const prices = { none: 100, tor: 200, music: 300, jazz: 400, sports: 500, mtl: 600 };
for (const [k, price] of Object.entries(prices)) {
  const body = { title: `Ev ${k}`, description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-06-01T10:00', ends_at_local: '2027-06-01T12:00' };
  if (k !== 'none') body.team_id = S.teams[k];
  r = await api('POST', `${O}/events`, { token: T('own'), body });
  if (r.status !== 201) throw new Error('event ' + r.text);
  S.events[k] = r.json.event.id;
  r = await api('POST', `${O}/events/${S.events[k]}/ticket-types`, { token: T('own'), body: { name: 'GA', price_cents: price, quantity: 200 } });
  S.tts[k] = r.json.ticket_type.id;
  r = await api('POST', `${O}/events/${S.events[k]}/publish`, { token: T('own') });
  if (r.status !== 200) throw new Error('publish ' + r.text);
  S.orders[k] = {};
  for (const [ok, qty, pay] of [['a', 3, true], ['b', 2, true], ['c', 2, true], ['p', 1, false]]) {
    r = await api('POST', `/events/${S.events[k]}/orders`, { token: T('buyer'), headers: { 'Idempotency-Key': `s-${k}-${ok}-${RUN}` }, body: { items: [{ ticket_type_id: S.tts[k], quantity: qty }] } });
    if (r.status !== 201) throw new Error('order ' + r.text);
    const id = r.json.order.id; let tickets = [];
    if (pay) { r = await api('POST', `/orders/${id}/pay`, { token: T('buyer'), body: { card_number: '4242424242424242' } }); if (r.status !== 200) throw new Error('pay ' + r.text); tickets = r.json.tickets.map(t => ({ id: t.id, code: t.code })); }
    S.orders[k][ok] = { id, tickets };
  }
}
// org 2
r = await api('POST', '/orgs', { token: T('xo'), body: { name: 'J2 Other', slug: `j2-b-${RUN}` } });
S.org2.id = r.json.org.id;
r = await api('POST', `/orgs/${S.org2.id}/members`, { token: T('xo'), body: { email: S.users.xs.email, role: 'staff' } });
r = await api('POST', `/orgs/${S.org2.id}/teams`, { token: T('xo'), body: { name: 'X Root' } }); S.org2.team = r.json.team.id;
r = await api('POST', `/orgs/${S.org2.id}/teams/${S.org2.team}/members`, { token: T('xo'), body: { user_id: S.users.xs.id, role: 'lead' } });
r = await api('POST', `/orgs/${S.org2.id}/events`, { token: T('xo'), body: { title: 'X ev', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-06-01T10:00', ends_at_local: '2027-06-01T12:00', team_id: S.org2.team } });
S.org2.event = r.json.event.id;
saveState('state', S);
console.log('setup ok', S.org);
