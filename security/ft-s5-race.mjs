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
  // Per order, the amount that belongs to the operation that won: a refund that
  // answered 201 pays back price paid + tax for its two tickets; otherwise the
  // cancellation won them and paid back price paid + fee + tax. The third
  // ticket always belongs to the cancellation. The ledger must agree per order.
  const led = await readLedger(owner.token, org.id);
  let ok = true;
  let sum = 0;
  const bad = [];
  for (const [i, o] of orders.entries()) {
    const d = (await api('GET', `/api/orders/${o.order.id}`, { token: owner.token })).body;
    const refundWon = results[i].status === 201;
    if (!refundWon && results[i].status !== 409) { ok = false; bad.push(`order ${i} refund ${results[i].status}`); }
    if (d.order.status !== 'refunded') { ok = false; bad.push(`order ${i} ${d.order.status}`); }
    const want = (t) => (t.id !== o.tickets[2].id && refundWon ? price + tax : price + fee + tax);
    let orderSum = 0;
    for (const t of d.tickets) {
      if (t.status !== 'void' || t.refunded_cents !== want(t)) { ok = false; bad.push(`order ${i} ticket ${t.refunded_cents}/${want(t)}`); }
      orderSum += t.refunded_cents;
    }
    sum += orderSum;
    if (refundWon && results[i].body?.refund?.amount_cents !== 2 * (price + tax)) { ok = false; bad.push(`order ${i} refund amount ${results[i].body?.refund?.amount_cents}`); }
    const entries = led.items.filter((e) => e.order_id === o.order.id && e.type === 'refund').map((e) => e.amount_cents).sort((x, y) => x - y);
    const wantEntries = (refundWon ? [price + fee + tax, 2 * (price + tax)] : [3 * (price + fee + tax)]).sort((x, y) => x - y);
    if (JSON.stringify(entries) !== JSON.stringify(wantEntries)) { ok = false; bad.push(`order ${i} entries ${entries}/${wantEntries}`); }
  }
  const ids = new Set(orders.map((o) => o.order.id));
  const refunded = led.items.filter((i) => ids.has(i.order_id) && i.type === 'refund').reduce((s2, i) => s2 + i.amount_cents, 0);
  const paid = led.items.filter((i) => ids.has(i.order_id) && i.type === 'payment').reduce((s2, i) => s2 + i.amount_cents, 0);
  r.check(`round ${round + 1}: each ticket void with the winner's amount; refund entries per order match the winner; refunded <= paid`, ok && refunded === sum && refunded <= paid, `refund 201s ${won}/6, entries ${refunded}, tickets ${sum}, paid ${paid}${bad.length ? `; ${bad.slice(0, 4).join('; ')}` : ''}`);
}
const s = (await readLedger(owner.token, org.id)).summary;
r.check('summary non-negative and net = gross - refunded', Object.values(s).every((v) => v >= 0) && s.net_cents === s.gross_cents - s.refunded_cents, JSON.stringify(s));
console.log(`refunds that won the race: ${refundsWon}, lost: ${refundsLost}`);
r.check('both orders of the race were exercised', refundsWon > 0 && refundsLost > 0, `${refundsWon} won, ${refundsLost} lost`);
r.finish();
