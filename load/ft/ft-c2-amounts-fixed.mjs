// FT-C2: amounts are fixed at order time. Per round, the owner keeps
// PATCHing a ticket type's price_cents and fee_cents (one request) and the
// event's tax_rate_bps (another request), alternately, while CLIENTS buyers
// create and pay orders for SECONDS.
//
// Pass (written before the run; one bad round fails the scenario):
//  - every order's five amounts match exactly one configuration (price, fee,
//    rate) that was in force at some moment while its create request was open
//    (never a mix of old and new values)
//  - its tickets add up to it (price_paid, fee, tax sums), each ticket's tax is
//    floor(((price_paid + fee) * rate + 5000) / 10000), and every ticket of the
//    order carries the same configuration
//  - the amounts the create answered equal the ones read back at the end
//  - each paid order has one payment ledger entry equal to its total_cents
//  - no 5xx
//
//   node load/ft/ft-c2-amounts-fixed.mjs            (ROUNDS=10 SECONDS=60 CLIENTS=30)
import { existsSync } from 'node:fs';
import { gate, lib, taxOf, feeEvent, PAIDISH, LANDING } from './ft-lib.mjs';

const { api, code, createOrg, ledger, listAll, order, pay, registerUsers, sleep, tally, runRounds, show } = lib;

const ROUNDS = Number(process.env.ROUNDS || 10);
const SECONDS = Number(process.env.SECONDS || 60);
const CLIENTS = Number(process.env.CLIENTS || 30);

await gate();
const [owner] = await registerUsers(1);
const buyers = await registerUsers(CLIENTS, 16);

async function round(n) {
  await gate();
  owner.org = await createOrg(owner.token);
  const org = owner.org;
  const start = { price: 2500, fee: 250, rate: 1300 };
  const { event, ticketTypes } = await feeEvent(owner, org.id, start.rate, [{ name: 'General Admission', price_cents: start.price, fee_cents: start.fee, quantity: 1000000, max_per_order: 10 }]);
  const tt = ticketTypes[0];
  // Configurations in force, in order. Each from the moment its PATCH started
  // to the moment the next PATCH ended.
  const states = [{ ...start, from: 0, to: Infinity }];
  const responses = [];
  const created = []; // { res, quantity }
  const deadline = Date.now() + SECONDS * 1000;

  async function patcher() {
    let k = 0;
    while (Date.now() < deadline) {
      k++;
      const cur = states[states.length - 1];
      let next, res;
      if (k % 2) {
        next = { ...cur, price: 1000 + ((k * 37) % 9000), fee: (k * 13) % 700 };
        res = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}/ticket-types/${tt.id}`, { token: owner.token, body: { price_cents: next.price, fee_cents: next.fee } });
      } else {
        next = { ...cur, rate: (k * 271) % 2501 };
        res = await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { tax_rate_bps: next.rate } });
      }
      responses.push(res);
      if (res.status !== 200) throw new Error(`patch failed: ${show(res)}`);
      cur.to = res.endedAt;
      states.push({ ...next, from: res.startedAt, to: Infinity });
      await sleep(20);
    }
  }

  async function client(buyer) {
    while (Date.now() < deadline) {
      const quantity = 1 + Math.floor(Math.random() * 4);
      const res = await order(buyer.token, event.id, [{ ticket_type_id: tt.id, quantity }]);
      responses.push(res);
      if (res.status !== 201) continue;
      const entry = { res, quantity };
      created.push(entry);
      if (res.body.order.status === 'pending') {
        const p = await pay(buyer.token, res.body.order.id);
        responses.push(p);
        entry.pay = p;
      }
    }
  }

  await Promise.all([patcher(), ...buyers.map(client)]);
  await sleep(500);

  const repro = [];
  const orders = await listAll(owner.token, `/api/orgs/${org.id}/orders`);
  const byId = new Map(orders.map((o) => [o.id, o]));
  const { entries } = await ledger(owner.token, org.id);
  const payByOrder = new Map();
  for (const e of entries) if (e.type === 'payment') payByOrder.set(e.order_id, (payByOrder.get(e.order_id) || []).concat(e.amount_cents));
  let mixes = 0, outOfWindow = 0;
  for (const c of created) {
    const o0 = c.res.body.order;
    const o = byId.get(o0.id);
    const q = c.quantity;
    const tickets = c.pay?.status === 200 ? c.pay.body.tickets : [];
    for (const k of ['subtotal_cents', 'discount_cents', 'fees_cents', 'tax_cents', 'total_cents']) {
      if (!o || o[k] !== o0[k]) { repro.push(`order ${o0.id}: ${k} was ${o0[k]} at create, ${o?.[k]} now`); break; }
    }
    const fits = (s) => o0.subtotal_cents === q * s.price && o0.discount_cents === 0 && o0.fees_cents === q * s.fee
      && o0.tax_cents === q * taxOf(s.price, s.fee, s.rate) && o0.total_cents === q * (s.price + s.fee + taxOf(s.price, s.fee, s.rate));
    const matching = states.filter(fits);
    const inWindow = matching.filter((s) => s.from <= c.res.endedAt && s.to >= c.res.startedAt);
    if (!matching.length) {
      mixes++;
      if (mixes <= 5) repro.push(`order ${o0.id} (qty ${q}) matches no configuration that was ever in force: ${JSON.stringify({ sub: o0.subtotal_cents, fees: o0.fees_cents, tax: o0.tax_cents, total: o0.total_cents })}`);
    } else if (!inWindow.length) {
      outOfWindow++;
      if (outOfWindow <= 5) repro.push(`order ${o0.id} matches ${JSON.stringify(matching[0])} which was not in force while its create was open`);
    }
    if (c.pay?.status === 200) {
      if (tickets.length !== q) repro.push(`order ${o0.id}: ${tickets.length} tickets for quantity ${q}`);
      const sum = (k) => tickets.reduce((s, t) => s + t[k], 0);
      if (sum('price_paid_cents') !== o0.subtotal_cents || sum('fee_cents') !== o0.fees_cents || sum('tax_cents') !== o0.tax_cents) repro.push(`order ${o0.id}: tickets sum pp ${sum('price_paid_cents')} fee ${sum('fee_cents')} tax ${sum('tax_cents')} vs order ${o0.subtotal_cents}/${o0.fees_cents}/${o0.tax_cents}`);
      const t0 = tickets[0];
      for (const t of tickets) {
        if (t.price_paid_cents !== t0.price_paid_cents || t.fee_cents !== t0.fee_cents || t.tax_cents !== t0.tax_cents) repro.push(`order ${o0.id}: tickets differ (${t0.id} vs ${t.id})`);
        if (!states.some((s) => s.price === t.price_paid_cents && s.fee === t.fee_cents && taxOf(s.price, s.fee, s.rate) === t.tax_cents)) repro.push(`ticket ${t.id}: pp ${t.price_paid_cents} fee ${t.fee_cents} tax ${t.tax_cents} fits no configuration`);
      }
      const pe = payByOrder.get(o0.id) || [];
      if (pe.length !== 1 || pe[0] !== o0.total_cents) repro.push(`order ${o0.id} (total ${o0.total_cents}) has payment entries ${JSON.stringify(pe)}`);
      if (!PAIDISH.has(o?.status)) repro.push(`order ${o0.id} answered 200 to pay but is ${o?.status}`);
    }
  }
  const fivexx = responses.filter((r) => r.status >= 500 || r.status === 0);
  if (fivexx.length) repro.push(`${fivexx.length} 5xx/no-response, e.g. ${fivexx[0].method} ${fivexx[0].path} -> ${fivexx[0].status} ${fivexx[0].text.slice(0, 200)}`);
  const odd = responses.filter((r) => r.status >= 400 && r.status < 500);
  if (odd.length) repro.push(`4xx answers: ${JSON.stringify(tally(odd))}`);
  return {
    ok: !repro.length,
    repro: repro.length ? [`org ${org.id}, event ${event.id}, ticket type ${tt.id}`, ...repro.slice(0, 15)] : [],
    numbers: { requests: responses.length, orders: created.length, paid: created.filter((c) => c.pay?.status === 200).length, configurations: states.length, mixes, out_of_window: outOfWindow, responses: tally(responses) },
  };
}

console.log(`FT-C2: ${ROUNDS} rounds of ${SECONDS} s, ${CLIENTS} clients, ${process.env.BASE_URL}`);
// A round during which a landing restarted the stack is not counted: it is
// run again once the landing is over.
let rerun = 0;
async function guarded(n) {
  for (;;) {
    let seen = existsSync(LANDING);
    const watch = setInterval(() => { if (existsSync(LANDING)) seen = true; }, 1000);
    let r;
    try { r = await round(n); } catch (err) { r = { ok: false, repro: [String(err.stack || err)] }; }
    clearInterval(watch);
    if (!seen) return { ...r, numbers: { ...r.numbers, landing_reruns: rerun } };
    rerun++;
    console.log(`FT-C2 round ${n}: landing seen during the round, not counted; running it again`);
  }
}
await runRounds('FT-C2', guarded, { rounds: ROUNDS });
