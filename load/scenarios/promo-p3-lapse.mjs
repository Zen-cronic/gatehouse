// L-P3: holds lapsing while new orders use the code. Needs ORDER_HOLD_SECONDS=3.
// 1. N=5 users fill a code (max_redemptions 5) with pending orders.
// 2. From then until 1.5 s after the last hold's expires_at, 15 other users keep
//    ordering with the code in waves (a user stops once it has an order), while
//    a sampler reads redemptions through the promo list route every ~100 ms.
// 3. All the new orders are cancelled; one of the first users, whose own order
//    lapsed, sends 2 orders with the code at once (different keys).
// Pass: no sample of redemptions is above 5; no wave order is accepted before
// the first hold's expires_at; exactly 5 wave orders are accepted in total;
// every wave answer is 201 or 409 promo_code_exhausted; the lapsed user gets
// exactly one 201 and one 409 promo_code_already_used; the lapsed orders read
// back as expired; redemptions ends at 1.
//   BASE_URL=http://localhost:8192 ROUNDS=10 node load/scenarios/promo-p3-lapse.mjs
import { holdSeconds, registerUsers, requireRoutes, runRounds, setupEvent, show, sleep, tally, together } from '../lib.mjs';
import { cancelOrder, createPromo, is409, promoOrder, readOrder, readPromo } from './promo-lib.mjs';

const ID = 'L-P3';
const N = 5;
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/promo-codes`]]);

const [owner] = await registerUsers(1);
const holders = await registerUsers(N, N);
const others = await registerUsers(15, 15);

await runRounds(ID, async () => {
  const repro = [];
  const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 500, price_cents: 3500 }]);
  const promo = await createPromo(owner.token, org.id, event.id, { max_redemptions: N });
  const items = [{ ticket_type_id: tt.id, quantity: 1 }];
  const holds = await together(holders.map((h) => () => promoOrder(h.token, event.id, items, promo.code)));
  if (holds.some((r) => r.status !== 201)) return { ok: false, repro: [`filling holds: ${JSON.stringify(tally(holds))}`] };
  const hold = holdSeconds(holds[0].body.order);
  if (hold === null || hold > 5) return { skip: `the stack hold is ${hold} s; start it with ORDER_HOLD_SECONDS=3` };
  const firstExpiry = Math.min(...holds.map((r) => Date.parse(r.body.order.expires_at)));
  const lastExpiry = Math.max(...holds.map((r) => Date.parse(r.body.order.expires_at)));
  const stopAt = lastExpiry + 1500;

  const samples = [];
  const sampler = (async () => {
    while (Date.now() < stopAt) {
      const p = await readPromo(owner.token, org.id, event.id, promo.id);
      samples.push({ t: Date.now() - firstExpiry, v: p?.redemptions });
      await sleep(100);
    }
  })();
  const waveRes = [];
  const won = new Map();
  let waves = 0;
  while (Date.now() < stopAt) {
    const pending = others.map((u, i) => ({ u, i })).filter((x) => !won.has(x.i));
    if (!pending.length) break;
    waves++;
    const rs = await together(pending.map((x) => () => promoOrder(x.u.token, event.id, items, promo.code)));
    rs.forEach((r, k) => { waveRes.push(r); if (r.status === 201) won.set(pending[k].i, r); });
    await sleep(50);
  }
  await sampler;

  const wins = [...won.values()];
  // Server timestamps are whole seconds, so created_at alone cannot order a wave
  // order against a hold's expires_at. A wave 201 whose response arrived (client
  // clock, same host) before the first hold's stated expires_at was certainly
  // accepted while all N holds were live.
  const early = wins.filter((r) => r.endedAt < firstExpiry);
  const earlyByCreatedAt = wins.filter((r) => Date.parse(r.body.order.created_at) < firstExpiry).length;
  // How much shorter than ORDER_HOLD_SECONDS the holds were, from the client's send time.
  // Measured against the configured hold (ORDER_HOLD_SECONDS, 3 on this stack), not against
  // `expires_at - created_at`: both are whole seconds and `expires_at` is rounded up, so that
  // difference can read one second more than the configured hold.
  const configuredHold = Number(process.env.ORDER_HOLD_SECONDS || 3);
  const shortfallMs = Math.max(...holds.map((r) => r.startedAt + configuredHold * 1000 - Date.parse(r.body.order.expires_at)));
  const firstWinMs = wins.length ? Math.min(...wins.map((r) => r.endedAt)) - firstExpiry : null;
  const odd = waveRes.filter((r) => !(r.status === 201 || is409(r, 'promo_code_exhausted')));
  const maxSample = Math.max(...samples.map((s) => s.v ?? -1));
  if (maxSample > N) repro.push(`redemptions sampled above ${N}: ${JSON.stringify(samples.filter((s) => s.v > N).slice(0, 5))}`);
  if (early.length) repro.push(`${early.length} wave orders answered 201 before the first hold's expires_at ${new Date(firstExpiry).toISOString()} (client receive times ${early.map((r) => new Date(r.endedAt).toISOString()).join(', ')})`);
  if (wins.length !== N) repro.push(`${wins.length} wave orders accepted in total, expected ${N}; wave answers ${JSON.stringify(tally(waveRes))}`);
  if (odd.length) repro.push(`unexpected wave answer: ${show(odd[0])}`);
  const lapsed = await Promise.all(holds.map((r, i) => readOrder(holders[i].token, r.body.order.id)));
  if (lapsed.some((o) => o.status !== 'expired')) repro.push(`lapsed holds read back as ${JSON.stringify(lapsed.map((o) => o.status))}`);

  // Free the code again, then the first holder (own order lapsed) reuses it twice at once.
  const cancels = await together(wins.map((r) => () => {
    const i = [...won.entries()].find(([, v]) => v === r)[0];
    return cancelOrder(others[i].token, r.body.order.id);
  }));
  const again = await together([0, 1].map(() => () => promoOrder(holders[0].token, event.id, items, promo.code)));
  const end = await readPromo(owner.token, org.id, event.id, promo.id);
  const againOk = again.filter((r) => r.status === 201).length === 1 && again.filter((r) => is409(r, 'promo_code_already_used')).length === 1;
  if (!againOk) repro.push(`user whose order lapsed sends 2 x POST /api/events/${event.id}/orders with "promo_code":"${promo.code}" at once: ${JSON.stringify(tally(again))} (cancels of wave orders: ${JSON.stringify(tally(cancels))})`);
  if (end?.redemptions !== 1) repro.push(`redemptions at the end reads ${end?.redemptions}, expected 1`);
  return {
    ok: !repro.length,
    numbers: { early_by_created_at_whole_seconds: earlyByCreatedAt, hold_shortfall_ms: Math.round(shortfallMs), first_wave_win_ms_after_expiry: firstWinMs, waves, wave_answers: tally(waveRes), wave_wins: wins.length, max_sample: maxSample, samples: samples.length, reuse: tally(again), end_redemptions: end?.redemptions },
    repro,
  };
});
