// Order creation under concurrency, after the change to how it commits: no oversell,
// one order per key, one charge per order, and a ledger that balances.
import { api, reg, setup, order, pay, key, check, summary } from './lib.mjs';
for (let round = 0; round < 3; round++) {
  const { owner, org, event, ticketType } = await setup({ quantity: 10, max_per_order: 2 });
  const buyers = await Promise.all(Array.from({ length: 25 }, () => reg()));
  const rs = await Promise.all(buyers.map((b) => order(b.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }])));
  const ok = rs.filter((r) => r.status === 201); const so = rs.filter((r) => r.code === 'sold_out');
  check(`round ${round}: 25 buyers on 10 tickets: exactly 10 x 201, 15 x sold_out`, ok.length === 10 && so.length === 15, JSON.stringify(rs.map((r) => r.status)));
  const tt = (await api('GET', `/api/events/${event.id}`)).body.ticket_types[0]; check(`round ${round}: remaining 0`, tt.remaining === 0, String(tt.remaining));
  const winners = buyers.filter((_, i) => rs[i].status === 201); const orders = ok.map((r) => r.body.order);
  const pays = await Promise.all(winners.flatMap((b, i) => [pay(b.token, orders[i].id), pay(b.token, orders[i].id), api('POST', `/api/orders/${orders[i].id}/cancel`, { token: b.token })]));
  let paid = 0; let cancelled = 0; let bad = 0;
  for (let i = 0; i < winners.length; i++) { const [p1, p2, c] = pays.slice(i * 3, i * 3 + 3); const p200 = [p1, p2].filter((p) => p.status === 200).length; if (p200 === 1 && c.status === 409) paid++; else if (p200 === 0 && c.status === 200) cancelled++; else bad++; }
  check(`round ${round}: per order, either one payment wins or the cancel wins, never both`, bad === 0, `paid ${paid} cancelled ${cancelled} bad ${bad}`);
  const l = (await api('GET', `/api/orgs/${org.id}/ledger?limit=100`, { token: owner.token })).body; check(`round ${round}: one payment entry per paid order, gross = paid x 2500`, l.items.length === paid && l.summary.gross_cents === paid * 2500, JSON.stringify(l.summary));
  const after = (await api('GET', `/api/events/${event.id}`)).body.ticket_types[0]; check(`round ${round}: cancelled units are back on sale`, after.remaining === cancelled, `${after.remaining} vs ${cancelled}`);
  /* a fresh buyer, so the count below is only this key's order */ const one = await reg(); const k = key(); const same = await Promise.all(Array.from({ length: 8 }, () => order(one.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }], k)));
  if (cancelled > 0) { check(`round ${round}: 8 requests with one key: all 201 with one order id`, same.every((r) => r.status === 201) && new Set(same.map((r) => r.body.order.id)).size === 1, JSON.stringify(same.map((r) => r.status))); check(`round ${round}: exactly one order for that buyer`, (await api('GET', '/api/me/orders', { token: one.token })).body.items.length === 1); }
  else check(`round ${round}: 8 requests with one key on a sold-out type: all sold_out`, same.every((r) => r.code === 'sold_out'));
}
summary();
