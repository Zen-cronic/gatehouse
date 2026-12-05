// A published event with a line of orders on it: `clients` loops that keep
// sending order requests until `stop()` is called. Each order takes its turn
// in the event's queue and a shared lock on the event row, whatever its
// answer (201 while units remain, then 409 sold_out; a 404 only once the
// test has said, with `expectCancellation()`, that it is about to cancel the
// event). `created()` is the number of orders that got a unit, which a test
// compares with the stock to know the line reached the event (it can be
// more than the stock: a hold that lapses frees its unit for another order). `finished()` is the
// number of order requests answered so far; a test counts how many were
// answered while another request was in flight, which says how long that
// request waited in terms of the line and not of the clock.
import { brief } from './api.mjs';
import { createOrder, registerUser, setupPublishedEvent } from './fixtures.mjs';

export async function eventWithLineOfOrders({ clients = 40, quantity = 5 } = {}) {
  const w = await setupPublishedEvent({ quantity });
  const items = [{ ticket_type_id: w.ticketType.id, quantity: 1 }];
  const buyers = [];
  for (let n = 0; n < 8; n += 1) buyers.push(await registerUser());
  let stopped = false;
  let done = 0;
  let made = 0;
  let cancelling = false;
  const unexpected = [];
  const loops = Array.from({ length: clients }, async (_, n) => {
    while (!stopped) {
      const res = await createOrder(buyers[n % buyers.length].token, w.event.id, items);
      done += 1;
      const code = res.body?.error?.code;
      if (res.status === 201) made += 1;
      // 404: the event was cancelled, which only a test that cancels it expects.
      const expected = res.status === 201 || (res.status === 404 && cancelling) || (res.status === 409 && code === 'sold_out');
      if (!expected) unexpected.push(brief(res));
    }
  });
  return {
    ...w,
    clients,
    quantity,
    finished: () => done,
    created: () => made,
    expectCancellation: () => {
      cancelling = true;
    },
    unexpected,
    stop: async () => {
      stopped = true;
      await Promise.all(loops);
    },
  };
}

// Sends one request and reports how many orders of the line were answered while it was in flight.
export async function whileOrdersRun(line, request) {
  const before = line.finished();
  const res = await request();
  return { res, overtaken: line.finished() - before };
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
