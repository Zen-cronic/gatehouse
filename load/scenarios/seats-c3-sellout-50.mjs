// Seats C3 (and C4 with SEATS=5000 MAX_SEATS=10): a seated type sold out by
// 200 buyers, each choosing 1 to MAX_SEATS seats at random from the seats the
// public map last showed available, retrying up to 6 times, paying on a 201.
import { registerUsers, runRounds, tally } from '../lib.mjs';
import { checkSeats, checkAnswers, pickSeats, rint, seatLabels, seatOrder, setupSeated } from '../seats-lib.mjs';
import { api, pay, percentile } from '../lib.mjs';

const SEATS = Number(process.env.SEATS || 50);
const MAX = Number(process.env.MAX_SEATS || 3);
// MIN_SEATS and BUYERS were added by the seats builder after the load pass:
// SEATS=30 BUYERS=50 MIN_SEATS=2 MAX_SEATS=2 is "50 buyers, a random pair each, on 30 seats".
const MIN = Number(process.env.MIN_SEATS || 1);
const BUYERS = Number(process.env.BUYERS || 200);
const ID = process.env.ID || 'SEATS-C3';
const [owner] = await registerUsers(1);
const buyers = await registerUsers(BUYERS, 16);
let worst = 0;

await runRounds(ID, async () => {
  const labels = seatLabels(SEATS);
  const { org, event, tt } = await setupSeated(owner, labels, { max_per_order: Math.max(10, MAX) });
  const orders = [];
  const pays = [];
  const reads = [];
  // A shared view of the map, refreshed by whoever finds it stale (a small map
  // is cheap to read; the 5,000-seat one is read once per round up front).
  let free = new Set(labels);
  async function refresh() {
    if (SEATS > 500) return;
    const res = await api('GET', `/api/events/${event.id}/ticket-types/${tt.id}/seats?limit=100`);
    reads.push(res);
    if (res.status === 200) free = new Set(res.body.items.filter((s) => s.status === 'available').map((s) => s.label));
  }
  await Promise.all(buyers.map(async (b) => {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (!free.size) return;
      const want = pickSeats([...free], rint(Math.min(MIN, MAX), MAX));
      const r = await seatOrder(b.token, event.id, tt.id, want);
      orders.push(r);
      if (r.status === 201) {
        for (const s of want) free.delete(s);
        pays.push(await pay(b.token, r.body.order.id));
        return;
      }
      if (r.status === 409) await refresh();
      else return;
    }
  }));
  const jo = checkAnswers(orders, ['201', '409 seat_unavailable'], 'order');
  const jp = checkAnswers(pays, ['200'], 'pay');
  const jr = checkAnswers(reads, ['200'], 'seat map');
  worst = Math.max(worst, jo.worst, jp.worst, jr.worst);
  const lat = (rs) => { const v = rs.map((r) => r.ms); return `p50 ${percentile(v, 50)} / p95 ${percentile(v, 95)} / max ${Math.round(Math.max(0, ...v))} ms (${v.length})`; };
  console.log(`  latency: orders ${lat(orders)}; pays ${lat(pays)}; map reads ${lat(reads)}`);
  const inv = await checkSeats(owner, org, event, tt, labels);
  const repro = [...jo.problems, ...jp.problems, ...jr.problems, ...inv.problems];
  if (inv.counts.held !== 0) repro.push(`${inv.counts.held} seats still held although every winner paid`);
  // A sell-out must sell: when the buyers can take every seat, each seat is
  // sold (checkSeats has already refused a seat sold twice); in any case
  // something is sold and every payment answered 200.
  // A sell-out is expected when the buyers must take every seat even if each
  // takes the fewest it may (C3: 200 buyers on 50 seats; C8: 50 pairs on 30
  // seats). SELLOUT=0 or 1 overrides it.
  const sellout = process.env.SELLOUT ? process.env.SELLOUT === '1' : BUYERS * Math.min(MIN, MAX) >= SEATS;
  if (sellout && inv.counts.sold !== SEATS) repro.push(`${inv.counts.sold} of ${SEATS} seats sold: the scenario is a sell-out`);
  if (inv.counts.sold === 0 || pays.length === 0) repro.push('nothing was sold');
  if (repro.length) repro.push(`event ${event.id}, type ${tt.id} (${SEATS} seats); orders ${JSON.stringify(tally(orders))}; pays ${JSON.stringify(tally(pays))}`);
  const numbers = { orders: tally(orders), pays: tally(pays), sold: inv.counts.sold, available_left: inv.counts.available, worst_ms: Math.max(jo.worst, jp.worst) };
  return { ok: repro.length === 0, numbers, repro, note: `worst response ${worst} ms` };
});
