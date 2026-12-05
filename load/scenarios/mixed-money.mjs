// The mixed money run shared by C8 (ledger balance) and C12 (restart):
// `clients` buyers order, pay, decline, cancel, and the owner refunds, for
// `seconds`; halfway the owner cancels one event. Then the end state is read
// back through the API and checked against the ledger.

import { api, CARD_DECLINE, CARD_OK, code, createOrg, ledger, listAll, order, pay, refund, registerUsers, setupEvent, sleep, tally } from '../lib.mjs';

const PAIDISH = new Set(['paid', 'partially_refunded', 'refunded']);
const pickOne = (list) => list[Math.floor(Math.random() * list.length)];

export async function runMixed({ seconds = 60, clients = 30, during } = {}) {
  const [owner] = await registerUsers(1);
  const buyers = await registerUsers(clients, 16);
  owner.org = await createOrg(owner.token);
  const events = [];
  for (let i = 0; i < 3; i++) {
    events.push(await setupEvent(owner, [
      { name: 'General Admission', quantity: 3000, price_cents: 2500, max_per_order: 5 },
      { name: 'Front Row', quantity: 1000, price_cents: 6000, max_per_order: 5 },
    ]));
  }
  const org = owner.org;
  const live = new Set(events.map((e) => e.event.id));
  const seenPaid = new Map(); // order id -> total, for orders that got a 200 on pay
  const paidTickets = []; // { orderId, ticketId }
  const responses = [];
  const deadline = Date.now() + seconds * 1000;
  let cancelledEvent = null;

  async function client(buyer) {
    const pending = [];
    while (Date.now() < deadline) {
      const r = Math.random();
      if (r < 0.45 || !pending.length) {
        const ev = pickOne(events.filter((e) => live.has(e.event.id)));
        const items = [{ ticket_type_id: pickOne(ev.ticketTypes).id, quantity: 1 + Math.floor(Math.random() * 3) }];
        const res = await order(buyer.token, ev.event.id, items);
        responses.push(res);
        if (res.status === 201) pending.push(res.body.order.id);
      } else if (r < 0.75) {
        const id = pending.shift();
        const res = await pay(buyer.token, id, Math.random() < 0.05 ? CARD_DECLINE : CARD_OK);
        responses.push(res);
        if (res.status === 200) {
          seenPaid.set(id, res.body.order.total_cents);
          for (const t of res.body.tickets) paidTickets.push({ orderId: id, ticketId: t.id });
        } else if (res.status === 402) pending.push(id);
      } else if (r < 0.85) {
        const id = pending.shift();
        responses.push(await api('POST', `/api/orders/${id}/cancel`, { token: buyer.token }));
      } else if (paidTickets.length) {
        const t = paidTickets.splice(Math.floor(Math.random() * paidTickets.length), 1)[0];
        responses.push(await refund(owner.token, org.id, t.orderId, [t.ticketId]));
      }
    }
  }

  const halfway = (async () => {
    await sleep((seconds * 1000) / 2);
    cancelledEvent = events[0].event.id;
    live.delete(cancelledEvent);
    const res = await api('POST', `/api/orgs/${org.id}/events/${cancelledEvent}/cancel`, { token: owner.token });
    responses.push(res);
    return res;
  })();
  const extra = during ? during({ org, owner }) : Promise.resolve(null);
  await Promise.all([...buyers.map(client), halfway, extra]);
  const cancelRes = await halfway;
  const duringResult = await extra;
  await sleep(1500);

  // Read back.
  const orders = await listAll(owner.token, `/api/orgs/${org.id}/orders`);
  const { entries, summary } = await ledger(owner.token, org.id);
  const repro = [];
  let grossExpected = 0;
  let refundedExpected = 0;
  const payByOrder = new Map();
  const refundByOrder = new Map();
  for (const e of entries) {
    const m = e.type === 'payment' ? payByOrder : refundByOrder;
    m.set(e.order_id, (m.get(e.order_id) || []).concat(e.amount_cents));
  }
  const byId = new Map(orders.map((o) => [o.id, o]));
  for (const [id, total] of seenPaid) {
    const o = byId.get(id);
    if (!o || !PAIDISH.has(o.status)) repro.push(`order ${id} answered 200 to pay but is now ${o?.status ?? 'missing'}`);
    if (o && o.total_cents !== total) repro.push(`order ${id} total changed from ${total} to ${o.total_cents}`);
  }
  for (const o of orders) {
    const payments = payByOrder.get(o.id) || [];
    if (!PAIDISH.has(o.status)) {
      if (payments.length) repro.push(`order ${o.id} is ${o.status} but has payment entries ${JSON.stringify(payments)}`);
      continue;
    }
    grossExpected += o.total_cents;
    if (payments.length !== 1 || payments[0] !== o.total_cents) repro.push(`order ${o.id} (${o.status}, total ${o.total_cents}) has payment entries ${JSON.stringify(payments)}`);
    const detail = await api('GET', `/api/orders/${o.id}`, { token: owner.token });
    const tickets = detail.body?.tickets || [];
    const voided = tickets.filter((t) => t.status === 'void').reduce((s, t) => s + t.price_cents, 0);
    refundedExpected += voided;
    const refunded = (refundByOrder.get(o.id) || []).reduce((s, x) => s + x, 0);
    if (refunded !== voided) repro.push(`order ${o.id} (${o.status}): refund entries total ${refunded}, void tickets total ${voided}`);
    const allVoid = tickets.length > 0 && tickets.every((t) => t.status === 'void');
    if (allVoid && o.status !== 'refunded') repro.push(`order ${o.id} has every ticket void but is ${o.status}`);
    if (!allVoid && o.status === 'refunded') repro.push(`order ${o.id} is refunded but has live tickets`);
  }
  const gross = entries.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
  const refunded = entries.filter((e) => e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
  if (!summary || summary.gross_cents !== grossExpected || summary.refunded_cents !== refundedExpected || summary.net_cents !== grossExpected - refundedExpected) {
    repro.push(`summary ${JSON.stringify(summary)}; expected gross ${grossExpected}, refunded ${refundedExpected}, net ${grossExpected - refundedExpected}; entries sum gross ${gross}, refunded ${refunded}`);
  }
  if (cancelRes.status !== 200) repro.push(`event cancel answered ${cancelRes.status} ${cancelRes.text}`);
  // An outage window ({ from, to } in epoch ms) returned by `during` (C12):
  // a 5xx for a request that overlaps it is counted, not failed.
  const win = duringResult?.outage;
  const inOutage = (r) => win && r.startedAt <= win.to && r.endedAt >= win.from;
  const outage5xx = responses.filter((r) => r.status >= 500 && inOutage(r)).length;
  const fivexx = responses.filter((r) => r.status >= 500 && !inOutage(r));
  if (fivexx.length) repro.push(`${fivexx.length} 5xx responses, e.g. ${fivexx[0].method} ${fivexx[0].path} -> ${fivexx[0].status} ${fivexx[0].text.slice(0, 200)}`);
  const unexpected = responses.filter((r) => r.status === 409 && !['sold_out', 'invalid_order_state', 'already_refunded', 'sales_closed', 'event_cancelled'].includes(code(r)));
  if (unexpected.length) repro.push(`unexpected 409s: ${JSON.stringify(tally(unexpected))}`);
  return {
    repro,
    duringResult,
    numbers: {
      requests: responses.length,
      orders: orders.length,
      paid_seen: seenPaid.size,
      outage_5xx: outage5xx,
      gross_cents: summary?.gross_cents ?? -1,
      refunded_cents: summary?.refunded_cents ?? -1,
      responses: tally(responses),
    },
  };
}
