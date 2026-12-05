// Base spec: probes of edge cases (repeat refunds, reused keys, webhook event lists, email spacing).
// Prints results; no pass or fail.
import { req, note, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq } from './lib.mjs';
const a = await mkUser('Owner A'); const c = await mkUser('Buyer C'); const org = await mkOrg(a);
const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, { price_cents: 800, quantity: 5 }); await publish(a, org.id, e.id);
const R = (orderId, ids, key = uniq('k')) => req('POST', `/orgs/${org.id}/orders/${orderId}/refunds`, { token: a.token, body: { ticket_ids: ids }, headers: { 'Idempotency-Key': key } });
const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]); const p = await pay(c, o.json.order.id);
const r1 = await R(o.json.order.id, [p.json.tickets[0].id]);
const r2 = await R(o.json.order.id, [p.json.tickets[0].id]);
note('single-ticket order: refund, then refund the same ticket again with a new key', `${r1.status} then ${r2.status} ${r2.json?.error?.code}`);
// same key for order then refund
const k = uniq('shared');
const o2 = await mkOrder(a, e.id, [{ ticket_type_id: t.id, quantity: 1 }], k); const p2 = await pay(a, o2.json.order.id);
const r3 = await R(o2.json.order.id, [p2.json.tickets[0].id], k);
note('same Idempotency-Key used for an order and then a refund by one user', `${o2.status} then ${r3.status} ${r3.json?.error?.code || ''}`);
// two owners, same refund key
const wh = await req('POST', `/orgs/${org.id}/webhooks`, { token: a.token, body: { url: `https://${uniq('h')}.invalid/x`, events: ['order.paid', 'order.paid'] } });
note('webhook with duplicate event types', `${wh.status} ${JSON.stringify(wh.json?.webhook?.events || wh.json?.error?.code)}`);
const wh2 = await req('POST', `/orgs/${org.id}/webhooks`, { token: a.token, body: { url: `HTTPS://${uniq('h')}.INVALID/x`, events: ['order.paid'] } });
note('webhook upper-case scheme/host', `${wh2.status} ${wh2.json?.webhook?.url || wh2.json?.error?.code}`);
// order GET of expired order tickets
const reg = await req('POST', '/auth/register', { body: { email: `  ${uniq('sp')}@example.com `, password: 'correct-horse-battery', name: 'Sp' } });
note('register with spaces around email', `${reg.status} ${JSON.stringify(reg.json?.user?.email || reg.json?.error?.code)}`);
const lg = await req('POST', '/auth/login', { body: { email: a.email, password: a.password, remember: true } });
note('login with an extra field', `${lg.status} ${lg.json?.error?.code || ''}`);
const ev2 = await req('POST', `/orgs/${org.id}/events`, { token: a.token, body: { title: 'T', description: 'd', timezone: 'America/Toronto', starts_at_local: '2027-06-10T10:00', ends_at_local: '2027-06-10T12:00', cover_url: null } });
note('event create with cover_url: null (unknown field)', `${ev2.status} ${ev2.json?.error?.message || ''}`);
const full = (await req('GET', `/orgs/${org.id}/events/${e.id}`, { token: a.token })).json.event;
const rt = await req('PATCH', `/orgs/${org.id}/events/${e.id}`, { token: a.token, body: full });
note('PATCH event with the whole event object echoed back', `${rt.status} ${rt.json?.error?.message || ''}`);
const tt = await req('POST', `/orgs/${org.id}/events/${e.id}/ticket-types`, { token: a.token, body: { name: 'D', price_cents: 1, quantity: 1, description: 'x', currency: 'CAD' } });
note('ticket type with extra fields', `${tt.status} ${tt.json?.error?.message || ''}`);
const ord = await req('POST', `/events/${e.id}/orders`, { token: c.token, body: { items: [{ ticket_type_id: t.id, quantity: 1, name: 'x' }] }, headers: { 'Idempotency-Key': uniq('k') } });
note('order line with an extra field', `${ord.status} ${ord.json?.error?.message || ''}`);
const pc = await req('POST', `/orders/${ord.json?.order?.id || o.json.order.id}/pay`, { token: c.token, body: { card_number: '4242424242424242', exp: '12/30', cvc: '123' } });
note('pay with extra card fields (exp, cvc)', `${pc.status} ${pc.json?.error?.code || ''} ${pc.json?.error?.message || ''}`);
