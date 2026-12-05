// L-P2: one user sends 10 orders with the same code at once.
// A: 10 different Idempotency-Keys. Pass: 1 created, 9 get 409
//    promo_code_already_used, redemptions reads 1, the user has 1 order for the event.
// B: one shared Idempotency-Key. Pass: all 10 answer 201 with the same body,
//    one order exists, redemptions reads 1.
// The code has no maximum, so promo_code_exhausted cannot apply.
//   BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/promo-p2-same-user.mjs
import { randomUUID } from 'node:crypto';
import { listAll, pay, registerUsers, requireRoutes, runRounds, setupEvent, show, tally, together } from '../lib.mjs';
import { createPromo, is409, promoOrder, readPromo } from './promo-lib.mjs';

const ID = 'L-P2';
const ZERO = '00000000-0000-4000-8000-000000000000';
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/promo-codes`]]);

const [owner, buyer] = await registerUsers(2);

await runRounds(ID, async () => {
  const repro = [];
  const numbers = {};
  for (const variant of ['A', 'B']) {
    const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 100, price_cents: 2000 }]);
    const promo = await createPromo(owner.token, org.id, event.id, { discount_type: 'amount', discount_value: 500 });
    const items = [{ ticket_type_id: tt.id, quantity: 2 }];
    const shared = randomUUID();
    const res = await together(Array.from({ length: 10 }, () => () => promoOrder(buyer.token, event.id, items, promo.code, variant === 'A' ? randomUUID() : shared)));
    const created = res.filter((r) => r.status === 201);
    const right = await readPromo(owner.token, org.id, event.id, promo.id);
    const ids = [...new Set(created.map((r) => r.body?.order?.id))];
    const p = ids.length ? await pay(buyer.token, ids[0]) : null;
    const mine = (await listAll(buyer.token, '/api/me/orders')).filter((o) => o.event_id === event.id);
    const after = await readPromo(owner.token, org.id, event.id, promo.id);
    numbers[variant] = { ...tally(res), redemptions: right?.redemptions, orders: mine.length };
    const tag = `variant ${variant}: 10 x POST /api/events/${event.id}/orders {"items":[2 units],"promo_code":"${promo.code}"} by one user at once, ${variant === 'A' ? '10 different keys' : 'one shared key'}`;
    if (variant === 'A') {
      const used = res.filter((r) => is409(r, 'promo_code_already_used')).length;
      if (created.length !== 1 || used !== 9) repro.push(`${tag}: ${JSON.stringify(tally(res))}`);
    } else {
      const bodies = new Set(created.map((r) => canon(r.body)));
      if (created.length !== 10) repro.push(`${tag}: ${JSON.stringify(tally(res))}`);
      if (bodies.size > 1) repro.push(`${tag}: ${bodies.size} different 201 bodies`);
    }
    const odd = res.find((r) => r.status === 0 || r.status >= 500);
    if (odd) repro.push(`${tag}: ${show(odd)}`);
    if (ids.length !== 1 || mine.length !== 1) repro.push(`${tag}: ${ids.length} distinct order ids in 201s, GET /api/me/orders lists ${mine.length} for the event`);
    if (right?.redemptions !== 1) repro.push(`${tag}: redemptions right after reads ${right?.redemptions}, expected 1`);
    if (p?.status === 200 && after?.redemptions !== 1) repro.push(`${tag}: redemptions after paying the order reads ${after?.redemptions}, expected 1`);
  }
  return { ok: !repro.length, numbers, repro };
});
