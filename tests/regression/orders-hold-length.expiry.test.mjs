// Regression (D29): a hold lasts at least ORDER_HOLD_SECONDS. expires_at is a
// whole second (D3), so it is rounded up, never down: a payment sent just
// before the configured time is up always finds the hold alive.
// The boundary is read on the server's clock, not the client's: the offset
// between the two is bounded from the moment the `Date` header's second ticks
// over, and the wait before paying is timed from the expires_at the API
// answered. The rounding is asserted exactly, with no timing involved; the
// payment goes out a full second before the answered expiry, a margin that
// request latency under a busy suite does not use up.
// Waits for real time: runs only when ORDER_HOLD_SECONDS is 1..5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_URL, brief } from '../helpers/api.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createOrder, payOrder, registerUser, setupPublishedEvent } from '../helpers/fixtures.mjs';

const HOLD = Number(process.env.ORDER_HOLD_SECONDS);
const skip = HOLD >= 1 && HOLD <= 5 ? false : 'set ORDER_HOLD_SECONDS to 1..5 to run expiry tests';
const PAY_MARGIN_MS = 1000;

// Bounds on (server clock - client clock), in ms. The `Date` header shows
// whole seconds; when it moves to a new second, the server's clock was exactly
// on that second at some client moment between sending and receiving.
async function serverClockOffset() {
  let previous = null;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const before = Date.now();
    const res = await fetch(`${BASE_URL}/api/health`);
    await res.arrayBuffer();
    const after = Date.now();
    const second = Date.parse(res.headers.get('date'));
    if (previous !== null && second !== previous) return { min: second - after, max: second - before };
    previous = second;
  }
  throw new Error('the Date header did not change second within 5 s');
}

test('D29: expires_at is rounded up and a payment a second before it succeeds, whenever in the second the order was made', { skip }, async () => {
  const w = await setupPublishedEvent({ quantity: 20 });
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const buyers = await Promise.all(Array.from({ length: 10 }, () => registerUser()));
  const offset = await serverClockOffset();
  const results = await Promise.all(
    buyers.map(async (buyer, n) => {
      // Spread the orders over a second so they start at different fractions of it.
      await sleep(n * 100);
      const sent = Date.now();
      const order = await createOrder(buyer.token, w.event.id, items);
      const answered = Date.now();
      assert.equal(order.status, 201, brief(order));
      const shown = order.body.order.expires_at;
      const expiresAt = Date.parse(shown);
      assert.equal(expiresAt % 1000, 0, `expires_at is a whole second: ${shown}`);
      // The hold began no earlier than the server's clock when the request was sent...
      const earliestStart = sent + offset.min;
      assert.ok(
        expiresAt >= earliestStart + HOLD * 1000,
        `expires_at ${shown} is rounded up: at least ${HOLD} s after ${new Date(earliestStart).toISOString()}`,
      );
      // ...and no later than the server's clock when the answer arrived.
      const latestStart = answered + offset.max;
      assert.ok(
        expiresAt < latestStart + HOLD * 1000 + 1000,
        `expires_at ${shown} is less than a second past ${HOLD} s after ${new Date(latestStart).toISOString()}`,
      );
      // Pay the margin before expires_at on the server's clock, taking the offset at its largest.
      await sleep(expiresAt - offset.max - PAY_MARGIN_MS - Date.now());
      return payOrder(buyer.token, order.body.order.id);
    }),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    buyers.map(() => 200),
    results.map((r) => brief(r)).join('\n'),
  );
});
