// C7: refund races. (a) One ticket refunded by 10 requests with different keys.
// (b) A refund racing a check-in of the same ticket.
// Pass: one refund entry for the ticket; exactly one of refund and check-in wins.
import { api, buy, code, ledger, refund, registerUsers, requireRoutes, runRounds, setupEvent, show, tally, together } from '../lib.mjs';

const ID = 'C7';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`], ['POST', `/api/orgs/${ZERO}/orders/${ZERO}/refunds`], ['POST', `/api/orgs/${ZERO}/events/${ZERO}/check-in`], ['GET', `/api/orgs/${ZERO}/ledger`]]);

const [owner, buyer] = await registerUsers(2);

await runRounds(ID, async () => {
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 20, price_cents: 5500 }]);

  // (a) ten refunds of one ticket with different keys.
  const a = await buy(buyer.token, event.id, tt.id, 2);
  const target = a.tickets[0];
  const ra = await together(Array.from({ length: 10 }, () => () => refund(owner.token, org.id, a.order.id, [target.id])));
  const won = ra.filter((r) => r.status === 201).length;
  const already = ra.filter((r) => r.status === 409 && code(r) === 'already_refunded').length;
  let { entries } = await ledger(owner.token, org.id);
  const refundsA = entries.filter((e) => e.order_id === a.order.id && e.type === 'refund');
  if (won !== 1 || already !== 9) repro.push(`10 x POST /api/orgs/${org.id}/orders/${a.order.id}/refunds {"ticket_ids":["${target.id}"]} with different keys at once: ${JSON.stringify(tally(ra))}`);
  if (refundsA.length !== 1 || refundsA[0].amount_cents !== 5500) repro.push(`refund entries for the order: ${JSON.stringify(refundsA)}`);

  // (b) a refund racing a check-in.
  const b = await buy(buyer.token, event.id, tt.id, 1);
  const t = b.tickets[0];
  const [rf, ci] = await together([
    () => refund(owner.token, org.id, b.order.id, [t.id]),
    () => api('POST', `/api/orgs/${org.id}/events/${event.id}/check-in`, { token: owner.token, body: { code: t.code } }),
  ]);
  const refundWon = rf.status === 201 && ci.status === 409 && code(ci) === 'ticket_void';
  const checkinWon = ci.status === 200 && rf.status === 409 && code(rf) === 'ticket_checked_in';
  ({ entries } = await ledger(owner.token, org.id));
  const refundsB = entries.filter((e) => e.order_id === b.order.id && e.type === 'refund').length;
  const detail = await api('GET', `/api/orders/${b.order.id}`, { token: buyer.token });
  const finalStatus = detail.body?.tickets?.[0]?.status;
  if (!refundWon && !checkinWon) repro.push(`refund and check-in of ticket ${t.id} at once: refund ${show(rf)}; check-in ${show(ci)}`);
  if (refundWon && (refundsB !== 1 || finalStatus !== 'void')) repro.push(`refund won but entries ${refundsB}, ticket ${finalStatus}`);
  if (checkinWon && (refundsB !== 0 || finalStatus !== 'checked_in')) repro.push(`check-in won but refund entries ${refundsB}, ticket ${finalStatus}`);
  return { ok: !repro.length, numbers: { refund_201: won, already_refunded_409: already, race_refund_won: refundWon ? 1 : 0, race_checkin_won: checkinWon ? 1 : 0 }, repro };
});
