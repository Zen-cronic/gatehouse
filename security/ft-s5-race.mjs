// FT-S5 race: refunds racing an event cancellation, over several rounds with
// the cancellation sent after a varying delay so that both orders happen.
//
//   BASE_URL=http://localhost:8189 node security/ft-s5-race.mjs [rounds]
//
// Each round: an event with a fee and a tax rate, 6 paid orders of 3
// tickets, a 2-ticket refund per order and one cancellation in flight
// together (7 requests). Afterwards every ticket is void exactly once with
// refunded_cents equal to the refund amount or the cancellation amount,
// and the org's refund entries add up to the tickets' refunded_cents.

import {
  api, buyAndPay, createEvent, createOrg, createTicketType, expectedTax, publish, readLedger, refund, registerUser,
  reporter,
} from './ft-lib.mjs';

const ROUNDS = Number(process.argv[2] ?? 8);
const r = reporter('FT-S5 refund vs cancellation race');
const owner = await registerUser('Ilse Vermeer');
const buyer = await registerUser('Diego Ramos');
const org = await createOrg(owner, 'Westbank Stage');
const price = 1999;
const fee = 175;
const bps = 1300;
const tax = expectedTax(price, fee, bps);
let refundsWon = 0;
let refundsLost = 0;

for (let round = 0; round < ROUNDS; round += 1) {
  const ev = await createEvent(owner.token, org.id, { title: `Race round ${round + 1}`, tax_rate_bps: bps });
  const tt = await createTicketType(owner.token, org.id, ev.id, { price_cents: price, fee_cents: fee, quantity: 100 });
  await publish(owner.token, org.id, ev.id);
  const orders = [];
  for (let i = 0; i < 6; i += 1) orders.push(await buyAndPay(buyer, ev.id, [{ ticket_type_id: tt.id, quantity: 3 }]));
  const delay = round * 4;
  const refunds = orders.map((o) => refund(owner, org.id, o.order.id, [o.tickets[0].id, o.tickets[1].id]));
  const cancel = new Promise((res) => setTimeout(res, delay)).then(() => api('POST', `/api/orgs/${org.id}/events/${ev.id}/cancel`, { token: owner.token }));
  const results = await Promise.all([...refunds, cancel]);
  const won = results.slice(0, 6).filter((x) => x.status === 201).length;
  refundsWon += won;
  refundsLost += 6 - won;
  r.check(`round ${round + 1} (cancel after ${delay} ms): no 5xx, cancel 200`, results.every((x) => x.status < 500) && results[6].status === 200, JSON.stringify(results.map((x) => x.status)));
  // Each named ticket's amount follows its own refund's answer: a 201 means
  // price paid + tax; a lost refund must be 409 invalid_order_state or
  // already_refunded and its tickets carry the cancellation amount. The
  // ticket no refund named always carries the cancellation amount.
  let ok = true;
  const why = [];
  let sum = 0;
  for (let i = 0; i < orders.length; i += 1) {
    const o = orders[i];
    const res = results[i];
    const won = res.status === 201;
    if (!won && !(res.status === 409 && ['invalid_order_state', 'already_refunded'].includes(res.body?.error?.code))) {
      ok = false;
      why.push(`order ${i + 1}: refund lost with ${res.status} ${res.body?.error?.code ?? ''}`);
    }
    if (won && res.body?.refund?.amount_cents !== 2 * (price + tax)) {
      ok = false;
      why.push(`order ${i + 1}: refund amount ${res.body?.refund?.amount_cents}`);
    }
    const d = (await api('GET', `/api/orders/${o.order.id}`, { token: owner.token })).body;
    if (d.order.status !== 'refunded') { ok = false; why.push(`order ${i + 1}: status ${d.order.status}`); }
    const byId = new Map(d.tickets.map((t) => [t.id, t]));
    const expect = [
      [o.tickets[0].id, won ? price + tax : price + fee + tax],
      [o.tickets[1].id, won ? price + tax : price + fee + tax],
      [o.tickets[2].id, price + fee + tax],
    ];
    for (const [id, cents] of expect) {
      const t = byId.get(id);
      if (!t || t.status !== 'void' || t.refunded_cents !== cents) {
        ok = false;
        why.push(`order ${i + 1} ticket ${id.slice(0, 8)}: ${t?.status} ${t?.refunded_cents}, expected ${cents}`);
      }
      sum += t?.refunded_cents ?? 0;
    }
  }
  const led = await readLedger(owner.token, org.id);
  const ids = new Set(orders.map((o) => o.order.id));
  const refunded = led.items.filter((i) => ids.has(i.order_id) && i.type === 'refund').reduce((s, i) => s + i.amount_cents, 0);
  const paid = led.items.filter((i) => ids.has(i.order_id) && i.type === 'payment').reduce((s, i) => s + i.amount_cents, 0);
  r.check(`round ${round + 1}: tickets void once with the right amounts; entries = tickets; refunded <= paid`, ok && refunded === sum && refunded <= paid, `refund 201s ${won}/6, entries ${refunded}, tickets ${sum}, paid ${paid}${why.length ? `; ${why.join('; ')}` : ''}`);
}
const s = (await readLedger(owner.token, org.id)).summary;
r.check('summary non-negative and net = gross - refunded', Object.values(s).every((v) => v >= 0) && s.net_cents === s.gross_cents - s.refunded_cents, JSON.stringify(s));
console.log(`refunds that won the race: ${refundsWon}, lost: ${refundsLost}`);
// Every ordering is legal; how often each happened is reported, not checked.
r.finish();
