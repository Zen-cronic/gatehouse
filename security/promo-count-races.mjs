// S-P6: the redemption count never goes negative and never drifts from the
// orders that hold the code (pending, or ever paid). Needs ORDER_HOLD_SECONDS
// small (3 on the stack under test). SPEC.md Addendum B section 1, "Using a code".
//   node security/promo-count-races.mjs
import { randomUUID } from 'node:crypto';
import {
  api, section, check, summary, pricedEvent, mustPromo, order, pay, cancelOrder, getOrder, refund, readPromo,
  registerUser, together, sleep, brief,
} from './promo-lib.mjs';

section('S-P6 redemption count races');
const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 5000, max_per_order: 10 }] });
const tt = w.types[0];
const tok = w.owner.token;
const items = [{ ticket_type_id: tt.id, quantity: 2 }];
const HOLDING = new Set(['pending', 'paid', 'partially_refunded', 'refunded']);
const buyers = [];
async function moreBuyers(n) {
  while (buyers.length < n) buyers.push(...(await together(Math.min(10, n - buyers.length), () => registerUser())));
  return buyers;
}
// Expected count: orders with this code that are pending or were ever paid.
async function expected(orderIds) {
  let n = 0;
  for (const id of orderIds) {
    const r = await getOrder(tok, id);
    if (HOLDING.has(r.body?.order?.status)) n += 1;
  }
  return n;
}
async function settle(label, promo, orderIds) {
  const got = (await readPromo(tok, w, promo.id)).redemptions;
  const want = await expected(orderIds);
  check(`${label}: redemptions ${got} == holding orders ${want}, and >= 0`, got === want && got >= 0);
  return got;
}
await moreBuyers(30);

// a) the same order cancelled 25 times at once
{
  const p = await mustPromo(tok, w);
  const o = (await order(buyers[0].token, w.event.id, items, { promo: p.code })).body.order;
  const res = await together(25, () => cancelOrder(buyers[0].token, o.id));
  const ok = res.filter((r) => r.status === 200).length;
  check('a) 25 concurrent cancels: exactly one 200, rest 409 invalid_order_state', ok === 1 && res.every((r) => r.status === 200 || r.body?.error?.code === 'invalid_order_state'), `200s ${ok}`);
  await settle('a) after concurrent cancels', p, [o.id]);
}

// b) 12 orders left to expire, each cancelled 3 times right at expires_at,
//    while the promo list is read in parallel
{
  const p = await mustPromo(tok, w);
  const os = (await Promise.all(buyers.slice(0, 12).map((b) => order(b.token, w.event.id, items, { promo: p.code })))).map((r) => r.body.order);
  check('b) 12 orders with the code created', os.every(Boolean));
  check('b) redemptions 12 while pending', (await readPromo(tok, w, p.id)).redemptions === 12);
  const at = Math.max(...os.map((o) => Date.parse(o.expires_at)));
  await sleep(Math.max(0, at - Date.now() - 30));
  const seen = [];
  await Promise.all([
    ...os.flatMap((o, i) => [0, 1, 2].map(() => cancelOrder(buyers[i].token, o.id))),
    ...Array.from({ length: 10 }, async () => { seen.push((await readPromo(tok, w, p.id)).redemptions); }),
  ]);
  await sleep(1500);
  for (let i = 0; i < 5; i++) seen.push((await readPromo(tok, w, p.id)).redemptions);
  check('b) count never read below 0 during expiry + cancel', seen.every((x) => x >= 0), `min ${Math.min(...seen)}`);
  await settle('b) after expiry + cancel at the same moment', p, os.map((o) => o.id));
  const statuses = await Promise.all(os.map((o) => getOrder(tok, o.id).then((r) => r.body.order.status)));
  check('b) every order ended cancelled or expired', statuses.every((s) => s === 'cancelled' || s === 'expired'), statuses.join(','));
  const again = await order(buyers[0].token, w.event.id, items, { promo: p.code });
  check('b) released: the same user can use the code again', again.status === 201, brief(again));
  await cancelOrder(buyers[0].token, again.body?.order?.id);
}

// c) the same idempotency key 25 times at once
{
  const p = await mustPromo(tok, w);
  const key = `promo-race-${randomUUID()}`;
  const res = await together(25, () => order(buyers[1].token, w.event.id, items, { promo: p.code, key }));
  const ids = new Set(res.filter((r) => r.status === 201).map((r) => r.body.order.id));
  check('c) 25 replays of one key: one order', ids.size === 1, `distinct orders ${ids.size}; statuses ${[...new Set(res.map((r) => r.status))]}`);
  await settle('c) after 25 replays', p, [...ids]);
  const r2 = await order(buyers[1].token, w.event.id, items, { promo: p.code, key });
  check('c) later replay returns 201 and counts nothing', r2.status === 201 && (await readPromo(tok, w, p.id)).redemptions === 1);
  const r3 = await order(buyers[1].token, w.event.id, items, { key });
  check('c) same key without the code is 409 idempotency_conflict', r3.body?.error?.code === 'idempotency_conflict', brief(r3));
  await cancelOrder(buyers[1].token, [...ids][0]);
  const r4 = await together(10, () => order(buyers[1].token, w.event.id, items, { promo: p.code, key }));
  check('c) replays after cancel return the cancelled order, count stays 0', r4.every((r) => r.status === 201) && (await readPromo(tok, w, p.id)).redemptions === 0);
}

// d) pay and cancel the same order at once (20 orders, 20 buyers)
let paidIds = [];
let pd;
await moreBuyers(30);
{
  pd = await mustPromo(tok, w);
  const os = (await Promise.all(buyers.slice(0, 20).map((b) => order(b.token, w.event.id, items, { promo: pd.code })))).map((r) => r.body.order);
  await Promise.all(os.map((o, i) => Promise.all([pay(buyers[i].token, o.id), cancelOrder(buyers[i].token, o.id), pay(buyers[i].token, o.id), cancelOrder(buyers[i].token, o.id)])));
  const st = await Promise.all(os.map((o) => getOrder(tok, o.id).then((r) => r.body)));
  check('d) every order ended paid xor cancelled', st.every((b) => b.order.status === 'paid' || b.order.status === 'cancelled'));
  check('d) paid orders have tickets, cancelled have none valid', st.every((b) => (b.order.status === 'paid') === (b.tickets?.some((t) => t.status === 'valid') ?? false)));
  paidIds = st.filter((b) => b.order.status === 'paid').map((b) => b.order.id);
  console.log(`  d) paid ${paidIds.length}, cancelled ${20 - paidIds.length}`);
  await settle('d) after pay vs cancel', pd, os.map((o) => o.id));
}

// e) refunds never release a redemption (own set of paid orders, buyers 20..25)
{
  const pe = await mustPromo(tok, w);
  const paid = [];
  for (const b of buyers.slice(20, 26)) {
    const o = (await order(b.token, w.event.id, items, { promo: pe.code })).body.order;
    const r = await pay(b.token, o.id);
    if (r.status === 200) paid.push({ b, o: r.body.order, tickets: r.body.tickets });
  }
  check('e) 6 paid orders with the code', paid.length === 6, `paid ${paid.length}`);
  const before = (await readPromo(tok, w, pe.id)).redemptions;
  // Refund all at once: one partial, the rest whole, plus a second refund of the same tickets.
  const res = await Promise.all(paid.flatMap(({ o, tickets }, i) => {
    const ids = i === 0 ? [tickets[0].id] : tickets.map((t) => t.id);
    return [refund(tok, w.org.id, o.id, ids), refund(tok, w.org.id, o.id, ids)];
  }));
  const ok = res.filter((r) => r.status === 201).length;
  check('e) 12 concurrent refunds (6 duplicated): exactly 6 succeed', ok === 6, `201s ${ok}`);
  const after = (await readPromo(tok, w, pe.id)).redemptions;
  check(`e) redemptions unchanged by refunds (${before} -> ${after}) and equal to holding orders`, after === before && after === (await expected(paid.map((x) => x.o.id))));
  const reuse = await order(paid[1].b.token, w.event.id, items, { promo: pe.code });
  check('e) buyer of a refunded order cannot reuse the code (409 promo_code_already_used)', reuse.body?.error?.code === 'promo_code_already_used', brief(reuse));
  const reuse0 = await order(paid[0].b.token, w.event.id, items, { promo: pe.code });
  check('e) buyer of a partially refunded order cannot reuse the code', reuse0.body?.error?.code === 'promo_code_already_used', brief(reuse0));
  const cancelPaid = await cancelOrder(paid[1].b.token, paid[1].o.id);
  check('e) cancel of a refunded order is 409, count unchanged', cancelPaid.status === 409 && (await readPromo(tok, w, pe.id)).redemptions === before);
}

// f) max_redemptions and one-per-user under a burst
{
  const p = await mustPromo(tok, w, { max_redemptions: 3 });
  const res = await Promise.all(buyers.slice(0, 25).map((b) => order(b.token, w.event.id, items, { promo: p.code })));
  const ok = res.filter((r) => r.status === 201);
  check('f) 25 buyers at once on max_redemptions 3: exactly 3 orders', ok.length === 3, `201s ${ok.length}`);
  check('f) the rest are 409 promo_code_exhausted', res.filter((r) => r.status !== 201).every((r) => r.body?.error?.code === 'promo_code_exhausted'));
  await settle('f) after burst', p, ok.map((r) => r.body.order.id));
  const q = await mustPromo(tok, w);
  const same = await together(15, () => order(buyers[29].token, w.event.id, items, { promo: q.code }));
  const sOk = same.filter((r) => r.status === 201);
  check('f) one user, 15 keys at once: exactly one order', sOk.length === 1, `201s ${sOk.length}`);
  check('f) the rest are 409 promo_code_already_used', same.filter((r) => r.status !== 201).every((r) => r.body?.error?.code === 'promo_code_already_used'));
  await settle('f) after one-user burst', q, sOk.map((r) => r.body.order.id));
  // Lower max below used, and cancel+reorder race against the cap.
  const low = await api('PATCH', `/api/orgs/${w.org.id}/events/${w.event.id}/promo-codes/${p.id}`, { token: tok, body: { max_redemptions: 2 } });
  check('f) lowering max_redemptions below used is 409 max_redemptions_below_used', low.body?.error?.code === 'max_redemptions_below_used', brief(low));
  const holder = ok[0].body.order;
  const holderIdx = res.indexOf(ok[0]);
  const [, ...rest] = await Promise.all([
    cancelOrder(buyers[holderIdx].token, holder.id),
    ...buyers.slice(25, 29).map((b) => order(b.token, w.event.id, items, { promo: p.code })),
  ]);
  const extra = rest.filter((r) => r.status === 201);
  check('f) one cancel frees exactly one slot under a burst (<= 1 new order)', extra.length <= 1, `new ${extra.length}`);
  const ids = [...ok.map((r) => r.body.order.id), ...extra.map((r) => r.body.order.id)];
  const final = await settle('f) after cancel vs burst', p, ids);
  check('f) never above max_redemptions 3', final <= 3);
}

// g) expired orders: wait, then many reads and cancels; count must reach 0 exactly once
{
  const p = await mustPromo(tok, w);
  const os = (await Promise.all(buyers.slice(0, 8).map((b) => order(b.token, w.event.id, items, { promo: p.code })))).map((r) => r.body.order);
  await sleep(4000);
  await Promise.all([
    ...os.map((o, i) => cancelOrder(buyers[i].token, o.id)),
    ...os.map((o, i) => pay(buyers[i].token, o.id)),
    ...Array.from({ length: 8 }, () => readPromo(tok, w, p.id)),
  ]);
  const got = (await readPromo(tok, w, p.id)).redemptions;
  check('g) after expiry, late pay + cancel + reads: count 0, not negative', got === 0, `redemptions ${got}`);
  const st = await Promise.all(os.map((o) => getOrder(tok, o.id).then((r) => r.body.order.status)));
  check('g) every order expired (late pay/cancel refused)', st.every((s) => s === 'expired'), st.join(','));
}
summary();
