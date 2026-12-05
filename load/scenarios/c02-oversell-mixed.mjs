// C2: oversell with mixed lines. Two ticket types (10 each, max_per_order 3),
// 40 buyers at once with quantities 1 to 3, the two types named in opposite
// orders, some lines split, some over max_per_order.
// Pass: held plus sold never exceeds quantity for either type (by the API's
// own `remaining` and by the 201 orders' quantities); no 5xx.
import { order, registerUsers, remaining, requireRoutes, runRounds, setupEvent, tally, together } from '../lib.mjs';

const ID = 'C2';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`]]);

const [owner] = await registerUsers(1);
const buyers = await registerUsers(40, 16);
const r3 = () => 1 + Math.floor(Math.random() * 3);

await runRounds(ID, async () => {
  const { event, ticketTypes: [a, b] } = await setupEvent(owner, [
    { name: 'Floor', quantity: 10, max_per_order: 3, price_cents: 4000 },
    { name: 'Balcony', quantity: 10, max_per_order: 3, price_cents: 2500 },
  ]);
  const bodies = buyers.map((_, i) => {
    const qa = r3();
    const qb = r3();
    let items = [{ ticket_type_id: a.id, quantity: qa }, { ticket_type_id: b.id, quantity: qb }];
    if (i % 2) items.reverse();
    if (i % 7 === 0) items = [{ ticket_type_id: a.id, quantity: 2 }, { ticket_type_id: b.id, quantity: 1 }, { ticket_type_id: a.id, quantity: 1 }];
    if (i % 11 === 0) items = [{ ticket_type_id: b.id, quantity: 2 }, { ticket_type_id: b.id, quantity: 2 }];
    return items;
  });
  const res = await together(buyers.map((u, i) => () => order(u.token, event.id, bodies[i])));
  const taken = { [a.id]: 0, [b.id]: 0 };
  res.forEach((r, i) => {
    if (r.status === 201) for (const it of bodies[i]) taken[it.ticket_type_id] += it.quantity;
  });
  const leftA = await remaining(event.id, a.id);
  const leftB = await remaining(event.id, b.id);
  const fivexx = res.filter((r) => r.status >= 500 || r.status === 0).length;
  const repro = [];
  if (taken[a.id] > 10 || taken[b.id] > 10) repro.push(`201 orders took Floor ${taken[a.id]}, Balcony ${taken[b.id]} of 10 each`);
  if (leftA !== 10 - taken[a.id] || leftB !== 10 - taken[b.id]) repro.push(`remaining Floor ${leftA} (expected ${10 - taken[a.id]}), Balcony ${leftB} (expected ${10 - taken[b.id]})`);
  if (fivexx) repro.push(`${fivexx} responses were 5xx or no response`);
  if (repro.length) repro.push(`40 buyers at once, bodies like ${JSON.stringify(bodies.slice(0, 3))}; responses ${JSON.stringify(tally(res))}`);
  return { ok: !repro.length, numbers: { responses: tally(res), floor_taken: taken[a.id], balcony_taken: taken[b.id] }, repro };
});
