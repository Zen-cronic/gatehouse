// Regression (review of the promo landing): two things that happen at the
// instant a hold lapses. Needs a stack started with ORDER_HOLD_SECONDS
// between 1 and 5.
//
//   1. A payment that passes its hold check just before the hold ends and
//      commits just after, while the maximum is lowered: the maximum must
//      never end below the redemptions.
//   2. A code whose window ends at the moment its only place is freed: there
//      is no instant at which the code is both in its window and free, so no
//      order may be accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerUser } from '../helpers/fixtures.mjs';
import {
  brief, buy, getOrder, mustOrder, mustPromo, order, patchPromo, pay, pricedEvent, readPromo, together,
} from '../helpers/pricing.mjs';

const hold = Number(process.env.ORDER_HOLD_SECONDS);
const skip = !(hold >= 1 && hold <= 5) && 'needs ORDER_HOLD_SECONDS between 1 and 5';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (time) => sleep(Math.max(0, time - Date.now()));
const line = (w) => [{ ticket_type_id: w.types[0].id, quantity: 1 }];

/**
 * How far the server's clock is ahead of this one, in ms: an order is read
 * every few ms around its `expires_at` until it shows as expired.
 */
async function serverClockOffset() {
  const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 100 }] });
  const o = await mustOrder(w.buyer.token, w.event.id, line(w));
  const end = Date.parse(o.body.order.expires_at);
  await at(end - 400);
  for (;;) {
    const sent = Date.now();
    const read = await getOrder(w.buyer.token, o.body.order.id);
    if (read.body.order.status === 'expired') return end - sent;
    if (Date.now() > end + 2000) return 0;
    await sleep(2);
  }
}

test('lowering the maximum while a payment crosses the end of its hold never leaves it below the redemptions', { skip }, async () => {
  const offset = await serverClockOffset();
  const WORLDS = 24;
  for (let round = 0; round < 3; round++) {
    const worlds = await together(WORLDS, async () => {
      const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 100 }] });
      const p = await mustPromo(w.owner.token, w, { max_redemptions: 2 });
      await buy(w.buyer.token, w.event.id, line(w), { promo: p.code });
      const second = await registerUser();
      return { w, p, second };
    });
    // The pending orders are made together so that their holds end together.
    const pending = await together(WORLDS, (i) => mustOrder(worlds[i].second.token, worlds[i].w.event.id, line(worlds[i].w), { promo: worlds[i].p.code }));
    await together(WORLDS, async (i) => {
      const { w, p, second } = worlds[i];
      const end = Date.parse(pending[i].body.order.expires_at) - offset;
      // Payments are spread over the 30 ms before the hold ends; the edits follow each by a few ms.
      const payAt = end - 30 + i * 1.25;
      const [paid, ...edits] = await Promise.all([
        at(payAt).then(() => pay(second.token, pending[i].body.order.id)),
        ...[1, 3, 6, 10].map((ms) => at(payAt + ms).then(() => patchPromo(w.owner.token, w, p.id, { max_redemptions: 1 }))),
      ]);
      assert.ok(paid.status === 200 || paid.status === 409, brief(paid));
      for (const r of edits) assert.ok(r.status === 200 || r.status === 409, brief(r));
      const after = await readPromo(w.owner.token, w, p.id);
      assert.ok(
        after.redemptions <= after.max_redemptions,
        `round ${round}, world ${i}: redemptions ${after.redemptions} above max ${after.max_redemptions} (pay ${paid.status}, edits ${edits.map((r) => r.status)})`,
      );
    });
  }
});

test('a code whose window ends when its only place is freed is never usable at that moment', { skip }, async () => {
  const offset = await serverClockOffset();
  const users = await together(60, () => registerUser());
  const seen = {};
  for (let round = 0; round < 4; round++) {
    const w = await pricedEvent({ types: [{ price_cents: 2000, quantity: 1000 }] });
    const p = await mustPromo(w.owner.token, w, { max_redemptions: 1 });
    const holder = await mustOrder(w.buyer.token, w.event.id, line(w), { promo: p.code });
    const edited = await patchPromo(w.owner.token, w, p.id, { ends_at: holder.body.order.expires_at });
    assert.equal(edited.status, 200, brief(edited));
    const end = Date.parse(holder.body.order.expires_at) - offset;
    // 60 buyers, half a ms apart, across the moment the hold and the window end.
    const answers = await together(60, (i) => at(end - 15 + i * 0.5).then(() => order(users[i].token, w.event.id, line(w), { promo: p.code })));
    for (const r of answers) {
      const key = r.status === 201 ? '201' : `${r.status} ${r.body?.error?.code}`;
      seen[key] = (seen[key] ?? 0) + 1;
      assert.ok(
        (r.status === 409 && r.body?.error?.code === 'promo_code_exhausted') || (r.status === 400 && r.body?.error?.code === 'invalid_promo_code'),
        `round ${round}: ${brief(r)}; so far ${JSON.stringify(seen)}`,
      );
    }
  }
});
