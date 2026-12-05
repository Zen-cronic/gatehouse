// C4: the same idempotency key. 20 identical order requests at once.
// Pass: one order; every response is 201 with the same body.
import { randomUUID } from 'node:crypto';
import { api, listAll, order, registerUsers, remaining, requireRoutes, runRounds, setupEvent, tally, together } from '../lib.mjs';

const ID = 'C4';
// Bodies are compared as data (keys sorted): a replay served from stored JSON
// may list keys in another order, which no JSON client can tell apart.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/events/${ZERO}/orders`], ['GET', '/api/me/orders']]);

const [owner] = await registerUsers(1);

await runRounds(ID, async () => {
  const [buyer] = await registerUsers(1);
  const { event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 100, price_cents: 2000 }]);
  const key = randomUUID();
  const items = [{ ticket_type_id: tt.id, quantity: 3 }];
  const res = await together(Array.from({ length: 20 }, () => () => order(buyer.token, event.id, items, key)));
  const created = res.filter((r) => r.status === 201);
  const bodies = new Set(created.map((r) => canon(r.body)));
  const rawBodies = new Set(created.map((r) => r.text)).size;
  const mine = (await listAll(buyer.token, '/api/me/orders')).filter((o) => o.event_id === event.id);
  const left = await remaining(event.id, tt.id);
  const repro = [];
  if (created.length !== 20) repro.push(`20 x POST /api/events/${event.id}/orders ${JSON.stringify({ items })} with one Idempotency-Key at once: ${JSON.stringify(tally(res))}`);
  if (bodies.size > 1) repro.push(`${bodies.size} different 201 bodies, e.g. ${[...bodies].slice(0, 2).join(' | ').slice(0, 600)}`);
  if (mine.length !== 1) repro.push(`GET /api/me/orders lists ${mine.length} orders for the event`);
  if (left !== 97) repro.push(`remaining is ${left}, expected 97`);
  return { ok: !repro.length, numbers: { responses: tally(res), orders: mine.length, rounds_with_key_order_differences: rawBodies > 1 ? 1 : 0 }, repro };
});
