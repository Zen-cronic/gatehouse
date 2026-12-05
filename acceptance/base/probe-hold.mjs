// Base spec: prints the hold length the API applies to a new order.
// Used to time the expiry runs; no pass or fail.
import { req, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder } from './lib.mjs';
const a = await mkUser(); const org = await mkOrg(a); const c = await mkUser();
const ev = await mkEvent(a, org.id); const t = await mkTT(a, org.id, ev.id); await publish(a, org.id, ev.id);
const o = await mkOrder(c, ev.id, [{ ticket_type_id: t.id, quantity: 1 }]);
console.log('now', new Date().toISOString(), 'created', o.json.order.created_at, 'expires', o.json.order.expires_at, 'hold s =', (Date.parse(o.json.order.expires_at) - Date.parse(o.json.order.created_at)) / 1000);
