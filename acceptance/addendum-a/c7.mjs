// Addendum A: rechecks the lead ledger summary against the entries it lists.
// Uses the fixture from setup.mjs.
import { api, check, loadState, summary, listAll } from './lib.mjs';
const S = loadState('state'); const O = `/orgs/${S.org}`; const T = (k) => S.users[k].token;
// map every org order to its event through the owner's order list
const all = await listAll(`${O}/orders?limit=100`, T('own')); const evKey = Object.fromEntries(Object.entries(S.events).map(([k, v]) => [v, k]));
const orderEv = Object.fromEntries(all.items.map(o => [o.id, evKey[o.event_id] || 'other']));
const leads = { own: ['jazz','mtl','music','none','sports','tor'], own2: ['jazz','mtl','music','none','sports','tor'], lt: ['jazz','music','sports','tor'], lm: ['jazz','music'], lj: ['jazz'], mu: ['jazz'], lmo: ['mtl'] };
const tot = {};
for (const [u, led] of Object.entries(leads)) {
  const l = await listAll(`${O}/ledger?limit=100`, T(u));
  const evs = [...new Set(l.items.map(i => orderEv[i.order_id] || '?'))].sort();
  const g = l.items.filter(i => i.type === 'payment').reduce((a, i) => a + i.amount_cents, 0), rf = l.items.filter(i => i.type === 'refund').reduce((a, i) => a + i.amount_cents, 0);
  const s = l.r.json.summary; tot[u] = { g, rf, n: l.items.length };
  check('ledger recheck', `${u}: entries only for [${led}] and summary equals their sums`, JSON.stringify(evs) === JSON.stringify(led) && s.gross_cents === g && s.refunded_cents === rf && s.net_cents === g - rf, { evs, s, g, rf });
}
// partition: Toronto-lead + Montreal-lead + none-team entries = owner totals
const noneG = (await listAll(`${O}/ledger?limit=100`, T('own'))).items.filter(i => orderEv[i.order_id] === 'none');
const ng = noneG.filter(i => i.type === 'payment').reduce((a, i) => a + i.amount_cents, 0), nr = noneG.filter(i => i.type === 'refund').reduce((a, i) => a + i.amount_cents, 0);
check('ledger recheck', 'Toronto lead + Montreal lead + no-team entries add up to the owner ledger', tot.lt.g + tot.lmo.g + ng === tot.own.g && tot.lt.rf + tot.lmo.rf + nr === tot.own.rf, { tot, ng, nr });
summary();
