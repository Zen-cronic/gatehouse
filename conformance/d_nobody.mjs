import { api, reg, mkOrg, mkEvent, mkTT, publish, setup, order, pay, key, check, expect, summary } from './lib.mjs';
const J = { 'content-type': 'application/json' };
const variants = [
  ['json content-type, no body', { headers: J }],
  ['json content-type, body {}', { headers: J, raw: '{}' }],
  ['json content-type, body null', { headers: J, raw: 'null' }],
  ['json content-type, empty string', { headers: J, raw: '' }],
  ['no content-type, no body', {}],
  ['text/plain, no body', { headers: { 'content-type': 'text/plain' } }],
  ['content-length 0 + json', { headers: { ...J, 'content-length': '0' } }],
];
for (const [vn, opt] of variants) {
  const { owner, org, event, ticketType } = await setup({ quantity: 1 });
  const ev2 = await mkEvent(owner.token, org.id); await mkTT(owner.token, org.id, ev2.id);
  const b = await reg(); const w = await reg();
  expect(`[${vn}] publish`, await api('POST', `/api/orgs/${org.id}/events/${ev2.id}/publish`, { token: owner.token, ...opt }), 200);
  const o = await order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]);
  expect(`[${vn}] waitlist join`, await api('POST', `/api/events/${event.id}/ticket-types/${ticketType.id}/waitlist`, { token: w.token, ...opt }), 201);
  expect(`[${vn}] waitlist me (GET)`, await api('GET', `/api/events/${event.id}/ticket-types/${ticketType.id}/waitlist/me`, { token: w.token, headers: opt.headers }), 200);
  expect(`[${vn}] waitlist leave`, await api('DELETE', `/api/events/${event.id}/ticket-types/${ticketType.id}/waitlist`, { token: w.token, ...opt }), 204);
  expect(`[${vn}] order cancel`, await api('POST', `/api/orders/${o.body.order.id}/cancel`, { token: b.token, ...opt }), 200);
  expect(`[${vn}] event cancel`, await api('POST', `/api/orgs/${org.id}/events/${ev2.id}/cancel`, { token: owner.token, ...opt }), 200);
  expect(`[${vn}] GET list w/ header`, await api('GET', `/api/orgs/${org.id}/events`, { token: owner.token, headers: opt.headers }), 200);
  expect(`[${vn}] logout`, await api('POST', '/api/auth/logout', { token: w.token, ...opt }), 204);
}
summary();
