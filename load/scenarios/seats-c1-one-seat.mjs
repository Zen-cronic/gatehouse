// Seats C1: 20 buyers ask for the same single seat at the same moment.
// Pass: exactly one 201, nineteen 409 seat_unavailable, no 5xx, none over 2 s,
// and the seat map, orders and `remaining` agree afterwards.
import { registerUsers, runRounds, tally, together } from '../lib.mjs';
import { checkSeats, checkAnswers, seatLabels, seatOrder, setupSeated } from '../seats-lib.mjs';

const ID = 'SEATS-C1';
const [owner] = await registerUsers(1);
const buyers = await registerUsers(20, 10);
let worst = 0;

await runRounds(ID, async () => {
  const labels = seatLabels(10);
  const { org, event, tt } = await setupSeated(owner, labels);
  const target = labels[4];
  const res = await together(buyers.map((b, i) => () => seatOrder(b.token, event.id, tt.id, [i % 2 ? target.toLowerCase() : target])));
  const ok = res.filter((r) => r.status === 201).length;
  const j = checkAnswers(res, ['201', '409 seat_unavailable'], 'order');
  worst = Math.max(worst, j.worst);
  const inv = await checkSeats(owner, org, event, tt, labels);
  const repro = [...j.problems, ...inv.problems];
  if (ok !== 1) repro.unshift(`${ok} orders got 201 for seat ${target} (expected 1): ${JSON.stringify(tally(res))}`);
  if (repro.length) repro.push(`event ${event.id}, type ${tt.id}: 20 buyers POST /api/events/${event.id}/orders {"items":[{"ticket_type_id":"${tt.id}","seats":["${target}"]}]} at once`);
  return { ok: repro.length === 0, numbers: { created: ok, responses: tally(res), worst_ms: j.worst }, repro, note: `worst response ${worst} ms` };
});
