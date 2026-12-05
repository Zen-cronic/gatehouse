// C5: payment racing cancel, and payment racing expiry.
// Pass: each order ends `paid` with its tickets and one payment entry, or not
// paid with no tickets, no entry and its stock back; never both.
// The expiry half needs the stack started with ORDER_HOLD_SECONDS=3; with a
// longer hold it is reported as not run.
import { api, holdSeconds, ledger, order, pay, registerUsers, remaining, requireRoutes, routeExists, runRounds, setupEvent, show, sleep, tally, together } from '../lib.mjs';

const ID = 'C5';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`], ['POST', `/api/orders/${ZERO}/cancel`]]);
const hasLedger = await routeExists('GET', `/api/orgs/${ZERO}/ledger`);

const [owner, buyer] = await registerUsers(2);
let expiryRan = false;

async function checkEndState(org, event, tt, id, label, sent) {
  const detail = await api('GET', `/api/orders/${id}`, { token: buyer.token });
  const status = detail.body?.order?.status;
  const tickets = detail.body?.tickets?.length ?? -1;
  // Without the ledger route the entry count is taken as what the status implies.
  const payments = hasLedger ? (await ledger(owner.token, org.id)).entries.filter((e) => e.order_id === id && e.type === 'payment').length : status === 'paid' ? 1 : 0;
  const left = await remaining(event.id, tt.id);
  const paidOk = status === 'paid' && tickets === 2 && payments === 1 && left === 8;
  const unpaidOk = ['cancelled', 'expired'].includes(status) && tickets === 0 && payments === 0 && left === 10;
  if (paidOk || unpaidOk) return { outcome: status, repro: [] };
  return { outcome: 'broken', repro: [`${label}: ${sent}`, `end state: status ${status}, tickets ${tickets}, payment entries ${payments}, remaining ${left} of 10`, show(detail)] };
}

await runRounds(ID, async () => {
  const numbers = { paid: 0, cancelled: 0, expired: 0, broken: 0 };
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 10, price_cents: 2700 }]);
  const tt2 = (await setupEvent(owner, [{ quantity: 10, price_cents: 2700 }]));

  // Payment racing cancel.
  const o = await order(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity: 2 }]);
  if (o.status !== 201) return { ok: false, repro: [show(o)] };
  const id = o.body.order.id;
  const res = await together([
    () => pay(buyer.token, id), () => api('POST', `/api/orders/${id}/cancel`, { token: buyer.token }),
    () => pay(buyer.token, id), () => api('POST', `/api/orders/${id}/cancel`, { token: buyer.token }),
  ]);
  const a = await checkEndState(org, event, tt, id, 'pay x2 and cancel x2 at once', JSON.stringify(tally(res)));
  numbers[a.outcome] = (numbers[a.outcome] || 0) + 1;
  repro.push(...a.repro);

  // Payment racing expiry.
  const e = tt2;
  const o2 = await order(buyer.token, e.event.id, [{ ticket_type_id: e.ticketTypes[0].id, quantity: 2 }]);
  if (o2.status !== 201) return { ok: false, repro: [show(o2)] };
  const hold = holdSeconds(o2.body.order);
  if (hold !== null && hold <= 5) {
    expiryRan = true;
    const at = Date.parse(o2.body.order.expires_at);
    // Pays from 400 ms before expires_at to 400 ms after, every 100 ms.
    const shots = [];
    for (let off = -400; off <= 400; off += 100) {
      shots.push((async () => { await sleep(Math.max(0, at + off - Date.now())); return pay(buyer.token, o2.body.order.id); })());
    }
    const r2 = await Promise.all(shots);
    await sleep(2500);
    const b = await checkEndState(e.org, e.event, e.ticketTypes[0], o2.body.order.id, 'pays every 100 ms from 400 ms before expires_at to 400 ms after', JSON.stringify(tally(r2)));
    numbers[b.outcome] = (numbers[b.outcome] || 0) + 1;
    repro.push(...b.repro);
  }
  return { ok: !repro.length, numbers, repro, note: [expiryRan ? null : 'payment racing expiry not run: the stack hold is longer than 5 s (start it with ORDER_HOLD_SECONDS=3)', hasLedger ? null : 'ledger route not built: payment entries not checked'].filter(Boolean).join('; ') || undefined };
});
