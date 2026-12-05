// C1: oversell. 10 tickets; 15, then 50, then 200 buyers order 1 each at once.
// Pass: exactly 10 get 201, the rest 409 sold_out, no 5xx, `remaining` is 0.
import { ROUNDS, code, order, registerUsers, remaining, requireRoutes, runRounds, setupEvent, show, tally, together } from '../lib.mjs';

const ID = 'C1';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`]]);

const [owner] = await registerUsers(1);
const buyers = await registerUsers(200, 16);

await runRounds(ID, async () => {
  const numbers = { orders_201: 0, sold_out_409: 0, other: 0 };
  const repro = [];
  for (const crowd of [15, 50, 200]) {
    const { event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 10, price_cents: 3000 }]);
    const items = [{ ticket_type_id: tt.id, quantity: 1 }];
    const res = await together(buyers.slice(0, crowd).map((b) => () => order(b.token, event.id, items)));
    const ok = res.filter((r) => r.status === 201).length;
    const soldOut = res.filter((r) => r.status === 409 && code(r) === 'sold_out').length;
    const left = await remaining(event.id, tt.id);
    numbers.orders_201 += ok;
    numbers.sold_out_409 += soldOut;
    numbers.other += crowd - ok - soldOut;
    if (ok !== 10 || soldOut !== crowd - 10 || left !== 0) {
      repro.push(`ticket type quantity 10, ${crowd} buyers each POST /api/events/${event.id}/orders ${JSON.stringify({ items })} at once`);
      repro.push(`responses: ${JSON.stringify(tally(res))}; remaining afterwards: ${JSON.stringify(left)}`);
      const odd = res.find((r) => r.status !== 201 && !(r.status === 409 && code(r) === 'sold_out'));
      if (odd) repro.push(`example: ${show(odd)}`);
    }
  }
  return { ok: repro.length === 0, numbers, repro };
});
