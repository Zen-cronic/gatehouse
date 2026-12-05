// Base spec: webhook delivery attempts to an unresolvable host: logging, retries, no slowdown.
// Checks the deliveries list.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await mkUser('Owner'); const c = await mkUser('Buyer'); const org = await mkOrg(a);
const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, { price_cents: 700, quantity: 5 }); await publish(a, org.id, e.id);
sec('Webhooks: delivery (unresolvable .invalid host only)');
const WH = `/orgs/${org.id}/webhooks`;
const w1 = await req('POST', WH, { token: a.token, body: { url: `https://${uniq('h')}.invalid/hook`, events: ['order.paid', 'ticket.checked_in'] } });
const w2 = await req('POST', WH, { token: a.token, body: { url: `https://${uniq('h')}.invalid/hook`, events: ['order.refunded'] } });
check('register 2 webhooks', w1.status === 201 && w2.status === 201, [w1.text.slice(0, 100)]);
const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
const t0 = Date.now(); const p = await pay(c, o.json.order.id); const payMs = Date.now() - t0;
check('pay not slowed by webhook (<1s)', p.status === 200 && payMs < 1000, payMs);
const D1 = `${WH}/${w1.json.webhook.id}/deliveries`; const D2 = `${WH}/${w2.json.webhook.id}/deliveries`;
await sleep(1500);
let d = await req('GET', D1, { token: a.token });
note('deliveries after 1.5s', d.text.slice(0, 600));
check('first attempt logged with status_code null and created_at Z', d.json.items.length >= 1 && d.json.items[0].status_code === null && isZ(d.json.items[0].created_at), d.json.items[0]);
note('delivery attempt keys', Object.keys(d.json.items[0] || {}).join(','));
check('unsubscribed webhook got nothing for order.paid', (await req('GET', D2, { token: a.token })).json.items.length === 0);
check('deliveries list has no secret or ticket code', !d.text.includes(w1.json.secret) && !p.json.tickets.some((k) => d.text.includes(k.code)));
const ci = await req('POST', `/orgs/${org.id}/events/${e.id}/check-in`, { token: a.token, body: { code: p.json.tickets[0].code } });
check('check-in 200 with failing webhook', ci.status === 200);
await sleep(36000);
d = await req('GET', `${D1}?limit=100`, { token: a.token });
const items = d.json.items;
const key = (x) => x.event_id || x.delivery_id || x.event?.id || x.id;
note('attempts total', items.length);
note('attempt sample', JSON.stringify(items.slice(0, 2)));
const groups = {}; for (const it of items) { const k = it.event_id ?? it.delivery_id ?? it.event_type ?? it.type ?? 'all'; (groups[k] ??= []).push(it); }
note('groups', JSON.stringify(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length]))));
check('2 logical deliveries x 5 attempts = 10 attempts, all status_code null', items.length === 10 && items.every((x) => x.status_code === null), items.length);
for (const [k, v] of Object.entries(groups)) { const ts = v.map((x) => Date.parse(x.created_at)).sort((x, y) => x - y); const gaps = ts.slice(1).map((x, i) => (x - ts[i]) / 1000); note(`gaps for ${k} (expect ~2,4,8,16)`, gaps.join(',')); if (v.length === 5) check(`backoff gaps ~2,4,8,16 for ${k}`, [2, 4, 8, 16].every((g, i) => Math.abs(gaps[i] - g) <= 1.5), gaps); }
const ts = items.map((x) => Date.parse(x.created_at)); check('attempts listed oldest first', ts.every((x, i) => i === 0 || x >= ts[i - 1]));
await sleep(20000);
const d3 = await req('GET', `${D1}?limit=100`, { token: a.token });
check('no more than 5 attempts per delivery after waiting further', d3.json.items.length === 10, d3.json.items.length);
const del = await req('DELETE', `${WH}/${w1.json.webhook.id}`, { token: a.token });
check('delete webhook 204', del.status === 204);
expectErr('deliveries of deleted webhook 404', await req('GET', D1, { token: a.token }), 404, 'not_found');
summary();
