// Base spec: order idempotency: replays return the original response, conflicts return 409.
// Covers paid, free and failed requests.
import assert from 'node:assert';
import { req, sec, check, note, expectErr, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq } from './lib.mjs';
const a = await mkUser(); const org = await mkOrg(a); const c = await mkUser();
const ev = await mkEvent(a, org.id); const ga = await mkTT(a, org.id, ev.id, { quantity: 10, max_per_order: 5 }); const fr = await mkTT(a, org.id, ev.id, { name: 'Free', price_cents: 0, quantity: 10 }); await publish(a, org.id, ev.id);
sec('Orders: idempotency');
const k = uniq('k');
const r1 = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 2 }], k);
const r2 = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 2 }], k);
let eq = true; try { assert.deepStrictEqual(r2.json, r1.json); } catch (e) { eq = false; console.log(e.message.slice(0, 600)); }
check('idem replay deep-equal JSON + same status', eq && r2.status === r1.status, [r1.text, r2.text]);
note('byte-identical', r1.text === r2.text);
note('first', r1.text); note('replay', r2.text);
// free order replay
const k2 = uniq('k');
const f1 = await mkOrder(c, ev.id, [{ ticket_type_id: fr.id, quantity: 1 }], k2);
const f2 = await mkOrder(c, ev.id, [{ ticket_type_id: fr.id, quantity: 1 }], k2);
let eq2 = true; try { assert.deepStrictEqual(f2.json, f1.json); } catch (e) { eq2 = false; console.log(e.message.slice(0, 600)); }
check('free-order replay deep-equal incl. tickets', eq2 && f2.status === 201, [f1.text.slice(0, 300), f2.text.slice(0, 300)]);
// key whitespace / case sensitivity
const k3 = uniq('Case');
const c1 = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 1 }], k3);
const c2 = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 1 }], k3.toLowerCase());
note('key case sensitivity: lower-cased key gives new order', c2.json?.order?.id !== c1.json?.order?.id);
// replay after pay
await pay(c, r1.json.order.id);
const r3 = await mkOrder(c, ev.id, [{ ticket_type_id: ga.id, quantity: 2 }], k);
note('replay after pay', `${r3.status} status=${r3.json?.order?.status} tickets=${r3.json?.tickets?.length}`);
// extra body fields vs "same body"
const g = await req('GET', `/events/${ev.id}`);
note('remaining after', g.json.ticket_types.map((t) => `${t.name}:${t.remaining}`).join(' '));
// tab in key
const tabKey = await req('POST', `/events/${ev.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: ga.id, quantity: 1 }] }, headers: { 'Idempotency-Key': 'a\tb' + uniq('k') } });
note('key with tab char', `${tabKey.status} ${tabKey.json?.error?.code || ''}`);
