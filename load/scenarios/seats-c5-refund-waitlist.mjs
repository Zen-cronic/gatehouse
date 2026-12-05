// Seats C5: a refund frees a seat while people wait and walk-ins try for it.
// A sold-out 6-seat type, 4 users on its waitlist. The owner refunds the
// ticket for seat A3 while 15 walk-ins order A3 (three tries each, spread over
// about half a second). Pass: the seat goes to the first person in line as a
// pending order for A3, never to a walk-in, never to two people; the second
// in line is now first; every answer is normal and under 2 s.
import { api, listAll, pay, refund, registerUsers, runRounds, sleep, tally, together } from '../lib.mjs';
import { checkSeats, checkAnswers, seatOrder, setupSeated } from '../seats-lib.mjs';

const ID = 'SEATS-C5';
const [owner, seller] = await registerUsers(2);
const waiters = await registerUsers(4, 4);
const walkins = await registerUsers(15, 8);
let worst = 0;

await runRounds(ID, async () => {
  const labels = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'];
  const { org, event, tt } = await setupSeated(owner, labels);
  const o = await seatOrder(seller.token, event.id, tt.id, labels);
  if (o.status !== 201) throw new Error(`setup order failed ${o.status} ${o.text}`);
  const paid = await pay(seller.token, o.body.order.id);
  if (paid.status !== 200) throw new Error(`setup pay failed ${paid.status} ${paid.text}`);
  const ticket = paid.body.tickets.find((t) => t.seat === 'A3');
  const wl = `/api/events/${event.id}/ticket-types/${tt.id}/waitlist`;
  for (const w of waiters) {
    const j = await api('POST', wl, { token: w.token });
    if (j.status !== 201) throw new Error(`waitlist join failed ${j.status} ${j.text}`);
  }
  const walk = [];
  const [ref] = await together([
    async () => { await sleep(150); return refund(owner.token, org.id, o.body.order.id, [ticket.id]); },
    ...walkins.map((w) => async () => {
      for (let k = 0; k < 3; k++) { walk.push(await seatOrder(w.token, event.id, tt.id, [k % 2 ? 'a3' : 'A3'])); await sleep(Math.random() * 200); }
    }),
  ]);
  const repro = [];
  const jr = checkAnswers([ref], ['201'], 'refund');
  const jw = checkAnswers(walk, ['409 seat_unavailable'], 'walk-in order');
  worst = Math.max(worst, jr.worst, jw.worst);
  repro.push(...jr.problems, ...jw.problems);
  // Who holds A3 now?
  const firstOrders = await listAll(waiters[0].token, '/api/me/orders');
  const promoted = firstOrders.filter((x) => x.event_id === event.id && x.status === 'pending');
  if (promoted.length !== 1) repro.push(`first in line has ${promoted.length} pending orders for the event (expected 1)`);
  else {
    const seats = promoted[0].items.flatMap((it) => it.seats || []);
    if (seats.length !== 1 || seats[0].toUpperCase() !== 'A3') repro.push(`first in line's pending order holds ${JSON.stringify(seats)}, expected ["A3"]`);
  }
  for (const w of waiters.slice(1)) {
    const mine = await listAll(w.token, '/api/me/orders');
    if (mine.some((x) => x.event_id === event.id)) repro.push(`waiter ${w.user.id} (not first) got an order`);
  }
  const pos = await Promise.all(waiters.map((w) => api('GET', `${wl}/me`, { token: w.token })));
  const positions = pos.map((p) => (p.status === 200 ? p.body.position : p.status));
  if (JSON.stringify(positions) !== JSON.stringify([404, 1, 2, 3])) repro.push(`waitlist positions afterwards ${JSON.stringify(positions)}, expected [404,1,2,3]`);
  const inv = await checkSeats(owner, org, event, tt, labels);
  repro.push(...inv.problems);
  if (inv.counts.held !== 1 || inv.counts.sold !== 5) repro.push(`map counts ${JSON.stringify(inv.counts)}, expected 1 held and 5 sold`);
  if (repro.length) repro.push(`event ${event.id}, type ${tt.id}: owner POST /api/orgs/${org.id}/orders/${o.body.order.id}/refunds {"ticket_ids":["${ticket.id}"]} while 15 walk-ins order ["A3"]; walk-ins ${JSON.stringify(tally(walk))}, refund ${ref.status}`);
  return { ok: repro.length === 0, numbers: { walkins: tally(walk), refund: tally([ref]) }, repro, note: `worst response ${worst} ms` };
});
