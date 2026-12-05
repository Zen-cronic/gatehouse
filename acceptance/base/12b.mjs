// Base spec: probes precedence for a refund on a pending order with a malformed body.
// Prints results; no pass or fail.
import { req, note, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq } from './lib.mjs';
const a = await mkUser('Owner A'); const c = await mkUser('Buyer C'); const org = await mkOrg(a);
const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id); await publish(a, org.id, e.id);
const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
const R = (body, key = uniq('k')) => req('POST', `/orgs/${org.id}/orders/${o.json.order.id}/refunds`, { token: a.token, body, headers: key === null ? {} : { 'Idempotency-Key': key } });
for (const [l, body, key] of [['no Idempotency-Key', { ticket_ids: ['x'] }, null], ['ticket_ids missing', {}, undefined], ['ticket_ids string', { ticket_ids: 'abc' }, undefined], ['ticket_ids [5]', { ticket_ids: [5] }, undefined], ['empty ticket_ids', { ticket_ids: [] }, undefined], ['unknown extra field', { ticket_ids: ['x'], zz: 1 }, undefined]]) {
  const r = await R(body, key); note(`refund on PENDING order, ${l}`, `${r.status} ${r.json?.error?.code}`);
}
const bad = await req('POST', `/orgs/${org.id}/orders/${o.json.order.id}/refunds`, { token: a.token, raw: '{bad', headers: { 'Idempotency-Key': uniq('k'), 'Content-Type': 'application/json' } });
note('refund on PENDING order, malformed JSON', `${bad.status} ${bad.json?.error?.code}`);
