// L-P1: 30 different users order with one code (max_redemptions 5) at once.
// Pass: exactly 5 orders are created, 25 get 409 promo_code_exhausted,
// redemptions reads 5 (right after the burst, and after the 5 are paid so the
// 3 s hold cannot release them), each created order reads back, no 5xx, no timeout.
//   BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/promo-p1-exhaust.mjs
import { pay, registerUsers, requireRoutes, runRounds, setupEvent, show, tally, together } from '../lib.mjs';
import { createPromo, is409, promoOrder, readOrder, readPromo } from './promo-lib.mjs';

const ID = 'L-P1';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/promo-codes`]]);

const [owner] = await registerUsers(1);
const buyers = await registerUsers(30, 16);

await runRounds(ID, async () => {
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 100, price_cents: 3000, max_per_order: 10 }]);
  const promo = await createPromo(owner.token, org.id, event.id, { max_redemptions: 5 });
  const items = [{ ticket_type_id: tt.id, quantity: 1 }];
  const res = await together(buyers.map((b) => () => promoOrder(b.token, event.id, items, promo.code.toLowerCase())));
  const createdIdx = res.map((r, i) => (r.status === 201 ? i : -1)).filter((i) => i >= 0);
  const exhausted = res.filter((r) => is409(r, 'promo_code_exhausted')).length;
  const right = await readPromo(owner.token, org.id, event.id, promo.id);
  // Pay the created orders so the redemption is kept past the 3 s hold.
  const pays = await together(createdIdx.map((i) => () => pay(buyers[i].token, res[i].body.order.id)));
  const after = await readPromo(owner.token, org.id, event.id, promo.id);
  const orders = await Promise.all(createdIdx.map((i) => readOrder(owner.token, res[i].body.order.id)));
  const liveOrders = orders.filter((o) => o.status === 'paid' || o.status === 'pending').length;
  const bad = res.filter((r) => r.status === 0 || r.status >= 500);
  if (createdIdx.length !== 5 || exhausted !== 25) repro.push(`30 users POST /api/events/${event.id}/orders {"items":[1 unit],"promo_code":"${promo.code.toLowerCase()}"} at once, max_redemptions 5: ${JSON.stringify(tally(res))}`);
  if (bad.length) repro.push(`5xx/timeouts: ${show(bad[0])}`);
  if (right?.redemptions !== createdIdx.length) repro.push(`redemptions right after the burst reads ${right?.redemptions}, created orders ${createdIdx.length}`);
  if (right?.redemptions > 5 || after?.redemptions > 5) repro.push(`redemptions above max: ${right?.redemptions} / ${after?.redemptions}`);
  const paid = pays.filter((p) => p.status === 200).length;
  // Every created order must really be paid: a failed payment would leave a pending order that only looks live.
  if (paid !== createdIdx.length) repro.push(`${paid} of ${createdIdx.length} payments answered 200: ${JSON.stringify(tally(pays))}`);
  if (orders.some((o) => o.status !== 'paid')) repro.push(`created orders read back as ${JSON.stringify(orders.map((o) => o.status))}, expected all paid`);
  if (after?.redemptions !== liveOrders) repro.push(`after paying (${paid}/${pays.length} pays 200, ${JSON.stringify(tally(pays))}) redemptions reads ${after?.redemptions}, live (paid or pending) orders ${liveOrders}`);
  return { ok: !repro.length, numbers: { created: createdIdx.length, exhausted_409: exhausted, responses: tally(res), redemptions_after_burst: right?.redemptions, redemptions_after_pay: after?.redemptions, pays_200: paid }, repro };
});
