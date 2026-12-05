// C10: expiry. 50 holds lapse together while 60 buyers order at that moment.
// Pass: stock comes back exactly once per hold (no more than 50 new orders
// succeed; after every hold lapses `remaining` is back to 50); a lapsed order
// cannot be paid (409 invalid_order_state).
// Needs the stack started with ORDER_HOLD_SECONDS between 1 and 5.
import { code, holdSeconds, order, pay, registerUsers, remaining, requireRoutes, runRounds, setupEvent, show, sleep, tally, together } from '../lib.mjs';

const ID = 'C10';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['POST', `/api/orders/${ZERO}/pay`]]);

const [owner] = await registerUsers(1);
const first = await registerUsers(50, 16);
const second = await registerUsers(60, 16);

await runRounds(ID, async () => {
  const repro = [];
  const { event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 50, price_cents: 1900 }]);
  const items = [{ ticket_type_id: tt.id, quantity: 1 }];
  const holds = await together(first.map((b) => () => order(b.token, event.id, items)));
  if (holds.some((r) => r.status !== 201)) return { ok: false, repro: [`first 50 holds: ${JSON.stringify(tally(holds))}`] };
  const hold = holdSeconds(holds[0].body.order);
  if (hold === null || hold > 5) return { skip: `the stack hold is ${hold} s; start it with ORDER_HOLD_SECONDS=3` };
  const latest = Math.max(...holds.map((r) => Date.parse(r.body.order.expires_at)));
  await sleep(Math.max(0, latest - Date.now() + 50));
  const burst = await together(second.map((b) => () => order(b.token, event.id, items)));
  const got = burst.filter((r) => r.status === 201).length;
  if (got > 50) repro.push(`${got} of 60 buyers got a unit right after 50 holds lapsed (stock 50): ${JSON.stringify(tally(burst))}`);
  if (burst.some((r) => r.status >= 500 || (r.status === 409 && code(r) !== 'sold_out'))) repro.push(`burst responses: ${JSON.stringify(tally(burst))}`);
  const lapsed = holds[0];
  const p = await pay(first[0].token, lapsed.body.order.id);
  if (!(p.status === 409 && code(p) === 'invalid_order_state')) repro.push(`pay of a lapsed order: ${show(p, { card_number: '4242...' })}`);
  const now = await remaining(event.id, tt.id);
  if (now !== 50 - got) repro.push(`remaining right after the burst is ${now}, expected ${50 - got}`);
  await sleep(hold * 1000 + 2500);
  const end = await remaining(event.id, tt.id);
  if (end !== 50) repro.push(`remaining after every hold lapsed is ${end}, expected 50`);
  return { ok: !repro.length, numbers: { burst_201: got, burst: tally(burst) }, repro };
});
