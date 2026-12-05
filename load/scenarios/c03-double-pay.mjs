// C3: double payment. 20 pay requests on one pending order at once.
// Pass: one 200, the rest 409 invalid_order_state; one payment entry for the
// order; tickets issued once.
import { code, ledger, order, pay, registerUsers, requireRoutes, routeExists, runRounds, setupEvent, show, tally, together, api } from '../lib.mjs';

const ID = 'C3';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`]]);
const hasLedger = await routeExists('GET', `/api/orgs/${ZERO}/ledger`);

const [owner, buyer] = await registerUsers(2);

await runRounds(ID, async () => {
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 50, price_cents: 3500 }]);
  const o = await order(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
  if (o.status !== 201) return { ok: false, repro: [show(o)] };
  const id = o.body.order.id;
  const res = await together(Array.from({ length: 20 }, () => () => pay(buyer.token, id)));
  const ok = res.filter((r) => r.status === 200).length;
  const conflicts = res.filter((r) => r.status === 409 && code(r) === 'invalid_order_state').length;
  const payments = hasLedger ? (await ledger(owner.token, org.id)).entries.filter((e) => e.order_id === id && e.type === 'payment') : null;
  const detail = await api('GET', `/api/orders/${id}`, { token: buyer.token });
  const tickets = detail.body?.tickets?.length;
  const repro = [];
  if (ok !== 1 || conflicts !== 19) repro.push(`20 x POST /api/orders/${id}/pay {"card_number":"4242..."} at once: ${JSON.stringify(tally(res))}`);
  if (payments && (payments.length !== 1 || payments[0]?.amount_cents !== 7000)) repro.push(`ledger payment entries for the order: ${JSON.stringify(payments)}`);
  if (tickets !== 2) repro.push(`GET /api/orders/${id} shows ${tickets} tickets, expected 2: ${show(detail)}`);
  return { ok: !repro.length, numbers: { pay_200: ok, pay_409: conflicts, payment_entries: payments ? payments.length : 0 }, repro, note: hasLedger ? undefined : 'ledger route not built: the one-payment-entry check was not run' };
});
