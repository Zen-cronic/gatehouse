// Ticket transfers under concurrency (Addendum B, part 4, "Races").
// Five scenarios, ROUNDS rounds each (default 10):
//   T1 transfer racing a check-in with the old code (4 tickets a round; two of
//      them were already transferred once, so the race is on their second code)
//   T2 transfer racing a refund of the same ticket (4 tickets a round: two in
//      one order, two in orders of their own)
//   T3 2 transfers of one ticket at once
//   T4 10 transfers of one ticket at once
//   T5 a chain of three transfers of each of 6 tickets while the event is cancelled
//   T6 (extra) 10 transfers at once of a ticket already transferred twice: one
//      wins, and the next transfer is refused with transfer_limit_reached
// Pass, in every round: exactly one winner (as the spec words it for that
// race), the ticket read back through the API matches the answers, and no code
// ever seen for a ticket that is void or checked in still gets a 200 from
// check-in. Each scenario also counts ticket.transferred events against the
// transfers that answered 200 (through a webhook whose host never resolves, so
// nothing leaves the machine).
// The transfer answers its caller, the old holder, with the ticket without its
// new code. So the new code is read as the org owner (order detail) and as the
// new holder (GET /api/tickets/{id}); an answer that shows the old holder the
// new code is reported.
//
//   node load/scenarios/transfers-races.mjs            all five
//   node load/scenarios/transfers-races.mjs T1 T5      only these
//   OUT=/path/result.json node ...                     also write the results as JSON
//   BG=30 node ...                                     with 30 background loops on another event of the
//                                                      stack (buy, transfer, check in, list tickets) all through
import '../transfers-env.mjs';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { api, BASE_URL, buy, code, createOrg, ledger, listAll, registerUsers, setupEvent, show, sleep, tally, together } from '../lib.mjs';

const ROUNDS = Number(process.env.ROUNDS || 10);
const want = process.argv.slice(2);
const incidents = [];
/** Replaces every ticket code (exactly 32 base64url characters, unlike a 36-character id) with <code>. */
const redactCodes = (text) => String(text).replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/g, '<code>');

async function call(method, path, opts) {
  const res = await api(method, path, { timeoutMs: 15000, ...opts });
  if (res.status === 0 || res.status >= 500) incidents.push({ at: new Date(res.startedAt).toISOString(), line: show(res, opts?.body?.code ? { ...opts.body, code: '<code>' } : opts?.body), ms: Math.round(res.ms) });
  return res;
}
const checkIn = (c, cd) => call('POST', `/api/orgs/${c.org.id}/events/${c.event.id}/check-in`, { token: c.owner.token, body: { code: cd } });
const transfer = (holder, ticketId, to) => call('POST', `/api/tickets/${ticketId}/transfer`, { token: holder.token, body: { to_email: to } });
const refundOne = (c, orderId, ticketId) => call('POST', `/api/orgs/${c.org.id}/orders/${orderId}/refunds`, { token: c.owner.token, body: { ticket_ids: [ticketId] }, headers: { 'idempotency-key': randomUUID() } });
const getTicket = (user, ticketId) => call('GET', `/api/tickets/${ticketId}`, { token: user.token });
/** The ticket as an org owner sees it (owners see the current code). */
async function ownerView(c, orderId, ticketId) {
  const res = await call('GET', `/api/orders/${orderId}`, { token: c.owner.token });
  return res.body?.tickets?.find((t) => t.id === ticketId) || null;
}
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const brief = (r) => (r.status === 0 ? `no response (${r.text})` : `${r.status}${code(r) ? ' ' + code(r) : ''}`);
/**
 * Delays one side by a few ms so both orders of arrival get exercised: the
 * first by up to `a` ms or the second by up to `b` ms.
 */
function offsets(a = 3, b = 3) {
  const d = Math.floor(Math.random() * (a + b + 1)) - b;
  return [Math.max(0, d), Math.max(0, -d)];
}
const later = (ms, f) => async () => { if (ms) await sleep(ms); return f(); };

/** Checks that none of the codes admits. Returns the problems. */
async function noneAdmits(c, ticketId, codes, why) {
  const out = [];
  for (const cd of new Set(codes.filter(Boolean))) {
    const r = await checkIn(c, cd);
    if (r.status === 200) out.push(`ticket ${ticketId} is ${why} and its code ${cd} still admits: POST /api/orgs/${c.org.id}/events/${c.event.id}/check-in {"code":"${cd}"} -> 200`);
  }
  return out;
}

async function newOrg(owner) {
  owner.org = await createOrg(owner.token);
  const hook = await call('POST', `/api/orgs/${owner.org.id}/webhooks`, { token: owner.token, body: { url: 'http://gatehouse-receiver.invalid/hook', events: ['ticket.transferred'] } });
  return { org: owner.org, webhookId: hook.status === 201 ? hook.body.webhook.id : null };
}

/** Distinct ticket.transferred events the org's webhook was given. */
async function transferredEvents(owner, orgId, webhookId, expected) {
  if (!webhookId) return null;
  let seen = -1;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const attempts = await listAll(owner.token, `/api/orgs/${orgId}/webhooks/${webhookId}/deliveries`);
    seen = new Set(attempts.filter((a) => a.event_type === 'ticket.transferred').map((a) => a.event_id)).size;
    if (seen >= expected) break;
    await sleep(500);
  }
  await sleep(1500);
  const attempts = await listAll(owner.token, `/api/orgs/${orgId}/webhooks/${webhookId}/deliveries`);
  return new Set(attempts.filter((a) => a.event_type === 'ticket.transferred').map((a) => a.event_id)).size;
}

// T1: transfer racing a check-in with the old code.
async function t1Round(c, n) {
  const repro = [];
  const numbers = { tickets: 0, transfer_won: 0, checkin_won: 0, no_single_winner: 0, transfers_200: 0 };
  const b = await buy(c.buyer.token, c.event.id, c.tt.id, 4);
  await Promise.all(b.tickets.map(async (t, i) => {
    // Tickets 2 and 3 are passed on once first, so the race is on a second code.
    let holder = c.buyer;
    let oldCode = t.code;
    let base = 0;
    if (i >= 2) {
      const first = c.recips[(n + i + 5) % c.recips.length];
      const pre = await transfer(c.buyer, t.id, first.email);
      if (pre.status !== 200) { repro.push(`setup transfer of ticket ${t.id} -> ${brief(pre)} ${pre.text?.slice(0, 200)}`); return; }
      numbers.transfers_200++;
      holder = first;
      oldCode = (await ownerView(c, b.order.id, t.id))?.code;
      base = 1;
    }
    const to = c.recips[(n + i) % c.recips.length];
    const [dT, dC] = offsets();
    const [tr, ci] = await together([later(dT, () => transfer(holder, t.id, to.email)), later(dC, () => checkIn(c, oldCode))]);
    numbers.tickets++;
    if (tr.status === 200) numbers.transfers_200++;
    const transferWon = tr.status === 200 && ci.status === 404;
    const checkinWon = ci.status === 200 && tr.status === 409 && code(tr) === 'ticket_checked_in';
    const steps = `ticket ${t.id} (transferred ${base} time(s) before): holder ${holder.email} POST /api/tickets/${t.id}/transfer {"to_email":"${to.email}"} (sent after ${dT} ms) at the same moment as owner POST /api/orgs/${c.org.id}/events/${c.event.id}/check-in {"code":"${oldCode}"} (sent after ${dC} ms): transfer -> ${brief(tr)}, check-in -> ${brief(ci)}`;
    const now = await ownerView(c, b.order.id, t.id);
    const newCode = transferWon ? now?.code : undefined;
    if (tr.status === 200 && tr.body?.ticket?.code && tr.body.ticket.code === now?.code) repro.push(`${steps}; the transfer answer shows the old holder the new code`);
    if (transferWon) {
      numbers.transfer_won++;
      if (!now || now.status !== 'valid' || !same(now.holder_email, to.email) || now.transfer_count !== base + 1 || !newCode || newCode === oldCode || newCode === t.code) repro.push(`${steps}; transfer won but the ticket reads ${JSON.stringify(now)} (old code ${oldCode})`);
      const again = await checkIn(c, oldCode);
      if (again.status !== 404) repro.push(`${steps}; the old code then answers ${brief(again)} (expected 404)`);
      const asOld = await getTicket(holder, t.id);
      const asNew = await getTicket(to, t.id);
      if (asOld.status !== 404 || asNew.status !== 200 || asNew.body?.ticket?.code !== newCode) repro.push(`${steps}; GET /api/tickets/${t.id} as the old holder -> ${brief(asOld)} (expected 404), as the new holder -> ${brief(asNew)} with code ${asNew.body?.ticket?.code} (expected 200 with code ${newCode})`);
      const admit = await checkIn(c, newCode);
      const twice = await checkIn(c, newCode);
      if (admit.status !== 200 || twice.status !== 409) repro.push(`${steps}; the new code answers ${brief(admit)} then ${brief(twice)} (expected 200 then 409 already_checked_in)`);
      repro.push(...await noneAdmits(c, t.id, [t.code, oldCode, newCode], 'checked in'));
    } else if (checkinWon) {
      numbers.checkin_won++;
      if (!now || now.status !== 'checked_in' || !same(now.holder_email, holder.email) || now.transfer_count !== base || now.code !== oldCode) repro.push(`${steps}; check-in won but the ticket reads ${JSON.stringify(now)}`);
      const retry = await transfer(holder, t.id, to.email);
      if (retry.status !== 409 || code(retry) !== 'ticket_checked_in') repro.push(`${steps}; a later transfer answers ${brief(retry)} (expected 409 ticket_checked_in)`);
      const asNew = await getTicket(to, t.id);
      if (asNew.status !== 404) repro.push(`${steps}; GET /api/tickets/${t.id} as the would-be recipient -> ${brief(asNew)} (expected 404)`);
      repro.push(...await noneAdmits(c, t.id, [t.code, oldCode, now?.code], 'checked in'));
    } else {
      numbers.no_single_winner++;
      repro.push(`${steps}; not exactly one winner. Ticket now ${JSON.stringify(now)}`);
      if (now && now.status !== 'valid') repro.push(...await noneAdmits(c, t.id, [t.code, oldCode, now.code], now.status));
    }
  }));
  return { ok: !repro.length, numbers, repro };
}

// T2: transfer racing a refund.
async function t2Round(c, n) {
  const repro = [];
  const numbers = { tickets: 0, refund_first: 0, transfer_then_refund: 0, bad_outcome: 0, transfers_200: 0 };
  const orders = await Promise.all([2, 1, 1].map((q) => buy(c.buyer.token, c.event.id, c.tt.id, q)));
  const tickets = orders.flatMap((o) => o.tickets.map((t) => ({ t, b: o })));
  await Promise.all(tickets.map(async ({ t, b }, i) => {
    const to = c.recips[(n + i) % c.recips.length];
    const [dT, dR] = offsets(16, 2);
    const [tr, rf] = await together([later(dT, () => transfer(c.buyer, t.id, to.email)), later(dR, () => refundOne(c, b.order.id, t.id))]);
    numbers.tickets++;
    if (tr.status === 200) numbers.transfers_200++;
    const steps = `buyer POST /api/tickets/${t.id}/transfer {"to_email":"${to.email}"} (sent after ${dT} ms) at the same moment as owner POST /api/orgs/${c.org.id}/orders/${b.order.id}/refunds {"ticket_ids":["${t.id}"]} (sent after ${dR} ms): transfer -> ${brief(tr)}, refund -> ${brief(rf)}`;
    const refundFirst = rf.status === 201 && tr.status === 409 && code(tr) === 'ticket_void';
    const transferFirst = rf.status === 201 && tr.status === 200;
    const now = await ownerView(c, b.order.id, t.id);
    const newCode = transferFirst ? now?.code : undefined;
    if (refundFirst) {
      numbers.refund_first++;
      if (!now || now.status !== 'void' || !same(now.holder_email, c.buyer.email) || now.transfer_count !== 0 || now.code !== t.code) repro.push(`${steps}; refund first but the ticket reads ${JSON.stringify(now)} (old code ${t.code})`);
    } else if (transferFirst) {
      numbers.transfer_then_refund++;
      if (!now || now.status !== 'void' || !same(now.holder_email, to.email) || now.transfer_count !== 1 || !newCode || newCode === t.code) repro.push(`${steps}; transferred then refunded but the ticket reads ${JSON.stringify(now)} (old code ${t.code})`);
      const asNew = await getTicket(to, t.id);
      if (asNew.status !== 200 || asNew.body?.ticket?.status !== 'void') repro.push(`${steps}; GET /api/tickets/${t.id} as the new holder -> ${brief(asNew)} status ${asNew.body?.ticket?.status} (expected 200, void)`);
      const asBuyer = await getTicket(c.buyer, t.id);
      if (asBuyer.status !== 404) repro.push(`${steps}; GET /api/tickets/${t.id} as the old holder -> ${brief(asBuyer)} (expected 404)`);
    } else {
      numbers.bad_outcome++;
      repro.push(`${steps}; neither "void, transfer 409 ticket_void" nor "transferred, then refunded". Ticket now ${JSON.stringify(now)}`);
    }
    if (now && now.status !== 'valid') repro.push(...await noneAdmits(c, t.id, [t.code, newCode, now.code], now.status));
    else if (now) repro.push(`${steps}; the ticket is still ${now.status} after a refund that answered ${brief(rf)}`);
  }));
  const { entries } = await ledger(c.owner.token, c.org.id);
  numbers.refund_entries = 0;
  for (const b of orders) {
    const refunds = entries.filter((e) => e.order_id === b.order.id && e.type === 'refund');
    const sum = refunds.reduce((s, e) => s + e.amount_cents, 0);
    const detail = await call('GET', `/api/orders/${b.order.id}`, { token: c.owner.token });
    numbers.refund_entries += refunds.length;
    if (refunds.length !== b.tickets.length || sum !== b.order.total_cents || detail.body?.order?.status !== 'refunded') repro.push(`order ${b.order.id}: ${refunds.length} refund entries totalling ${sum} cents (expected ${b.tickets.length} totalling ${b.order.total_cents}), order status ${detail.body?.order?.status} (expected refunded)`);
  }
  return { ok: !repro.length, numbers, repro };
}

// T3 and T4: N transfers of one ticket at once, each to a different person.
function manyRound(count, earlier = 0) {
  return async (c, n) => {
    const repro = [];
    const b = await buy(c.buyer.token, c.event.id, c.tt.id, 1);
    const t = b.tickets[0];
    let holder = c.buyer;
    let made = 0;
    for (let k = 0; k < earlier; k++) {
      const next = c.recips[(n + k) % c.recips.length];
      const pre = await transfer(holder, t.id, next.email);
      if (pre.status !== 200) return { ok: false, numbers: { transfers_200: made }, repro: [`setup transfer ${k + 1} of ticket ${t.id} -> ${brief(pre)} ${pre.text?.slice(0, 200)}`] };
      made++;
      holder = next;
    }
    const startCode = earlier ? (await ownerView(c, b.order.id, t.id))?.code : t.code;
    const others = [...c.recips, c.spare, c.buyer].filter((u) => u !== holder);
    const targets = Array.from({ length: count }, (_, i) => others[(n + i) % others.length]);
    const res = await together(targets.map((to) => () => transfer(holder, t.id, to.email)));
    const wins = res.map((r, i) => ({ r, to: targets[i] })).filter((x) => x.r.status === 200);
    const lost = res.filter((r) => r.status === 404).length;
    const steps = `ticket ${t.id} (transferred ${earlier} time(s) before): ${count} x holder ${holder.email} POST /api/tickets/${t.id}/transfer at once, each to a different to_email: ${JSON.stringify(tally(res))}`;
    if (wins.length !== 1 || lost !== count - 1) repro.push(`${steps} (expected one 200 and ${count - 1} x 404)`);
    const now = await ownerView(c, b.order.id, t.id);
    const codes = [t.code, startCode, now?.code, ...wins.map((w) => w.r.body?.ticket?.code)];
    if (wins.length === 1) {
      const w = wins[0];
      const newCode = now?.code;
      if (w.r.body?.ticket?.code && w.r.body.ticket.code === newCode) repro.push(`${steps}; the transfer answer shows the old holder the new code`);
      if (!now || now.status !== 'valid' || !same(now.holder_email, w.to.email) || now.transfer_count !== earlier + 1 || !newCode || newCode === t.code || newCode === startCode) repro.push(`${steps}; the winner sent it to ${w.to.email} but the ticket reads ${JSON.stringify(now)} (old code ${startCode})`);
      const views = await Promise.all(targets.map((u) => getTicket(u, t.id)));
      const seeing = targets.filter((u, i) => views[i].status === 200).map((u) => u.email);
      if (seeing.length !== 1 || !same(seeing[0], w.to.email)) repro.push(`${steps}; GET /api/tickets/${t.id} answers 200 for ${JSON.stringify(seeing)} (expected only ${w.to.email})`);
      const seen = views.find((v) => v.status === 200)?.body?.ticket?.code;
      if (seen !== newCode) repro.push(`${steps}; the new holder reads code ${seen}, the owner reads ${newCode}`);
      const asOld = await getTicket(holder, t.id);
      if (asOld.status !== 404) repro.push(`${steps}; GET /api/tickets/${t.id} as the old holder -> ${brief(asOld)} (expected 404)`);
      const old = await checkIn(c, startCode);
      if (old.status !== 404) repro.push(`${steps}; the old code answers ${brief(old)} (expected 404)`);
      if (earlier === 2) {
        const fourth = await transfer(w.to, t.id, others.find((u) => u !== w.to).email);
        if (fourth.status !== 409 || code(fourth) !== 'transfer_limit_reached') repro.push(`${steps}; a fourth transfer by the new holder -> ${brief(fourth)} (expected 409 transfer_limit_reached)`);
        const still = await ownerView(c, b.order.id, t.id);
        if (still?.code !== newCode || still?.transfer_count !== 3) repro.push(`${steps}; after the refused fourth transfer the ticket reads ${JSON.stringify(still)}`);
      }
      const admit = await checkIn(c, newCode);
      if (admit.status !== 200) repro.push(`${steps}; the winner's new code answers ${brief(admit)} (expected 200)`);
      repro.push(...await noneAdmits(c, t.id, codes, 'checked in'));
    } else {
      repro.push(`ticket now ${JSON.stringify(now)}`);
    }
    return { ok: !repro.length, numbers: { transfers_200: made + wins.length, won_200: wins.length, lost_404: lost, other: count - wins.length - lost }, repro };
  };
}

// T5: a chain of three transfers of each ticket while the event is cancelled.
async function t5Round(c) {
  const repro = [];
  const { event, ticketTypes: [tt] } = await setupEvent(c.owner, [{ quantity: 20, price_cents: 2500 }]);
  const ctx = { ...c, event, tt };
  const orders = await Promise.all(c.buyers.map((u) => buy(u.token, event.id, tt.id, 3)));
  const chains = orders.flatMap((o, k) => o.tickets.map((t) => ({ t, orderId: o.order.id, holders: [c.buyers[k], ...c.chain], steps: [], codes: [t.code] })));
  const cancelAfter = Math.floor(Math.random() * 70);
  let cancel;
  await Promise.all([
    (async () => { await sleep(cancelAfter); cancel = await call('POST', `/api/orgs/${c.org.id}/events/${event.id}/cancel`, { token: c.owner.token, timeoutMs: 60000 }); })(),
    ...chains.map(async (ch) => {
      for (let i = 0; i < 3; i++) {
        const r = await transfer(ch.holders[i], ch.t.id, ch.holders[i + 1].email);
        ch.steps.push(r);
        if (r.status !== 200) continue;
        // The code this transfer issued, as its new holder reads it.
        const v = await getTicket(ch.holders[i + 1], ch.t.id);
        ch.codes.push(v.body?.ticket?.code || null);
      }
    }),
  ]);
  const numbers = { tickets: chains.length, cancel_after_ms: cancelAfter, cancel_ms: Math.round(cancel.ms), transfers_200: 0, transfers_refused: 0, full_chains: 0, late_200: 0, void_tickets: 0 };
  if (cancel.status !== 200) repro.push(`owner POST /api/orgs/${c.org.id}/events/${event.id}/cancel -> ${brief(cancel)} ${cancel.text?.slice(0, 200)}`);
  for (const ch of chains) {
    const done = ch.steps.filter((r) => r.status === 200);
    numbers.transfers_200 += done.length;
    numbers.transfers_refused += 3 - done.length;
    if (done.length === 3) numbers.full_chains++;
    const line = `ticket ${ch.t.id}: three transfers in a row (each by the holder of the moment, POST /api/tickets/${ch.t.id}/transfer) while the owner cancels event ${event.id} ${cancelAfter} ms after the first: transfers -> ${ch.steps.map(brief).join(', ')}; cancel -> ${brief(cancel)}`;
    // A 200 may not follow a refusal, and nothing may be transferred once the cancel has answered.
    const firstBad = ch.steps.findIndex((r) => r.status !== 200);
    if (firstBad !== -1 && ch.steps.slice(firstBad).some((r) => r.status === 200)) repro.push(`${line}; a transfer answered 200 after an earlier one in the chain was refused`);
    const late = ch.steps.filter((r) => r.status === 200 && r.startedAt > cancel.endedAt + 5);
    if (late.length) { numbers.late_200 += late.length; repro.push(`${line}; ${late.length} transfer(s) answered 200 though sent after the cancel had answered`); }
    for (const r of ch.steps) if (r.status !== 200 && !((r.status === 409 && ['ticket_void', 'transfer_closed', 'event_cancelled'].includes(code(r))) || r.status === 404)) repro.push(`${line}; unexpected refusal ${brief(r)} ${r.text?.slice(0, 200)}`);
    const expectHolder = ch.holders[done.length];
    const lastCode = ch.codes[ch.codes.length - 1];
    if (ch.codes.includes(null) || new Set(ch.codes).size !== ch.codes.length) repro.push(`${line}; the codes read by each holder in turn were ${JSON.stringify(ch.codes)} (expected a new code after every transfer)`);
    const now = await ownerView(ctx, ch.orderId, ch.t.id);
    if (now?.status === 'void') numbers.void_tickets++;
    if (!now || now.status !== 'void' || !same(now.holder_email, expectHolder.email) || now.transfer_count !== done.length || now.code !== lastCode) repro.push(`${line}; after the cancel the ticket reads ${JSON.stringify(now)} (expected void, holder ${expectHolder.email}, transfer_count ${done.length}, code ${lastCode})`);
    repro.push(...await noneAdmits(ctx, ch.t.id, [...ch.codes, now?.code], now?.status || 'unreadable'));
    const view = await getTicket(expectHolder, ch.t.id);
    if (view.status !== 200 || view.body?.ticket?.status !== 'void') repro.push(`${line}; GET /api/tickets/${ch.t.id} as the last holder -> ${brief(view)} status ${view.body?.ticket?.status} (expected 200, void)`);
    const after = await transfer(expectHolder, ch.t.id, c.spare.email);
    if (after.status !== 409) repro.push(`${line}; a transfer after the cancel -> ${brief(after)} (expected 409 ticket_void or transfer_closed)`);
  }
  const { entries } = await ledger(c.owner.token, c.org.id);
  for (const o of orders) {
    const mine = entries.filter((e) => e.order_id === o.order.id);
    const paid = mine.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount_cents, 0);
    const back = mine.filter((e) => e.type === 'refund').reduce((s, e) => s + e.amount_cents, 0);
    const detail = await call('GET', `/api/orders/${o.order.id}`, { token: c.owner.token });
    if (paid !== o.order.total_cents || back !== paid || detail.body?.order?.status !== 'refunded') repro.push(`order ${o.order.id} of cancelled event ${event.id}: payments ${paid}, refunds ${back} cents, status ${detail.body?.order?.status} (expected ${o.order.total_cents}, ${o.order.total_cents}, refunded)`);
  }
  return { ok: !repro.length, numbers, repro };
}

// Background traffic on another org: each loop either lists a recipient's
// tickets, reads the public event, or buys a ticket, transfers it and checks it
// in with its new code. Anything but the expected answer is counted.
async function startBackground(n, users) {
  const bgOwner = users.bgOwner;
  const side = await setupEvent(bgOwner, [{ quantity: 1000000, price_cents: 1000 }]);
  const c = { owner: bgOwner, org: side.org, event: side.event };
  const stats = { loops: n, requests: 0, cycles_ok: 0, unexpected: 0, examples: [] };
  const note = (line) => { stats.unexpected++; if (stats.examples.length < 5) stats.examples.push(line); };
  let stop = false;
  const loops = Array.from({ length: n }, (_, i) => (async () => {
    const to = users.recips[i % users.recips.length];
    while (!stop) {
      try {
        if (i % 3 === 0) {
          const r = await call('GET', '/api/me/tickets', { token: to.token });
          stats.requests++;
          if (r.status !== 200) note(show(r));
        } else if (i % 3 === 1) {
          const r = await call('GET', `/api/events/${side.event.id}`);
          stats.requests++;
          if (r.status !== 200) note(show(r));
        } else {
          const b = await buy(users.bgBuyer.token, side.event.id, side.ticketTypes[0].id, 1);
          const t = b.tickets[0];
          const tr = await transfer(users.bgBuyer, t.id, to.email);
          const now = await ownerView(c, b.order.id, t.id);
          const ci = await checkIn(c, now?.code);
          stats.requests += 5;
          if (tr.status !== 200 || ci.status !== 200 || now?.code === t.code) note(`background buy, transfer, check-in of ticket ${t.id}: transfer -> ${brief(tr)}, check-in with the new code -> ${brief(ci)}`);
          else stats.cycles_ok++;
        }
      } catch (err) {
        note(String(err.message || err).slice(0, 300));
        if (/-> (0|5\d\d) /.test(String(err.message))) incidents.push({ at: new Date().toISOString(), line: String(err.message).slice(0, 300), ms: null });
      }
    }
  })());
  return async () => { stop = true; await Promise.all(loops); return stats; };
}

const SCENARIOS = [
  { id: 'T1', name: 'transfer vs check-in with the old code', round: t1Round, event: true },
  { id: 'T2', name: 'transfer vs refund', round: t2Round, event: true },
  { id: 'T3', name: '2 transfers of one ticket at once', round: manyRound(2), event: true },
  { id: 'T4', name: '10 transfers of one ticket at once', round: manyRound(10), event: true },
  { id: 'T5', name: 'chain of three transfers while the event is cancelled', round: t5Round, event: false },
  { id: 'T6', name: '10 transfers at once of a ticket already transferred twice (extra)', round: manyRound(10, 2), event: true },
];

console.log(`target ${BASE_URL}, ${ROUNDS} rounds each`);
const [owner, buyer, buyer2, spare, bgOwner, bgBuyer, ...rest] = await registerUsers(19);
const recips = rest.slice(0, 10);
const chain = rest.slice(10, 13);
const BG = Number(process.env.BG || 0);
const stopBackground = BG ? await startBackground(BG, { bgOwner, bgBuyer, recips }) : null;
if (BG) console.log(`background: ${BG} loops running`);
const results = [];
for (const s of SCENARIOS) {
  if (want.length && !want.includes(s.id)) continue;
  const { org, webhookId } = await newOrg(owner);
  const c = { owner, buyer, buyers: [buyer, buyer2], spare, recips, chain, org };
  if (s.event) {
    const made = await setupEvent(owner, [{ quantity: 500, price_cents: 2500 }]);
    c.event = made.event;
    c.tt = made.ticketTypes[0];
  }
  const rounds = [];
  for (let n = 1; n <= ROUNDS; n++) {
    let r;
    try { r = await s.round(c, n); } catch (err) { r = { ok: false, numbers: {}, repro: [`round ${n} threw: ${err.stack || err}`] }; }
    // Ticket codes (32 base64url characters) never reach the output or the report.
    r.repro = r.repro.map(redactCodes);
    rounds.push(r);
    console.log(`${s.id} round ${n}/${ROUNDS}: ${r.ok ? 'ok' : 'BAD'} ${JSON.stringify(r.numbers)}`);
    for (const line of r.repro) console.log(`  ${line}`);
  }
  const expected = rounds.reduce((sum, r) => sum + (r.numbers.transfers_200 || 0), 0);
  const events = await transferredEvents(owner, org.id, webhookId, expected);
  const eventsOk = events === null || events === expected;
  console.log(`${s.id} ticket.transferred events: ${events === null ? 'not checked (webhook not registered)' : events} for ${expected} transfers that answered 200${eventsOk ? '' : '  BAD'}`);
  results.push({ id: s.id, name: s.name, org_id: org.id, status: rounds.every((r) => r.ok) && eventsOk ? 'pass' : 'fail', bad_rounds: rounds.filter((r) => !r.ok).length, transfers_200: expected, transferred_events: events, rounds });
}
const background = stopBackground ? await stopBackground() : null;
if (background) console.log(`background: ${JSON.stringify(background)}`);
const out = { base_url: BASE_URL, rounds: ROUNDS, finished_at: new Date().toISOString(), results, incidents, background };
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
console.log(`5xx or no-response answers: ${incidents.length}`);
for (const i of incidents) console.log(`  ${i.at} ${i.line} (${i.ms} ms)`);
console.log(`RESULT ${JSON.stringify(results.map((r) => ({ id: r.id, status: r.status, bad_rounds: r.bad_rounds })))}`);
process.exit(results.some((r) => r.status === 'fail') || background?.unexpected ? 1 : 0);
