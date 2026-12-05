// Base spec, expiry part 1: creates unpaid orders and waitlist entries, saves their ids.
// Run 04-expiry-verify.mjs after ORDER_HOLD_SECONDS have passed.
import fs from 'node:fs';
import { req, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder } from './lib.mjs';
const a = await mkUser('Owner'); const org = await mkOrg(a);
const ev = await mkEvent(a, org.id);
const t1 = await mkTT(a, org.id, ev.id, { name: 'WL', quantity: 2, price_cents: 1000 });
const t2 = await mkTT(a, org.id, ev.id, { name: 'Plain', quantity: 3, price_cents: 500 });
await publish(a, org.id, ev.id);
const u1 = await mkUser('Buyer1'); const w1 = await mkUser('Wait1'); const w2 = await mkUser('Wait2'); const w3 = await mkUser('Wait3');
const o1 = await mkOrder(u1, ev.id, [{ ticket_type_id: t1.id, quantity: 2 }]);
const o2 = await mkOrder(u1, ev.id, [{ ticket_type_id: t2.id, quantity: 2 }]);
const j1 = await req('POST', `/events/${ev.id}/ticket-types/${t1.id}/waitlist`, { token: w1.token });
const j2 = await req('POST', `/events/${ev.id}/ticket-types/${t1.id}/waitlist`, { token: w2.token });
const j3 = await req('POST', `/events/${ev.id}/ticket-types/${t1.id}/waitlist`, { token: w3.token });
console.log(o1.status, o2.status, j1.status, j1.text, j2.status, j2.text, j3.status, j3.text);
console.log('expires', o1.json.order.expires_at, 'now', new Date().toISOString());
fs.writeFileSync(new URL('./expiry-state.json', import.meta.url), JSON.stringify({ a, org, ev, t1, t2, u1, w1, w2, w3, o1: o1.json.order, o2: o2.json.order }, null, 1));
