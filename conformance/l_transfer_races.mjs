import { api, reg, setup, buy, addMember, key, check, summary } from './lib.mjs';
const X = (tok, id, to) => api('POST', `/api/tickets/${id}/transfer`, { token: tok, body: { to_email: to } });
const { owner, org, event, ticketType } = await setup({ quantity: 100, max_per_order: 30 });
const b = await reg(); const r1 = await reg(); const r2 = await reg(); const N = 8;
const tk = (await buy(b.token, event.id, ticketType.id, 3 * N)).tickets; const bad = [];
for (let i = 0; i < N; i++) {
  const t = tk[i]; const [x, c] = await Promise.all([X(b.token, t.id, r1.email), api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: owner.token, body: { code: t.code } })]);
  const ok = (x.status === 200 && c.status === 404) || (x.status === 409 && x.code === 'ticket_checked_in' && c.status === 200); if (!ok) bad.push(`ci ${x.status} ${x.code} / ${c.status} ${c.code}`);
}
check(`transfer vs check-in x${N}: exactly one wins`, bad.length === 0, bad.join('; ')); bad.length = 0;
for (let i = N; i < 2 * N; i++) {
  const t = tk[i]; const [x, r] = await Promise.all([X(b.token, t.id, r1.email), api('POST', `/api/orgs/${org.id}/orders/${t.order_id}/refunds`, { token: owner.token, body: { ticket_ids: [t.id] }, headers: { 'idempotency-key': key() } })]);
  const ok = r.status === 201 && (x.status === 200 || (x.status === 409 && x.code === 'ticket_void')); if (!ok) bad.push(`rf ${x.status} ${x.code} / ${r.status} ${r.code}`);
}
check(`transfer vs refund x${N}: refund lands, transfer 200 or ticket_void`, bad.length === 0, bad.join('; ')); bad.length = 0;
for (let i = 2 * N; i < 3 * N; i++) {
  const t = tk[i]; const [x, y] = await Promise.all([X(b.token, t.id, r1.email), X(b.token, t.id, r2.email)]); const s = [x.status, y.status].sort().join();
  if (s !== '200,404') bad.push(`tt ${x.status} ${x.code} / ${y.status} ${y.code}`);
  else { const g = await api('GET', `/api/tickets/${t.id}`, { token: x.status === 200 ? r1.token : r2.token }); if (g.status !== 200 || g.body.ticket.transfer_count !== 1) bad.push(`winner read ${g.status} count ${g.body?.ticket?.transfer_count}`); }
}
check(`two transfers x${N}: one 200, the other 404, count 1`, bad.length === 0, bad.join('; '));
summary();
