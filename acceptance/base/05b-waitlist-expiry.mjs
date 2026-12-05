// Base spec: waitlist promotion on cancel, the promoted order's hold and the next in line.
// Checks positions, webhooks and free promotions.
import { req, sec, check, note, expectErr, summary, mkUser, mkOrg, mkEvent, mkTT, publish, mkOrder, pay, uniq, isZ } from './lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const a = await mkUser('Owner A');
const org = await mkOrg(a);
const users = []; for (let i = 0; i < 10; i++) users.push(await mkUser('U' + i));
const [c, d, w1, w2, w3, w4, w5, w6, w7, w8] = users;
const myOrders = async (u, evId) => (await req('GET', '/me/orders?limit=100', { token: u.token })).json.items.filter((o) => o.event_id === evId);
const poll = async (fn, ms = 1500) => { const end = Date.now() + ms; let v; do { v = await fn(); if (v) return v; await sleep(100); } while (Date.now() < end); return v; };
const refund = (orderId, ticket_ids) => req('POST', `/orgs/${org.id}/orders/${orderId}/refunds`, { token: a.token, body: { ticket_ids }, headers: { 'Idempotency-Key': uniq('rk') } });
const mk = async (ttOver = {}) => { const e = await mkEvent(a, org.id); const t = await mkTT(a, org.id, e.id, ttOver); await publish(a, org.id, e.id); return { e, t, W: `/events/${e.id}/ticket-types/${t.id}/waitlist` }; };
const remaining = async (e, t) => (await req('GET', `/events/${e.id}`)).json.ticket_types.find((z) => z.id === t.id).remaining;

// measure hold
const m = await mk();
const mo = await mkOrder(c, m.e.id, [{ ticket_type_id: m.t.id, quantity: 1 }]);
const H = (Date.parse(mo.json.order.expires_at) - Date.parse(mo.json.order.created_at)) / 1000;
console.log('HOLD SECONDS OBSERVED', H);
const short = H <= 20;

sec('Waitlist: promotion');
{
  // cancel 2-unit order with 3 waiters -> 2 promoted
  const { e, t, W } = await mk({ price_cents: 1000, quantity: 2, max_per_order: 2 });
  const hold = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
  const j = []; for (const w of [w1, w2, w3]) j.push((await req('POST', W, { token: w.token })).json?.position);
  check('3 join positions 1,2,3', j.join() === '1,2,3', j);
  const t0 = Date.now();
  const cz = await req('POST', `/orders/${hold.json.order.id}/cancel`, { token: c.token });
  check('cancel holder order 200', cz.status === 200, cz.text);
  const o1 = await poll(async () => { const o = await myOrders(w1, e.id); return o.length ? o : null; });
  const o2 = await myOrders(w2, e.id);
  note('promotion latency ms (first seen)', Date.now() - t0);
  check('first in line promoted: pending order, 1 ticket of that type', o1?.length === 1 && o1[0].status === 'pending' && o1[0].total_cents === 1000 && o1[0].items.length === 1 && o1[0].items[0].quantity === 1 && o1[0].items[0].ticket_type_id === t.id, o1);
  check('promoted order holds for ORDER_HOLD_SECONDS', o1?.[0] && isZ(o1[0].expires_at) && Math.abs(Date.parse(o1[0].expires_at) - t0 - H * 1000) < 2500, [o1?.[0]?.expires_at, new Date(t0).toISOString(), H]);
  check('each released unit promotes one person (2nd promoted)', o2.length === 1 && o2[0].status === 'pending', o2);
  expectErr('promoted user removed from waitlist', await req('GET', `${W}/me`, { token: w1.token }), 404, 'not_found');
  const p3 = await req('GET', `${W}/me`, { token: w3.token });
  check('third moved up to position 1', p3.status === 200 && p3.json.position === 1, p3.text);
  check('remaining 0 while waitlist non-empty', (await remaining(e, t)) === 0);
  expectErr('public buy still sold_out', await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 1 }]), 409, 'sold_out');
  const pw = await pay(w1, o1[0].id);
  check('promoted user pays 200, 1 ticket', pw.status === 200 && pw.json.tickets?.length === 1, pw.text.slice(0, 200));
  const cx = await req('POST', `/orders/${o2[0].id}/cancel`, { token: w2.token });
  check('promoted order cancel 200', cx.status === 200, cx.text.slice(0, 200));
  const o3 = await poll(async () => { const o = await myOrders(w3, e.id); return o.length ? o : null; });
  check('promoted order cancelled -> next in line promoted', o3?.length === 1 && o3[0].status === 'pending', o3);
  // refund releases -> nobody waiting now except none; add w4 then refund
  const j4 = await req('POST', W, { token: w4.token });
  check('w4 joins (sold out: 1 sold + 1 held)', j4.status === 201 && j4.json.position === 1, j4.text);
  const rr = await refund(o1[0].id, [pw.json.tickets[0].id]);
  check('refund 201', rr.status === 201, rr.text.slice(0, 200));
  const o4 = await poll(async () => { const o = await myOrders(w4, e.id); return o.length ? o : null; });
  check('refund release promotes next', o4?.length === 1 && o4[0].status === 'pending', o4);
  const c4 = await req('POST', `/orders/${o4[0].id}/cancel`, { token: w4.token });
  await sleep(300);
  const r = await remaining(e, t);
  check('waitlist empty: released unit back on public sale', c4.status === 200 && r >= 1, r);
  note('remaining after final release (1 if w3 hold still live, 2 if it expired)', r);
  expectErr('join when remaining>0 409 not_sold_out', await req('POST', W, { token: w4.token }), 409, 'not_sold_out');
}
{
  // 2 units released, 1 waiter -> 1 promoted, 1 public
  const { e, t, W } = await mk({ price_cents: 1000, quantity: 2, max_per_order: 2 });
  const hold = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
  await req('POST', W, { token: w5.token });
  await req('POST', `/orders/${hold.json.order.id}/cancel`, { token: c.token });
  const o = await poll(async () => { const z = await myOrders(w5, e.id); return z.length ? z : null; });
  check('2 released, 1 waiter: waiter promoted and 1 unit public', o?.length === 1 && (await remaining(e, t)) === 1, [o, await remaining(e, t)]);
}
{
  // free type promotion -> paid
  const { e, t, W } = await mk({ name: 'Free', price_cents: 0, quantity: 1 });
  const fo = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
  const fj = await req('POST', W, { token: w6.token });
  check('join sold-out free type 201', fj.status === 201 && fj.json.position === 1, fj.text);
  await refund(fo.json.order.id, [fo.json.tickets[0].id]);
  const fw = await poll(async () => { const z = await myOrders(w6, e.id); return z.length ? z : null; });
  check('free type promotion creates paid order', fw?.length === 1 && fw[0].status === 'paid' && fw[0].total_cents === 0, fw);
  if (fw?.[0]) { const fg = await req('GET', `/orders/${fw[0].id}`, { token: w6.token }); check('free promoted order has 1 valid ticket', fg.json.tickets.length === 1 && fg.json.tickets[0].status === 'valid', fg.json.tickets); }
  const L = (await req('GET', `/orgs/${org.id}/ledger?limit=100`, { token: a.token })).json;
  check('free promotion wrote no payment ledger entry', !L.items.some((x) => x.order_id === fw?.[0]?.id && x.type === 'payment'));
}

if (short) {
  sec('Expiry');
  {
    const { e, t, W } = await mk({ price_cents: 1000, quantity: 2, max_per_order: 2 });
    const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
    check('held: remaining 0', (await remaining(e, t)) === 0);
    await sleep(H * 1000 + 1500);
    check('after hold: remaining restored without anyone touching the order', (await remaining(e, t)) === 2, await remaining(e, t));
    const g = await req('GET', `/orders/${o.json.order.id}`, { token: c.token });
    check('order shows expired', g.json.order.status === 'expired', g.json.order.status);
    expectErr('pay expired 409 invalid_order_state', await pay(c, o.json.order.id), 409, 'invalid_order_state');
    expectErr('cancel expired 409 invalid_order_state', await req('POST', `/orders/${o.json.order.id}/cancel`, { token: c.token }), 409, 'invalid_order_state');
    const mo2 = (await myOrders(c, e.id));
    check('expired order listed as expired in /me/orders', mo2[0]?.status === 'expired', mo2);
    const oo = await req('GET', `/orgs/${org.id}/orders?limit=100`, { token: a.token });
    check('expired order listed as expired in org orders', oo.json.items.find((x) => x.id === o.json.order.id)?.status === 'expired');
    const L = (await req('GET', `/orgs/${org.id}/ledger?limit=100`, { token: a.token })).json;
    check('expired order has no ledger entry', !L.items.some((x) => x.order_id === o.json.order.id));
    const again = await mkOrder(d, e.id, [{ ticket_type_id: t.id, quantity: 2 }]);
    check('released inventory can be bought again', again.status === 201, again.text.slice(0, 200));
  }
  {
    // pay right after the displayed expires_at
    const outcomes = [];
    for (let i = 0; i < 4; i++) {
      await sleep(230); // vary sub-second phase
      const { e, t } = await mk({ price_cents: 1000, quantity: 1 });
      const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
      const sent = Date.now();
      const exp = Date.parse(o.json.order.expires_at);
      await sleep(Math.max(0, exp - Date.now() + 60));
      const at = Date.now();
      const p = await pay(c, o.json.order.id);
      outcomes.push({ phase_ms: sent % 1000, paid_after_expires_ms: at - exp, status: p.status, code: p.json?.error?.code });
    }
    note('pay just after displayed expires_at', JSON.stringify(outcomes));
    check('pay 60ms after displayed expires_at is always 409 invalid_order_state', outcomes.every((x) => x.status === 409 && x.code === 'invalid_order_state'), outcomes);
    const outcomes2 = [];
    for (let i = 0; i < 3; i++) {
      await sleep(310);
      const { e, t } = await mk({ price_cents: 1000, quantity: 1 });
      const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
      const exp = Date.parse(o.json.order.expires_at);
      await sleep(Math.max(0, exp - Date.now() + 60));
      const at = Date.now();
      const p = await req('POST', `/orders/${o.json.order.id}/cancel`, { token: c.token });
      outcomes2.push({ after_ms: at - exp, status: p.status, code: p.json?.error?.code });
    }
    note('cancel just after displayed expires_at', JSON.stringify(outcomes2));
    check('cancel 60ms after displayed expires_at is always 409 invalid_order_state', outcomes2.every((x) => x.status === 409 && x.code === 'invalid_order_state'), outcomes2);
    // pay shortly before
    const { e, t } = await mk({ price_cents: 1000, quantity: 1 });
    const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
    await sleep(Math.max(0, Date.parse(o.json.order.expires_at) - Date.now() - 700));
    const p = await pay(c, o.json.order.id);
    check('pay 700ms before displayed expires_at succeeds', p.status === 200, [p.status, p.text.slice(0, 150)]);
  }
  {
    // expiry promotes waitlist; promoted order expiry promotes next; then public
    const { e, t, W } = await mk({ price_cents: 1000, quantity: 1 });
    const o = await mkOrder(c, e.id, [{ ticket_type_id: t.id, quantity: 1 }]);
    await req('POST', W, { token: w7.token }); await req('POST', W, { token: w8.token });
    const exp = Date.parse(o.json.order.expires_at);
    await sleep(Math.max(0, exp - Date.now()));
    const o7 = await poll(async () => { const z = await myOrders(w7, e.id); return z.length ? z : null; }, 4000);
    note('expiry -> promotion seen ms after expires_at', Date.now() - exp);
    check('expiry promotes first in line', o7?.length === 1 && o7[0].status === 'pending', o7);
    check('promotion-by-expiry hold length = H', o7?.[0] && Math.abs(Date.parse(o7[0].expires_at) - Date.parse(o7[0].created_at) - H * 1000) <= 1000, o7?.[0]);
    check('second waiter now position 1', (await req('GET', `${W}/me`, { token: w8.token })).json?.position === 1);
    check('remaining 0 during promoted hold', (await remaining(e, t)) === 0);
    const exp2 = Date.parse(o7[0].expires_at);
    await sleep(Math.max(0, exp2 - Date.now()));
    const o8 = await poll(async () => { const z = await myOrders(w8, e.id); return z.length ? z : null; }, 4000);
    check('promoted order expired -> next in line promoted', o8?.length === 1 && o8[0].status === 'pending', o8);
    check('first promoted order now expired', (await myOrders(w7, e.id))[0]?.status === 'expired');
    await sleep(Math.max(0, Date.parse(o8[0].expires_at) - Date.now()) + 1500);
    check('waitlist empty after last expiry: unit back on public sale', (await remaining(e, t)) === 1, await remaining(e, t));
  }
} else note('expiry', 'hold too long to exercise: ' + H);
summary();
