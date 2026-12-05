// Seats C7: holds lapsing while buyers order the same seats.
// Needs a stack started with a short hold: set ORDER_HOLD_SECONDS (1 to 5) to
// the stack's hold, otherwise this script prints a "skipped" line and exits.
//   ORDER_HOLD_SECONDS=3 BASE_URL=http://localhost:8191 node load/scenarios/seats-c7-hold-lapse.mjs
// Each round: 10 holders each hold 2 seats of a 20-seat type and do not pay;
// the script waits until the hold has passed, then 30 other buyers order those
// same seats at once (each a random 1 or 2 of the lapsed seats, pairs often
// overlapping). Pass: the lapsed orders read as `expired`; paying a lapsed
// order is 409 invalid_order_state; each seat goes to at most one new order;
// the seat map, orders and `remaining` agree; every answer is normal and under 2 s.
import { api, finish, holdSeconds, pay, registerUsers, runRounds, sleep, tally, together } from '../lib.mjs';
import { checkSeats, checkAnswers, pickSeats, rint, seatLabels, seatOrder, setupSeated } from '../seats-lib.mjs';

const ID = 'SEATS-C7';
const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
if (!(HOLD >= 1 && HOLD <= 5)) finish({ id: ID, status: 'skip', note: `skipped: ORDER_HOLD_SECONDS is ${process.env.ORDER_HOLD_SECONDS ?? 'unset'}; set it to the stack's hold (1 to 5 s) to run this scenario` });

const [owner] = await registerUsers(1);
const holders = await registerUsers(10, 10);
const takers = await registerUsers(30, 10);
let worst = 0;

await runRounds(ID, async () => {
  const labels = seatLabels(20, 'H');
  const { org, event, tt } = await setupSeated(owner, labels);
  const held = await together(holders.map((h, i) => () => seatOrder(h.token, event.id, tt.id, [labels[2 * i], labels[2 * i + 1]])));
  const repro = [];
  const jh = checkAnswers(held, ['201'], 'hold order');
  repro.push(...jh.problems);
  const lapsed = held.map((r, i) => (r.status === 201 ? { id: r.body.order.id, token: holders[i].token, body: r.body.order } : null)).filter(Boolean);
  // The shortest hold seen: an order that waited its turn behind the others
  // shows a longer one, since `created_at` is taken before the wait.
  const seen = lapsed.reduce((least, l) => { const h = holdSeconds(l.body); return h === null ? least : least === null ? h : Math.min(least, h); }, null);
  if (seen !== null && Math.abs(seen - HOLD) > 1) return { skip: `the stack's hold is ${seen} s, not ORDER_HOLD_SECONDS=${HOLD}` };
  // A hold ends on a whole second, so it lasts from HOLD up to HOLD + 1 s
  // (docs/decisions/orders.md, H6). Waiting HOLD + 0.6 s, as this script
  // first did, sometimes ended before the hold did: the takers then got 409
  // and a late payment 200, both correct for a live hold. Fixed by the seats
  // builder after reproducing it.
  await sleep((HOLD + 1) * 1000 + 300);
  const lapsedSeats = labels.slice(0, 20);
  const res = await together(takers.map((t) => () => seatOrder(t.token, event.id, tt.id, pickSeats(lapsedSeats, rint(1, 2)))));
  const jo = checkAnswers(res, ['201', '409 seat_unavailable'], 'order on lapsed seats');
  const late = await together(lapsed.slice(0, 3).map((l) => () => pay(l.token, l.id)));
  const jl = checkAnswers(late, ['409 invalid_order_state'], 'pay a lapsed order');
  worst = Math.max(worst, jh.worst, jo.worst, jl.worst);
  repro.push(...jo.problems, ...jl.problems);
  const reads = await Promise.all(lapsed.map((l) => api('GET', `/api/orders/${l.id}`, { token: l.token })));
  for (const r of reads) if (r.body?.order?.status !== 'expired') repro.push(`lapsed order ${r.body?.order?.id} reads as ${r.body?.order?.status}, expected expired`);
  const inv = await checkSeats(owner, org, event, tt, labels);
  repro.push(...inv.problems);
  if (!res.some((r) => r.status === 201)) repro.push('no buyer got any lapsed seat');
  if (repro.length) repro.push(`event ${event.id}, type ${tt.id}: 10 holds of 2 seats left to lapse, then 30 buyers order them at once: ${JSON.stringify(tally(res))}`);
  return { ok: repro.length === 0, numbers: { new_orders: tally(res), late_pay: tally(late), end: inv.counts }, repro, note: `worst response ${worst} ms` };
});
