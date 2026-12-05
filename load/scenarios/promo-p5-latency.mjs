// L-P5: order creation with a promo code at 50 concurrent clients, each its own
// user, for DURATION_S seconds (default 30); then the same without a code as a
// comparison. Each iteration: POST order (1 unit) then POST cancel, so the user
// can use the code again (the cancel releases the redemption). Only the POST
// /orders calls are timed.
// Thresholds (fixed before the run): p95 of POST /orders with promo_code < 500 ms,
// error rate 0 (any order answer other than 201 or any cancel other than 200),
// no 5xx. Read back: redemptions is 0 once every order is cancelled.
//   BASE_URL=http://localhost:8192 DURATION_S=30 node load/scenarios/promo-p5-latency.mjs
import { finish, percentile, registerUsers, requireRoutes, setupEvent, show, tally } from '../lib.mjs';
import { cancelOrder, createPromo, promoOrder, readOrder, readPromo } from './promo-lib.mjs';

const ID = 'L-P5';
const CLIENTS = Number(process.env.CLIENTS || 50);
const DURATION_S = Number(process.env.DURATION_S || 30);
const ZERO = '00000000-0000-4000-8000-000000000000';
await requireRoutes(ID, [['POST', `/api/orgs/${ZERO}/events/${ZERO}/promo-codes`]]);

const [owner] = await registerUsers(1);
const users = await registerUsers(CLIENTS, 16);
const { org, event, ticketTypes: [tt] } = await setupEvent(owner, [{ quantity: 1000000, price_cents: 2500 }]);
const promo = await createPromo(owner.token, org.id, event.id, { discount_type: 'percent', discount_value: 20 });
const items = [{ ticket_type_id: tt.id, quantity: 1 }];

async function phase(withCode) {
  const orderRes = [];
  const cancelRes = [];
  const deadline = Date.now() + DURATION_S * 1000;
  const started = Date.now();
  await Promise.all(users.map(async (u) => {
    while (Date.now() < deadline) {
      const o = await promoOrder(u.token, event.id, items, withCode ? promo.code : undefined);
      orderRes.push(o);
      if (o.status === 201) {
        const c = await cancelOrder(u.token, o.body.order.id);
        // A cancel sent after expires_at must answer 409 invalid_order_state (spec): not an error.
        // Under load a cancel sent before expires_at can still reach the server after it,
        // so a 409 is classified by reading the order back: expired means spec-called-for.
        c.lapsed = c.startedAt >= Date.parse(o.body.order.expires_at);
        if (c.status === 409) c.lapsed = c.lapsed || (await readOrder(u.token, o.body.order.id)).status === 'expired';
        cancelRes.push(c);
      }
    }
  }));
  const wall = (Date.now() - started) / 1000;
  const ms = orderRes.filter((r) => r.status !== 0).map((r) => r.ms);
  const errors = orderRes.filter((r) => r.status !== 201).length + cancelRes.filter((r) => r.status !== 200 && !(r.lapsed && r.status === 409)).length;
  const lapsedCancels = cancelRes.filter((r) => r.lapsed).length;
  return {
    orders: orderRes.length, wall_s: Math.round(wall * 10) / 10, orders_per_s: Math.round(orderRes.length / wall),
    total_req_per_s: Math.round((orderRes.length + cancelRes.length) / wall),
    p50: percentile(ms, 50), p95: percentile(ms, 95), p99: percentile(ms, 99), max: Math.round(Math.max(...ms)),
    order_answers: tally(orderRes), cancel_answers: tally(cancelRes), cancels_409_on_expired_orders: lapsedCancels, errors,
    error_rate: Math.round((errors / (orderRes.length + cancelRes.length)) * 1e4) / 1e4,
    example_error: [...orderRes.filter((r) => r.status !== 201), ...cancelRes.filter((r) => r.status !== 200 && !(r.lapsed && r.status === 409))].slice(0, 1).map((r) => show(r))[0],
  };
}

// REVERSE=1 runs the no-code comparison first, to rule out an order effect.
let withCode, withoutCode, after;
if (process.env.REVERSE) {
  withoutCode = await phase(false);
  withCode = await phase(true);
  after = await readPromo(owner.token, org.id, event.id, promo.id);
} else {
  withCode = await phase(true);
  after = await readPromo(owner.token, org.id, event.id, promo.id);
  withoutCode = await phase(false);
}
console.log(`with code: ${JSON.stringify(withCode)}`);
console.log(`without code: ${JSON.stringify(withoutCode)}`);
const repro = [];
if (withCode.p95 >= 500) repro.push(`p95 with promo_code ${withCode.p95} ms >= 500 ms`);
if (withCode.errors) repro.push(`${withCode.errors} errors with code: ${withCode.example_error}`);
if (after?.redemptions !== 0) repro.push(`after every order was cancelled redemptions reads ${after?.redemptions}, expected 0`);
finish({ id: ID, status: repro.length ? 'fail' : 'pass', numbers: { clients: CLIENTS, duration_s: DURATION_S, with_code: withCode, without_code: withoutCode, redemptions_after: after?.redemptions }, repro: repro.length ? repro : undefined });
