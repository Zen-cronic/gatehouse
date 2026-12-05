// L-P4: lowering max_redemptions by PATCH while orders with the code arrive,
// then cancelling pending orders while other users order with the same code.
// Phase 1: code max 30; 20 users order at once while the owner PATCHes
//   max_redemptions to 12, 8, 5, 3 one after another (random 0-40 ms gaps).
// Phase 2: half of the phase-1 orders are cancelled while 10 other users order.
// The rest are paid at once so the 3 s hold cannot change the count under us.
// Pass: every PATCH answers 200 or 409 max_redemptions_below_used; every order
// answers 201 or 409 promo_code_exhausted; every cancel 200; a PATCH that
// answered 200 shows max_redemptions >= redemptions in its own body; at the end
// redemptions equals the live (paid or pending) orders and is not above the
// stored max_redemptions.
//   BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/promo-p4-lower-max.mjs
import { pay, registerUsers, requireRoutes, runRounds, setupEvent, show, sleep, tally, together } from '../lib.mjs';
import { cancelOrder, createPromo, is409, patchPromo, promoOrder, readOrder, readPromo } from './promo-lib.mjs';

const ID = 'L-P4';
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/promo-codes`]]);

const [owner] = await registerUsers(1);
const first = await registerUsers(20, 16);
const second = await registerUsers(10, 10);

await runRounds(ID, async () => {
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 500, price_cents: 4000 }]);
  const promo = await createPromo(owner.token, org.id, event.id, { max_redemptions: 30 });
  const items = [{ ticket_type_id: tt.id, quantity: 1 }];
  const path = `/api/orgs/${org.id}/events/${event.id}/promo-codes/${promo.id}`;

  // Phase 1
  const patches = [];
  const patcher = (async () => {
    for (const m of [12, 8, 5, 3]) {
      await sleep(Math.floor(Math.random() * 40));
      const r = await patchPromo(owner.token, org.id, event.id, promo.id, { max_redemptions: m });
      patches.push({ m, r });
    }
  })();
  const [res] = await Promise.all([together(first.map((b) => () => promoOrder(b.token, event.id, items, promo.code))), patcher]);
  const mid = await readPromo(owner.token, org.id, event.id, promo.id);
  const created = res.map((r, i) => ({ r, i })).filter((x) => x.r.status === 201);

  // Phase 2: cancel half of the created orders while 10 others order; pay the rest.
  const toCancel = created.filter((_, k) => k % 2 === 0);
  const toPay = created.filter((_, k) => k % 2 === 1);
  const [cancels, res2, pays1] = await Promise.all([
    together(toCancel.map((x) => () => cancelOrder(first[x.i].token, x.r.body.order.id))),
    together(second.map((b) => () => promoOrder(b.token, event.id, items, promo.code))),
    together(toPay.map((x) => () => pay(first[x.i].token, x.r.body.order.id))),
  ]);
  const created2 = res2.map((r, i) => ({ r, i })).filter((x) => x.r.status === 201);
  const pays2 = await together(created2.map((x) => () => pay(second[x.i].token, x.r.body.order.id)));
  const end = await readPromo(owner.token, org.id, event.id, promo.id);
  const allIds = [...created.map((x) => x.r.body.order.id), ...created2.map((x) => x.r.body.order.id)];
  const orders = await Promise.all(allIds.map((id) => readOrder(owner.token, id)));
  const now = Date.now();
  const live = orders.filter((o) => o.status === 'paid' || (o.status === 'pending' && Date.parse(o.expires_at) > now)).length;

  const patchTally = tally(patches.map((p) => p.r));
  for (const { m, r } of patches) {
    if (!(r.status === 200 || is409(r, 'max_redemptions_below_used'))) repro.push(`PATCH ${path} {"max_redemptions":${m}}: ${show(r)}`);
    if (r.status === 200 && r.body?.promo_code && r.body.promo_code.redemptions > r.body.promo_code.max_redemptions) repro.push(`PATCH {"max_redemptions":${m}} answered 200 with redemptions ${r.body.promo_code.redemptions} > max ${r.body.promo_code.max_redemptions}`);
  }
  for (const [label, rs] of [['phase 1', res], ['phase 2', res2]]) {
    const odd = rs.filter((r) => !(r.status === 201 || is409(r, 'promo_code_exhausted')));
    if (odd.length) repro.push(`${label} orders: ${JSON.stringify(tally(rs))}; e.g. ${show(odd[0])}`);
  }
  if (cancels.some((c) => c.status !== 200)) repro.push(`cancels: ${JSON.stringify(tally(cancels))}`);
  if (mid?.redemptions !== created.length) repro.push(`after phase 1 redemptions reads ${mid?.redemptions}, phase-1 orders created ${created.length} (stored max ${mid?.max_redemptions})`);
  if (created.length > mid?.max_redemptions) repro.push(`phase 1 created ${created.length} orders but stored max is ${mid?.max_redemptions}; patches ${JSON.stringify(patches.map((p) => [p.m, p.r.status]))}`);
  if (end?.redemptions !== live) repro.push(`end: redemptions reads ${end?.redemptions}, live orders ${live} (statuses ${JSON.stringify(orders.reduce((a, o) => ({ ...a, [o.status || 'unreadable']: (a[o.status || 'unreadable'] || 0) + 1 }), {}))})`);
  if (end?.redemptions > end?.max_redemptions) repro.push(`end: redemptions ${end?.redemptions} above max ${end?.max_redemptions}`);
  return {
    ok: !repro.length,
    numbers: {
      phase1: tally(res), patches: Object.fromEntries(patches.map((p) => [p.m, p.r.status === 200 ? 200 : `${p.r.status} ${p.r.body?.error?.code}`])),
      max_after_patches: mid?.max_redemptions, cancels: cancels.length, phase2: tally(res2), pays: tally([...pays1, ...pays2]), end_redemptions: end?.redemptions, live,
    },
    repro,
  };
});
