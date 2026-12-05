import { api, reg, setup, order, check, expect, summary, sleep } from './lib.mjs';
const { owner, org, event, ticketType } = await setup({ quantity: 100000, max_per_order: 2 });
const buyers = await Promise.all(Array.from({ length: 20 }, () => reg()));
let stop = false; const codes = {};
const loops = buyers.map(async (b) => { while (!stop) { const r = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]); const k = `${r.status} ${r.code ?? ''}`; codes[k] = (codes[k] || 0) + 1; } });
await sleep(1500);
const t = Date.now(); const c = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token }); const ms = Date.now() - t;
await sleep(800); stop = true; await Promise.all(loops);
expect('cancel under 20 ordering buyers', c, 200); check('cancel answered within 5 s', ms < 5000, `${ms} ms`);
console.log('cancel ms:', ms, 'order answers:', JSON.stringify(codes));
check('no 5xx among order answers', !Object.keys(codes).some((k) => k.startsWith('5')));
const o = await api('GET', `/api/orgs/${org.id}/orders?limit=100`, { token: owner.token }); check('every listed order cancelled', o.body.items.every((x) => x.status === 'cancelled'), JSON.stringify([...new Set(o.body.items.map((x) => x.status))]));
// error format on a few edges
const e1 = await api('GET', '/api/nope'); check('unknown route: error body', e1.status === 404 && e1.code === 'not_found' && /application\/json/.test(e1.headers.get('content-type')));
const e2 = await api('POST', `/api/events/${event.id}/orders`, { token: owner.token, raw: '{bad', headers: { 'content-type': 'application/json', 'idempotency-key': 'k' } }); console.log('bad JSON on cancelled event:', e2.status, e2.code);
summary();
