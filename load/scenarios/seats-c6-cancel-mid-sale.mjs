// Seats C6: the owner cancels an event in the middle of a seated sale.
// 60 buyers loop ordering 1 to 3 random seats of a 300-seat type and paying;
// the owner cancels after about 400 ms. Afterwards no order is pending or paid
// (paid ones must be refunded), every ticket is void, the org ledger nets to
// zero, and every answer was a normal one under 2 s.
import { api, ledger, pay, registerUsers, runRounds, sleep, tally, together } from '../lib.mjs';
import { checkSeats, checkAnswers, pickSeats, rint, seatLabels, seatOrder, setupSeated } from '../seats-lib.mjs';

const ID = 'SEATS-C6';
const [owner] = await registerUsers(1);
const buyers = await registerUsers(60, 16);
let worst = 0;

await runRounds(ID, async () => {
  const labels = seatLabels(300);
  const { org, event, tt } = await setupSeated(owner, labels);
  const orders = [];
  const pays = [];
  let stop = false;
  const [cancel] = await together([
    async () => { await sleep(400); const r = await api('POST', `/api/orgs/${org.id}/events/${event.id}/cancel`, { token: owner.token }); setTimeout(() => { stop = true; }, 300); return r; },
    ...buyers.map((b) => async () => {
      while (!stop) {
        const r = await seatOrder(b.token, event.id, tt.id, pickSeats(labels, rint(1, 3)));
        orders.push(r);
        if (r.status === 201) pays.push(await pay(b.token, r.body.order.id));
        if (r.status === 404) return;
      }
    }),
  ]);
  const repro = [];
  const jc = checkAnswers([cancel], ['200'], 'cancel');
  const jo = checkAnswers(orders, ['201', '409 seat_unavailable', '404 not_found'], 'order');
  const jp = checkAnswers(pays, ['200', '409 invalid_order_state', '404 not_found'], 'pay');
  worst = Math.max(worst, jc.worst, jo.worst, jp.worst);
  repro.push(...jc.problems, ...jo.problems, ...jp.problems);
  const inv = await checkSeats(owner, org, event, tt, labels, { cancelled: true });
  repro.push(...inv.problems);
  const { summary } = await ledger(owner.token, org.id);
  if (!summary || summary.net_cents !== 0) repro.push(`ledger summary after cancel ${JSON.stringify(summary)}, expected net 0`);
  if (repro.length) repro.push(`event ${event.id}: owner POST /api/orgs/${org.id}/events/${event.id}/cancel during the sale; orders ${JSON.stringify(tally(orders))}; pays ${JSON.stringify(tally(pays))}`);
  return { ok: repro.length === 0, numbers: { orders: tally(orders), pays: tally(pays), end: inv.counts }, repro, note: `worst response ${worst} ms` };
});
