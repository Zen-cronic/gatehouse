// Addendum A: leads: refunds, the lead ledger and lead webhooks with their deliveries.
// Uses the fixture from setup.mjs.
import { api, check, expect, note, loadState, saveState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token; const U = (k) => S.users[k].id;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const mkHook = (u, n) => api('POST', `${O}/webhooks`, { token: T(u), body: { url: `https://j2-tester-${n}-nonexistent.invalid/hook`, events: ['ticket.checked_in'] } });
const H = {}; const P = 'Leads: webhooks';
for (const u of ['own', 'own2', 'lt', 'lm', 'lj', 'mu', 'lmo']) {
  const r = await mkHook(u, u);
  check(u.startsWith('own') ? 'rule2 owners' : P, `${u} creates webhook -> 201 {webhook, secret}`, r.status === 201 && r.json.webhook?.id && typeof r.json.secret === 'string', r.text.slice(0, 200));
  H[u] = r.json?.webhook?.id;
}
for (const u of ['mm', 'ms', 'mt', 'sn', 'f1']) expect(P, `non-lead staff ${u} creates webhook`, await mkHook(u, u), 403, 'forbidden');
for (const u of ['mm', 'sn']) expect(P, `non-lead staff ${u} lists webhooks`, await api('GET', `${O}/webhooks`, { token: T(u) }), 403, 'forbidden');
expect(P, 'non-member creates webhook', await mkHook('buyer', 'b'), 404, 'not_found');
for (const u of ['lt', 'lm', 'lj', 'mu', 'lmo']) {
  const l = await listAll(`${O}/webhooks`, T(u));
  check(P, `${u} lists only their own webhook, no secret`, l.status === 200 && l.items.length === 1 && l.items[0].id === H[u] && !JSON.stringify(l.items).includes('whsec_') && !('secret' in l.items[0]), l.items.map(i => i.id));
}
let l = await listAll(`${O}/webhooks`, T('own')); const ownIds = l.items.map(i => i.id);
note(`OPEN owner webhook list has ${ownIds.length} items; includes own=${ownIds.includes(H.own)} own2=${ownIds.includes(H.own2)} leads'=${['lt','lm','lj','mu','lmo'].filter(u => ownIds.includes(H[u])).length}/5`);
check('rule2 owners', "owner lists the org's owner-created webhooks (own + second owner's)", ownIds.includes(H.own) && ownIds.includes(H.own2), ownIds);
l = await listAll(`${O}/webhooks`, T('own2')); check('rule2 owners', "second owner (in a team) lists both owners' webhooks", l.items.some(i => i.id === H.own) && l.items.some(i => i.id === H.own2), l.items.map(i => i.id));
expect(P, "lead deletes another lead's webhook (ancestor lead -> descendant lead's)", await api('DELETE', `${O}/webhooks/${H.lj}`, { token: T('lt') }), 404, 'not_found');
expect(P, "lead deletes co-lead's webhook (same team)", await api('DELETE', `${O}/webhooks/${H.mu}`, { token: T('lj') }), 404, 'not_found');
expect(P, "lead deletes owner's webhook", await api('DELETE', `${O}/webhooks/${H.own}`, { token: T('lm') }), 404, 'not_found');
expect(P, "lead reads deliveries of owner's webhook", await api('GET', `${O}/webhooks/${H.own}/deliveries`, { token: T('lm') }), 404, 'not_found');
expect(P, "lead reads deliveries of another lead's webhook", await api('GET', `${O}/webhooks/${H.lm}/deliveries`, { token: T('lj') }), 404, 'not_found');
expect(P, 'lead reads deliveries of own webhook', await api('GET', `${O}/webhooks/${H.lm}/deliveries`, { token: T('lm') }), 200);
expect(P, 'member deletes a lead webhook', await api('DELETE', `${O}/webhooks/${H.lm}`, { token: T('mm') }), 403, 'forbidden');
let r = await api('GET', `${O}/webhooks/${H.lm}/deliveries`, { token: T('own') }); note(`OPEN owner reads deliveries of a lead's webhook -> ${r.status} ${r.code || ''}`);
const viewer = (u) => (['own', 'own2'].includes(u) ? u : u);
const count = async (u) => { const d = await listAll(`${O}/webhooks/${H[u]}/deliveries`, T(viewer(u))); return d.status === 200 ? d.items.length : -d.status; };
const counts = async () => { const o = {}; for (const u of Object.keys(H)) o[u] = await count(u); return o; };
const checkin = (k, o, i) => api('POST', `${O}/events/${S.events[k]}/check-in`, { token: T('own'), body: { code: S.orders[k][o].tickets[i].code } });
const waitFor = async (u, min, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if ((await count(u)) >= min) return true; await sleep(1000); } return false; };
const D = 'Leads: webhook delivery scope (attempt log, unresolvable host)';
let c = await counts(); check(D, 'no attempts before any check-in', Object.values(c).every(n => n === 0), c);
r = await checkin('sports', 'c', 0); if (r.status !== 200) note('checkin sports failed ' + r.text);
const got = await waitFor('own', 1); await sleep(2500); c = await counts(); note('after Sports check-in: ' + JSON.stringify(c));
if (!got) note('owner webhook logged no attempt within 20s: delivery scope cannot be told apart through the attempt log');
const d1 = await api('GET', `${O}/webhooks/${H.own}/deliveries`, { token: T('own') }); note('delivery item sample: ' + JSON.stringify(d1.json?.items?.[0]));
check(D, 'Sports check-in: both owner webhooks get it', c.own > 0 && c.own2 > 0, c);
check(D, 'Sports check-in: Toronto lead webhook gets it', c.lt > 0, c);
check(D, 'Sports check-in: Music/Jazz/Montreal lead webhooks get nothing', c.lm === 0 && c.lj === 0 && c.mu === 0 && c.lmo === 0, c);
r = await checkin('music', 'c', 0); await waitFor('lm', 1); await sleep(2500); c = await counts(); note('after Music check-in: ' + JSON.stringify(c));
check(D, 'Music check-in: Music lead webhook gets it', c.lm > 0, c);
check(D, 'Music check-in: Jazz leads (below) and Montreal lead get nothing', c.lj === 0 && c.mu === 0 && c.lmo === 0, c);
r = await checkin('none', 'c', 0); await sleep(7000); c = await counts(); note('after no-team check-in: ' + JSON.stringify(c));
check(D, 'no-team event check-in: lead webhooks that never fired still at 0 (nobody leads it)', c.lj === 0 && c.mu === 0 && c.lmo === 0, c);
r = await checkin('jazz', 'c', 1); await waitFor('lj', 1); await sleep(2500); c = await counts(); note('after Jazz check-in: ' + JSON.stringify(c));
check(D, 'Jazz check-in: both Jazz leads get it (incl. multi-team user)', c.lj > 0 && c.mu > 0, c);
check(D, 'Jazz check-in: Montreal lead gets nothing', c.lmo === 0, c);
// lead removed keeps webhook, gets nothing
const K = 'Leads: removed lead keeps webhooks';
r = await api('DELETE', `${O}/teams/${S.teams.mtl}/members/${U('lmo')}`, { token: T('own') }); expect(K, 'owner removes Montreal lead from their last team', r, 204);
r = await api('GET', `${O}/webhooks`, { token: T('lmo') }); note(`OPEN former lead (now staff in no team) lists webhooks -> ${r.status} ${r.code || ''} ${r.status === 200 ? r.json.items.length + ' items' : ''}`);
r = await api('DELETE', `${O}/webhooks/${H.lmo}`, { token: T('lmo') }); note(`OPEN former lead deletes own webhook -> ${r.status} ${r.code || ''}`); const formerDeleted = r.status === 204;
r = await checkin('mtl', 'b', 0); await sleep(7000);
r = await api('POST', `${O}/teams/${S.teams.mtl}/members`, { token: T('own'), body: { user_id: U('lmo'), role: 'lead' } });
if (!formerDeleted) {
  l = await listAll(`${O}/webhooks`, T('lmo'));
  check(K, 'after becoming lead again, the old webhook is still theirs', l.items.length === 1 && l.items[0].id === H.lmo, l.items.map(i => i.id));
  check(K, 'it received nothing while they led no events', (await count('lmo')) === 0, await count('lmo'));
  r = await checkin('mtl', 'b', 1); const g = await waitFor('lmo', 1);
  check(K, 'it receives again once they lead events', g, await count('lmo'));
}
// cleanup
r = await api('DELETE', `${O}/webhooks/${H.mu}`, { token: T('own') }); note(`OPEN owner deletes a lead's webhook -> ${r.status} ${r.code || ''}`);
r = await api('DELETE', `${O}/webhooks/${H.lm}`, { token: T('lm') }); check(P, 'lead deletes own webhook -> 204', r.status === 204, r.text);
expect(P, 'deleted webhook: delete again', await api('DELETE', `${O}/webhooks/${H.lm}`, { token: T('lm') }), 404, 'not_found');
for (const u of ['lt', 'lj', 'mu', 'lmo']) await api('DELETE', `${O}/webhooks/${H[u]}`, { token: T(u) });
for (const u of ['own', 'own2']) await api('DELETE', `${O}/webhooks/${H[u]}`, { token: T('own') });
l = await listAll(`${O}/webhooks`, T('own')); note(`webhooks left for owner: ${l.items.length}`);
summary();
