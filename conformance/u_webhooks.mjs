// Webhook routes and URL rules, and which actions queue a delivery (seen through the
// attempts list; the receiver here is a name that does not resolve, so every attempt
// is a failure with status_code null).
import { api, reg, setup, buy, order, addMember, key, uniq, check, expect, summary, sleep } from './lib.mjs';
const poll = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(400); } };
const { owner, org, event, ticketType } = await setup({ quantity: 2 }); const W = `/api/orgs/${org.id}/webhooks`;
const staff = await reg('Sam Staff'); await addMember(owner.token, org.id, staff.email, 'staff'); const out = await reg('Otto Outside');
const mk = (body, tok = owner.token) => api('POST', W, { token: tok, body }); const ALL = ['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled'];
const h = await mk({ url: `https://${uniq('hook')}.invalid/in`, events: ALL }); expect('owner registers', h, 201);
check('201 {webhook, secret}; webhook has no secret', typeof h.body.secret === 'string' && h.body.secret.length >= 32 && !('secret' in h.body.webhook) && h.body.webhook.events.length === 5 && Object.keys(h.body).sort().join() === 'secret,webhook');
const ls = await api('GET', W, { token: owner.token }); check('list without secrets', ls.status === 200 && ls.body.items.length === 1 && !JSON.stringify(ls.body).includes(h.body.secret));
expect('staff registers -> 403', await mk({ url: 'https://example.org/x', events: ALL }, staff.token), 403, 'forbidden'); expect('staff lists -> 403', await api('GET', W, { token: staff.token }), 403, 'forbidden'); expect('outsider -> 404', await api('GET', W, { token: out.token }), 404, 'not_found'); expect('no token -> 401', await api('GET', W), 401, 'unauthenticated');
for (const [n, url] of [['ftp scheme', 'ftp://example.org/x'], ['file scheme', 'file:///etc/passwd'], ['loopback', 'http://127.0.0.1:9/x'], ['localhost', 'http://localhost/x'], ['private 10/8', 'http://10.1.2.3/x'], ['private 192.168', 'https://192.168.1.10/x'], ['private 172.16', 'http://172.16.0.9/x'], ['link-local', 'http://169.254.10.10/x'], ['metadata', 'http://169.254.169.254/latest/meta-data'], ['IPv6 loopback', 'http://[::1]/x'], ['IPv4-mapped loopback', 'http://[::ffff:127.0.0.1]/x'], ['decimal loopback', 'http://2130706433/x'], ['0.0.0.0', 'http://0.0.0.0/x'], ['not a URL', 'nope'], ['credentials in URL', 'https://user:pw@example.org/x']]) expect(`url ${n} -> 400`, await mk({ url, events: ['order.paid'] }), 400, 'validation_error');
expect('unknown event type -> 400', await mk({ url: 'https://example.org/x', events: ['order.created'] }), 400, 'validation_error'); expect('empty events -> 400', await mk({ url: 'https://example.org/x', events: [] }), 400, 'validation_error'); expect('missing url -> 400', await mk({ events: ['order.paid'] }), 400, 'validation_error');
expect('http scheme accepted', await mk({ url: `http://${uniq('plain')}.invalid/x`, events: ['order.paid'] }), 201);
// actions that queue deliveries
const b = await reg('Bo Buyer'); const w = await reg('Wes Waiter'); const g = await buy(b.token, event.id, ticketType.id, 2);
await api('POST', `/api/events/${event.id}/ticket-types/${ticketType.id}/waitlist`, { token: w.token });
await api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: staff.token, body: { code: g.tickets[0].code } });
await api('POST', `/api/orgs/${org.id}/orders/${g.order.id}/refunds`, { token: owner.token, body: { ticket_ids: [g.tickets[1].id] }, headers: { 'idempotency-key': key() } });
const t0 = Date.now(); const cn = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token }); check('the triggering request is not slowed by delivery (cancel under 2 s)', cn.status === 200 && Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
const D = `${W}/${h.body.webhook.id}/deliveries?limit=100`; const types = async () => { const d = (await api('GET', D, { token: owner.token })).body.items; const m = {}; for (const x of d) (m[x.event_type] ??= new Set()).add(x.event_id); return { d, m }; };
const got = await poll(async () => { const { d, m } = await types(); return ALL.every((t) => m[t]) ? { d, m } : null; });
check('all five types were queued for the subscribed webhook', !!got, got ? '' : JSON.stringify(Object.keys((await types()).m)));
if (got) { const c = Object.fromEntries(Object.entries(got.m).map(([k, v]) => [k, v.size])); console.log('logical deliveries per type:', JSON.stringify(c));
  check('one logical delivery per action: paid 1, checked_in 1, promoted 1, cancelled 1; refunded 1 (API refund) + per-order refunds of the cancel', c['order.paid'] === 1 && c['ticket.checked_in'] === 1 && c['waitlist.promoted'] === 1 && c['event.cancelled'] === 1 && c['order.refunded'] >= 1, JSON.stringify(c));
  check('attempt items: status_code null (no response), created_at, attempt >= 1', got.d.every((x) => x.status_code === null && /Z$/.test(x.created_at) && x.attempt >= 1)); }
expect('deliveries of an unknown webhook -> 404', await api('GET', `${W}/${crypto.randomUUID()}/deliveries`, { token: owner.token }), 404, 'not_found'); expect('staff reads deliveries -> 403', await api('GET', D, { token: staff.token }), 403, 'forbidden');
await sleep(9000); const later = (await api('GET', D, { token: owner.token })).body.items; const per = {}; for (const x of later) per[x.event_id] = Math.max(per[x.event_id] ?? 0, x.attempt);
check('retries happen, same event id on every retry, never more than 5 attempts', Math.max(...Object.values(per)) >= 2 && Math.max(...Object.values(per)) <= 5, JSON.stringify(Object.values(per)));
expect('owner deletes', await api('DELETE', `${W}/${h.body.webhook.id}`, { token: owner.token }), 204); expect('deleted -> 404', await api('DELETE', `${W}/${h.body.webhook.id}`, { token: owner.token }), 404, 'not_found'); expect('deliveries of a deleted webhook -> 404', await api('GET', D, { token: owner.token }), 404, 'not_found');
summary();
