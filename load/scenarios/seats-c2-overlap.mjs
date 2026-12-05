// Seats C2: three buyers ask for overlapping pairs at once (A1+A2, A2+A3, A3+A1).
// Any two pairs share a seat, so at most one order may succeed, and nothing
// may be half-held. Five bursts per round on fresh ticket types.
import { registerUsers, runRounds, tally, together } from '../lib.mjs';
import { checkSeats, checkAnswers, setupSeated } from '../seats-lib.mjs';
import { seatOrder } from '../seats-lib.mjs';

const ID = 'SEATS-C2';
const [owner] = await registerUsers(1);
const buyers = await registerUsers(3, 3);
const PAIRS = [['A1', 'A2'], ['A2', 'A3'], ['A3', 'A1']];
let worst = 0;

await runRounds(ID, async () => {
  const numbers = { bursts: 0, one_won: 0, none_won: 0, two_or_more_won: 0 };
  const repro = [];
  for (let burst = 0; burst < 5; burst++) {
    const labels = ['A1', 'A2', 'A3', 'A4'];
    const { org, event, tt } = await setupSeated(owner, labels);
    const res = await together(buyers.map((b, i) => () => seatOrder(b.token, event.id, tt.id, PAIRS[i])));
    const ok = res.filter((r) => r.status === 201).length;
    numbers.bursts++;
    if (ok === 1) numbers.one_won++; else if (ok === 0) numbers.none_won++; else numbers.two_or_more_won++;
    const j = checkAnswers(res, ['201', '409 seat_unavailable'], 'order');
    worst = Math.max(worst, j.worst);
    const inv = await checkSeats(owner, org, event, tt, labels);
    const held = inv.counts.held;
    const p = [...j.problems, ...inv.problems];
    if (ok > 1) p.unshift(`${ok} of the overlapping pair orders got 201`);
    if (held !== ok * 2) p.push(`${held} seats held for ${ok} successful 2-seat orders (half-held?)`);
    if (p.length) repro.push(...p, `event ${event.id}: three buyers order ${JSON.stringify(PAIRS)} at once: ${JSON.stringify(tally(res))}`);
  }
  return { ok: repro.length === 0, numbers, repro, note: `worst response ${worst} ms` };
});
