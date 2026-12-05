// FT-C1: ledger balance with fees and tax under load.
// Per round: SECONDS of buying, paying, declining, cancelling and refunding
// from CLIENTS buyers on 3 events with tax rates and fees; halfway the owner
// cancels one event; one reader polls the owner's ledger throughout.
//
// Pass (written before the run; one bad round fails the scenario):
//  end state, read back through the API:
//   gross_cents    = sum of total_cents of every order ever paid
//   refunded_cents = sum of refunded_cents over every void ticket
//   net_cents      = gross_cents - refunded_cents
//   fees_cents     = fees of paid orders - fees paid back by the cancellation
//   tax_cents      = tax of paid orders - tax of every void ticket
//   no summary value negative
//   each refund's amount_cents = sum of its tickets' refunded_cents
//   refund ticket: refunded_cents = price_paid + tax; cancellation: price_paid + fee + tax
//   each ticket: tax = floor(((price_paid + fee) * rate + 5000) / 10000); an order's
//   tickets add up to its five amounts; one payment entry per paid order = total_cents
//   refund entries per order = sum of refunded_cents of its void tickets
//  at every ledger read during the run: each summary value lies between what
//   had certainly happened before the read started and what could have
//   happened before it ended; net = gross - refunded; nothing negative
//  no 5xx; no 409 other than the expected codes
//
//   node load/ft/ft-c1-ledger-fees-tax.mjs            (ROUNDS=10 SECONDS=60 CLIENTS=30)
//   ROUNDS=10 SECONDS=20 node load/ft/ft-c1-ledger-fees-tax.mjs
import { gate, lib, pool, taxOf, feeEvent, PAIDISH } from './ft-lib.mjs';

const { api, CARD_DECLINE, CARD_OK, code, createOrg, ledger, listAll, order, pay, refund, registerUsers, sleep, tally, runRounds, latencySummary } = lib;

const ROUNDS = Number(process.env.ROUNDS || 10);
const SECONDS = Number(process.env.SECONDS || 60);
const CLIENTS = Number(process.env.CLIENTS || 30);
const pickOne = (l) => l[Math.floor(Math.random() * l.length)];

await gate();
const [owner] = await registerUsers(1);
const buyers = await registerUsers(CLIENTS, 16);

// Ticket types: halves in the tax (2750 * 1300 / 10000 = 357.5), a 1-cent fee,
// a zero fee, and the highest fee.
const EVENTS = [
  { rate: 1300, types: [{ name: 'General Admission', price_cents: 2500, fee_cents: 250, quantity: 100000, max_per_order: 5 }, { name: 'Front Row', price_cents: 6001, fee_cents: 1, quantity: 100000, max_per_order: 5 }] },
  { rate: 2500, types: [{ name: 'General Admission', price_cents: 1999, fee_cents: 0, quantity: 100000, max_per_order: 5 }, { name: 'Patron', price_cents: 1, fee_cents: 100000000, quantity: 100000, max_per_order: 2 }] },
  { rate: 500, types: [{ name: 'General Admission', price_cents: 4321, fee_cents: 99, quantity: 100000, max_per_order: 5 }, { name: 'Balcony', price_cents: 0, fee_cents: 175, quantity: 100000, max_per_order: 5 }] },
];

async function round(n) {
  await gate();
  owner.org = await createOrg(owner.token);
  const org = owner.org;
  const events = [];
  for (const e of EVENTS) events.push(await feeEvent(owner, org.id, e.rate, e.types));
  const rateOf = new Map(events.map((e) => [e.event.id, e.event.tax_rate_bps]));
  const ttById = new Map(events.flatMap((e) => e.ticketTypes.map((t) => [t.id, t])));
  const live = new Set(events.map((e) => e.event.id));
  const responses = [];
  const payOk = []; // { id, total, fees, tax, startedAt, endedAt }
  const refundsMade = []; // { refund, startedAt, endedAt, ticketIds }
  const refundedByCall = new Set();
  const paidTickets = [];
  const reads = [];
  const deadline = Date.now() + SECONDS * 1000;
  let cancelRes = null;
  let cancelledEvent = null;

  async function client(buyer) {
    const pending = [];
    while (Date.now() < deadline) {
      const r = Math.random();
      if (r < 0.45 || !pending.length) {
        const ev = pickOne(events.filter((e) => live.has(e.event.id)));
        const items = [{ ticket_type_id: pickOne(ev.ticketTypes).id, quantity: 1 + Math.floor(Math.random() * 2) }];
        if (Math.random() < 0.3) items.push({ ticket_type_id: pickOne(ev.ticketTypes).id, quantity: 1 });
        const res = await order(buyer.token, ev.event.id, items);
        responses.push(res);
        if (res.status === 201 && res.body.order.status === 'pending') pending.push(res.body.order.id);
      } else if (r < 0.75) {
        const id = pending.shift();
        const res = await pay(buyer.token, id, Math.random() < 0.05 ? CARD_DECLINE : CARD_OK);
        responses.push(res);
        if (res.status === 200) {
          const o = res.body.order;
          payOk.push({ id, total: o.total_cents, fees: o.fees_cents, tax: o.tax_cents, startedAt: res.startedAt, endedAt: res.endedAt });
          const ids = res.body.tickets.map((t) => t.id);
          if (ids.length > 1 && Math.random() < 0.3) paidTickets.push({ orderId: id, ticketIds: ids.slice(0, 2) });
          else for (const t of ids) paidTickets.push({ orderId: id, ticketIds: [t] });
        } else if (res.status === 402) pending.push(id);
      } else if (r < 0.85) {
        const id = pending.shift();
        responses.push(await api('POST', `/api/orders/${id}/cancel`, { token: buyer.token }));
      } else if (paidTickets.length) {
        const t = paidTickets.splice(Math.floor(Math.random() * paidTickets.length), 1)[0];
        const res = await refund(owner.token, org.id, t.orderId, t.ticketIds);
        responses.push(res);
        if (res.status === 201) {
          refundsMade.push({ refund: res.body.refund, startedAt: res.startedAt, endedAt: res.endedAt, ticketIds: t.ticketIds });
          for (const id of t.ticketIds) refundedByCall.add(id);
        }
      }
    }
  }

  async function reader() {
    while (Date.now() < deadline + 500) {
      const res = await api('GET', `/api/orgs/${org.id}/ledger?limit=1`, { token: owner.token });
      responses.push(res);
      if (res.status === 200) reads.push({ summary: res.body.summary, startedAt: res.startedAt, endedAt: res.endedAt });
      await sleep(50);
    }
  }

  const halfway = (async () => {
    await sleep((SECONDS * 1000) / 2);
    cancelledEvent = events[0].event.id;
    live.delete(cancelledEvent);
    cancelRes = await api('POST', `/api/orgs/${org.id}/events/${cancelledEvent}/cancel`, { token: owner.token });
    responses.push(cancelRes);
  })();
  await Promise.all([...buyers.map(client), halfway, reader()]);
  await sleep(1000);

  // Read back.
  const repro = [];
  const orders = await listAll(owner.token, `/api/orgs/${org.id}/orders`);
  const { entries, summary } = await ledger(owner.token, org.id);
  const payByOrder = new Map();
  const refundByOrder = new Map();
  for (const e of entries) {
    const m = e.type === 'payment' ? payByOrder : refundByOrder;
    m.set(e.order_id, (m.get(e.order_id) || []).concat(e.amount_cents));
  }
  const paidOrders = orders.filter((o) => PAIDISH.has(o.status));
  const details = await pool(paidOrders, 20, (o) => api('GET', `/api/orders/${o.id}`, { token: owner.token }));
  const ticketById = new Map();
  let gross = 0, refunded = 0, feesPaid = 0, taxPaid = 0, feesBackByCancel = 0, taxVoid = 0;
  const cancelBack = { amount: 0, fees: 0, tax: 0 };
  for (let i = 0; i < paidOrders.length; i++) {
    const o = paidOrders[i];
    const d = details[i];
    if (d.status !== 200) { repro.push(`GET /api/orders/${o.id} -> ${d.status}`); continue; }
    const tickets = d.body.tickets;
    gross += o.total_cents; feesPaid += o.fees_cents; taxPaid += o.tax_cents;
    const payments = payByOrder.get(o.id) || [];
    if (payments.length !== 1 || payments[0] !== o.total_cents) repro.push(`order ${o.id} (${o.status}, total ${o.total_cents}) has payment entries ${JSON.stringify(payments)}`);
    const sum = (k) => tickets.reduce((s, t) => s + t[k], 0);
    const pp = sum('price_paid_cents');
    if (pp !== o.subtotal_cents - o.discount_cents || sum('fee_cents') !== o.fees_cents || sum('tax_cents') !== o.tax_cents
      || o.total_cents !== o.subtotal_cents - o.discount_cents + o.fees_cents + o.tax_cents) {
      repro.push(`order ${o.id}: amounts ${JSON.stringify({ sub: o.subtotal_cents, disc: o.discount_cents, fees: o.fees_cents, tax: o.tax_cents, total: o.total_cents })} vs tickets pp ${pp} fee ${sum('fee_cents')} tax ${sum('tax_cents')}`);
    }
    let voidBack = 0;
    for (const t of tickets) {
      ticketById.set(t.id, t);
      const tt = ttById.get(t.ticket_type_id);
      const rate = rateOf.get(t.event_id);
      if (t.price_paid_cents !== tt.price_cents || t.fee_cents !== tt.fee_cents || t.tax_cents !== taxOf(t.price_paid_cents, t.fee_cents, rate)) {
        repro.push(`ticket ${t.id} (order ${o.id}): pp ${t.price_paid_cents} fee ${t.fee_cents} tax ${t.tax_cents}; expected pp ${tt.price_cents} fee ${tt.fee_cents} tax ${taxOf(tt.price_cents, tt.fee_cents, rate)} at ${rate} bps`);
      }
      if (t.status === 'void') {
        const byCall = refundedByCall.has(t.id);
        const expect = byCall ? t.price_paid_cents + t.tax_cents : t.price_paid_cents + t.fee_cents + t.tax_cents;
        if (!byCall && t.event_id !== cancelledEvent) repro.push(`ticket ${t.id} is void but neither refunded by a call nor in the cancelled event`);
        if (t.refunded_cents !== expect) repro.push(`ticket ${t.id} (${byCall ? 'refund' : 'cancellation'}): refunded_cents ${t.refunded_cents}, expected ${expect} (pp ${t.price_paid_cents} fee ${t.fee_cents} tax ${t.tax_cents})`);
        refunded += t.refunded_cents ?? 0; voidBack += t.refunded_cents ?? 0; taxVoid += t.tax_cents;
        if (!byCall) { feesBackByCancel += t.fee_cents; cancelBack.amount += t.refunded_cents ?? 0; cancelBack.fees += t.fee_cents; cancelBack.tax += t.tax_cents; }
      } else if (t.refunded_cents !== null) repro.push(`ticket ${t.id} is ${t.status} with refunded_cents ${t.refunded_cents}`);
    }
    const back = (refundByOrder.get(o.id) || []).reduce((s, x) => s + x, 0);
    if (back !== voidBack) repro.push(`order ${o.id}: refund entries total ${back}, void tickets' refunded_cents total ${voidBack}`);
  }
  for (const o of orders) if (!PAIDISH.has(o.status) && payByOrder.has(o.id)) repro.push(`order ${o.id} is ${o.status} but has payment entries`);
  for (const p of payOk) if (!paidOrders.some((o) => o.id === p.id)) repro.push(`order ${p.id} answered 200 to pay but is not paid now`);
  for (const r of refundsMade) {
    const s = r.ticketIds.reduce((a, id) => a + (ticketById.get(id)?.refunded_cents ?? NaN), 0);
    if (r.refund.amount_cents !== s) repro.push(`refund ${r.refund.id}: amount_cents ${r.refund.amount_cents}, tickets' refunded_cents sum ${s} (${r.ticketIds.join(',')})`);
  }
  const expected = { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded, fees_cents: feesPaid - feesBackByCancel, tax_cents: taxPaid - taxVoid };
  for (const k of Object.keys(expected)) {
    if (!summary || summary[k] !== expected[k]) { repro.push(`end summary ${JSON.stringify(summary)}; expected ${JSON.stringify(expected)}`); break; }
  }
  if (summary) for (const [k, v] of Object.entries(summary)) if (v < 0) repro.push(`end summary ${k} is negative: ${v}`);

  // Reads during the run: bounds from what certainly happened before the
  // read began and what may have happened before it ended.
  const refundAmt = (r) => r.refund.amount_cents;
  const refundTax = (r) => r.ticketIds.reduce((a, id) => a + (ticketById.get(id)?.tax_cents ?? 0), 0);
  let badReads = 0;
  for (const rd of reads) {
    const s = rd.summary;
    const before = (x) => x.endedAt < rd.startedAt;
    const maybe = (x) => x.startedAt <= rd.endedAt;
    const cancelDone = cancelRes && cancelRes.endedAt < rd.startedAt;
    const cancelMaybe = cancelRes && cancelRes.startedAt <= rd.endedAt;
    const lo = {
      gross: payOk.filter(before).reduce((a, p) => a + p.total, 0),
      refunded: refundsMade.filter(before).reduce((a, r) => a + refundAmt(r), 0) + (cancelDone ? cancelBack.amount : 0),
    };
    const hi = {
      gross: payOk.filter(maybe).reduce((a, p) => a + p.total, 0),
      refunded: refundsMade.filter(maybe).reduce((a, r) => a + refundAmt(r), 0) + (cancelMaybe ? cancelBack.amount : 0),
      fees: payOk.filter(maybe).reduce((a, p) => a + p.fees, 0),
      tax: payOk.filter(maybe).reduce((a, p) => a + p.tax, 0),
    };
    const feesLo = payOk.filter(before).reduce((a, p) => a + p.fees, 0) - (cancelMaybe ? cancelBack.fees : 0);
    const taxLo = payOk.filter(before).reduce((a, p) => a + p.tax, 0) - refundsMade.filter(maybe).reduce((a, r) => a + refundTax(r), 0) - (cancelMaybe ? cancelBack.tax : 0);
    const problems = [];
    if (s.net_cents !== s.gross_cents - s.refunded_cents) problems.push('net != gross - refunded');
    for (const [k, v] of Object.entries(s)) if (v < 0) problems.push(`${k} negative`);
    if (s.gross_cents < lo.gross || s.gross_cents > hi.gross) problems.push(`gross ${s.gross_cents} outside [${lo.gross}, ${hi.gross}]`);
    if (s.refunded_cents < lo.refunded || s.refunded_cents > hi.refunded) problems.push(`refunded ${s.refunded_cents} outside [${lo.refunded}, ${hi.refunded}]`);
    if (s.fees_cents < feesLo || s.fees_cents > hi.fees) problems.push(`fees ${s.fees_cents} outside [${feesLo}, ${hi.fees}]`);
    if (s.tax_cents < taxLo || s.tax_cents > hi.tax) problems.push(`tax ${s.tax_cents} outside [${taxLo}, ${hi.tax}]`);
    if (problems.length) {
      badReads++;
      if (badReads <= 3) repro.push(`ledger read at ${new Date(rd.startedAt).toISOString()}: ${problems.join('; ')}; summary ${JSON.stringify(s)}`);
    }
  }

  if (!cancelRes || cancelRes.status !== 200) repro.push(`event cancel answered ${cancelRes?.status} ${cancelRes?.text}`);
  const fivexx = responses.filter((r) => r.status >= 500 || r.status === 0);
  if (fivexx.length) repro.push(`${fivexx.length} 5xx/no-response, e.g. ${fivexx[0].method} ${fivexx[0].path} -> ${fivexx[0].status} ${fivexx[0].text.slice(0, 200)}`);
  const unexpected = responses.filter((r) => r.status === 409 && !['sold_out', 'invalid_order_state', 'already_refunded', 'sales_closed', 'event_cancelled'].includes(code(r)));
  if (unexpected.length) repro.push(`unexpected 409s: ${JSON.stringify(tally(unexpected))}`);
  return {
    ok: !repro.length,
    repro: [`org ${org.id}, cancelled event ${cancelledEvent}`, ...repro.slice(0, 15)].slice(0, repro.length ? 16 : 0),
    numbers: {
      requests: responses.length, orders: orders.length, paid_orders: paidOrders.length, refunds: refundsMade.length,
      ledger_reads: reads.length, bad_reads: badReads, gross_cents: summary?.gross_cents ?? -1, fees_cents: summary?.fees_cents ?? -1,
      tax_cents: summary?.tax_cents ?? -1, refunded_cents: summary?.refunded_cents ?? -1, responses: tally(responses),
    },
  };
}

console.log(`FT-C1: ${ROUNDS} rounds of ${SECONDS} s, ${CLIENTS} clients, ${process.env.BASE_URL}`);
await runRounds('FT-C1', round, { rounds: ROUNDS });
