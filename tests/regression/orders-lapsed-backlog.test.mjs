// Regression: a backlog of lapsed holds must not slow order creation, and
// the sweeper must clear it quickly.
//
// What went wrong: orders that are created and never paid all lapse together
// when their hold ends. The sweeper expired them one transaction at a time
// (about 100 to 150 a second), and while a backlog existed every order
// creation first read the whole set of lapsed orders in the database, so one
// buyer's unpaid orders slowed everybody's checkout.
//
// The backlog is written straight into the database of the stack under
// test (tens of thousands of pending orders whose hold has already lapsed,
// with the stock they hold), because creating that many through the API and
// waiting for them to lapse would take minutes. That goes through
// `docker compose exec db psql`, so these tests run only when Docker is
// reachable and this checkout's compose project is the stack that BASE_URL
// points at; otherwise they are skipped with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL } from '../helpers/api.mjs';
import { createEvent, createOrder, createOrg, createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import { joinWaitlist, ordersFor, waitlistMe } from '../helpers/refunds.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function compose(...args) {
  return execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).trim();
}

// Why the tests cannot run here, or null when they can.
function whyNot() {
  let published;
  try {
    published = compose('port', 'api', '8080');
  } catch {
    return 'Docker is not reachable, or this checkout has no running compose stack';
  }
  const port = published.split(':').pop();
  const target = new URL(BASE_URL);
  const wanted = target.port || (target.protocol === 'https:' ? '443' : '80');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || port !== wanted) {
    return `BASE_URL (${BASE_URL}) is not this checkout's compose stack (port ${port})`;
  }
  return null;
}

/** One statement as the database owner; returns what it printed. */
function sql(statement) {
  return compose('exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-qtA', '-v', 'ON_ERROR_STOP=1', '-c', statement);
}

function id(value) {
  assert.match(value, UUID, 'an id from the API');
  return value;
}

const PRICE = 2500;

/**
 * Writes `count` pending orders of one ticket each whose hold lapsed five
 * seconds ago, with their lines and the stock they hold, in one statement.
 */
function insertLapsedOrders({ userId, orgId, eventId, ticketTypeId, count }) {
  sql(`
    WITH new_orders AS (
      INSERT INTO orders (user_id, event_id, org_id, status, total_cents, subtotal_cents, discount_cents, fees_cents, tax_cents, expires_at, source)
      SELECT '${id(userId)}', '${id(eventId)}', '${id(orgId)}', 'pending', ${PRICE}, ${PRICE}, 0, 0, 0, now() - interval '5 seconds', 'checkout'
        FROM generate_series(1, ${Number(count)})
      RETURNING id
    ), lines AS (
      INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents)
      SELECT id, '${id(ticketTypeId)}', 1, ${PRICE}, 0, 0, 0 FROM new_orders
    )
    UPDATE ticket_types SET held = held + ${Number(count)} WHERE id = '${id(ticketTypeId)}'`);
}

function ordersByStatus(eventIds) {
  const list = eventIds.map((eventId) => `'${id(eventId)}'`).join(',');
  const out = sql(`SELECT status || '=' || count(*) FROM orders WHERE event_id IN (${list}) GROUP BY status`);
  return Object.fromEntries(out.split('\n').filter(Boolean).map((line) => [line.split('=')[0], Number(line.split('=')[1])]));
}

async function remainingOf(eventId, ticketTypeId) {
  const res = await api('GET', `/api/events/${eventId}`);
  assert.equal(res.status, 200, res.text);
  return res.body.ticket_types.find((tt) => tt.id === ticketTypeId).remaining;
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)];
}

async function timedOrder(token, eventId, ticketTypeId) {
  const started = performance.now();
  const res = await createOrder(token, eventId, [{ ticket_type_id: ticketTypeId, quantity: 1 }]);
  const ms = performance.now() - started;
  assert.equal(res.status, 201, res.text);
  return ms;
}

const reason = whyNot();

// The backlog: tens of thousands of lapsed holds, on ticket types of other
// events and on one ticket type that also carries a live hold.
const OTHER_EVENTS = 3;
const PER_OTHER = 10_000;
const ON_SAME = 10_000;
const BACKLOG = OTHER_EVENTS * PER_OTHER + ON_SAME;
const STOCK = 20_000;
// The sweeper must clear the backlog at 2,000 orders a second or better.
// (It was about 125 a second; on the machine this was written on the fixed
// sweeper does several thousand.)
const CLEAR_WITHIN_MS = (BACKLOG / 2000) * 1000;

test('a backlog of lapsed holds does not slow order creation, and the sweeper clears it with stock exact', { skip: reason ?? false, timeout: 90_000 }, async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const buyer = await registerUser();

  async function publishedEvent(quantity) {
    const event = await createEvent(owner.token, org.id);
    const ticketType = await createTicketType(owner.token, org.id, event.id, { quantity, price_cents: PRICE, max_per_order: 10 });
    await publishEvent(owner.token, org.id, event.id);
    return { event, ticketType };
  }

  const fresh = await publishedEvent(STOCK);
  const same = await publishedEvent(STOCK);
  const others = [];
  for (let i = 0; i < OTHER_EVENTS; i += 1) others.push(await publishedEvent(STOCK));

  // A live hold on the ticket type that will also carry lapsed ones: it must survive the sweep.
  const live = await createOrder(buyer.token, same.event.id, [{ ticket_type_id: same.ticketType.id, quantity: 2 }]);
  assert.equal(live.status, 201, live.text);
  // It stays live whatever the stack's hold length is and however long this test takes.
  sql(`UPDATE orders SET expires_at = now() + interval '1 hour' WHERE id = '${id(live.body.order.id)}'`);

  // Order creation on the fresh ticket type with no backlog anywhere near it.
  for (let i = 0; i < 10; i += 1) await timedOrder(buyer.token, fresh.event.id, fresh.ticketType.id);
  const unloaded = [];
  for (let i = 0; i < 80; i += 1) unloaded.push(await timedOrder(buyer.token, fresh.event.id, fresh.ticketType.id));
  const unloadedP95 = p95(unloaded);

  // The backlog.
  for (const other of others) {
    insertLapsedOrders({ userId: buyer.user.id, orgId: org.id, eventId: other.event.id, ticketTypeId: other.ticketType.id, count: PER_OTHER });
  }
  insertLapsedOrders({ userId: buyer.user.id, orgId: org.id, eventId: same.event.id, ticketTypeId: same.ticketType.id, count: ON_SAME });
  const insertedAt = Date.now();
  const backlogEvents = [same.event.id, ...others.map((other) => other.event.id)];

  // Order creation on the fresh ticket type while the backlog exists and is
  // being cleared. `pending` here counts the backlog that is still left
  // (the one live hold is pending too).
  const loaded = [];
  let clearedAfterMs = null;
  let lastCheck = 0;
  while (Date.now() - insertedAt < CLEAR_WITHIN_MS + 10_000) {
    loaded.push(await timedOrder(buyer.token, fresh.event.id, fresh.ticketType.id));
    if (Date.now() - lastCheck >= 500) {
      lastCheck = Date.now();
      const counts = ordersByStatus(backlogEvents);
      if ((counts.pending ?? 0) <= 1) {
        clearedAfterMs = Date.now() - insertedAt;
        break;
      }
    }
  }
  const loadedP95 = p95(loaded);

  // 1. The sweeper kept up.
  assert.notEqual(clearedAfterMs, null, `the sweeper had not cleared ${BACKLOG} lapsed holds after ${CLEAR_WITHIN_MS + 10_000} ms`);
  assert.ok(
    clearedAfterMs <= CLEAR_WITHIN_MS,
    `clearing ${BACKLOG} lapsed holds took ${clearedAfterMs} ms: ${Math.round(BACKLOG / (clearedAfterMs / 1000))} a second, below 2,000`,
  );

  // 2. Order creation on a ticket type the backlog does not touch stayed
  // within twice its p95 without a backlog. A p95 under 25 ms is counted as
  // 25 ms, so that a quiet moment does not set a bound that the machine's
  // ordinary jitter breaks.
  // A sweeper that clears the backlog before 20 orders could be made leaves
  // too few samples for a p95; that is the backlog not lasting, not a failure.
  const bound = 2 * Math.max(unloadedP95, 25);
  if (loaded.length >= 20) {
    assert.ok(
      loadedP95 <= bound,
      `order creation p95 was ${loadedP95.toFixed(1)} ms with the backlog (${loaded.length} orders) and ${unloadedP95.toFixed(1)} ms without; the bound is ${bound.toFixed(1)} ms`,
    );
  }

  // 3. Stock is exact: every lapsed hold gave its unit back once, and the live hold kept its two.
  const counts = ordersByStatus(backlogEvents);
  assert.equal(counts.expired, BACKLOG, `expired orders: ${JSON.stringify(counts)}`);
  assert.equal(counts.pending, 1, 'the live hold is still pending');
  for (const other of others) {
    assert.equal(await remainingOf(other.event.id, other.ticketType.id), STOCK);
  }
  assert.equal(await remainingOf(same.event.id, same.ticketType.id), STOCK - 2);
  const kept = await api('GET', `/api/orders/${live.body.order.id}`, { token: buyer.token });
  assert.equal(kept.body.order.status, 'pending');
  const held = sql(`SELECT string_agg(held::text, ',' ORDER BY held) FROM ticket_types WHERE event_id IN (${backlogEvents.map((eventId) => `'${id(eventId)}'`).join(',')})`);
  assert.equal(held, '0,0,0,2');
});

test('holds that lapse together are released together and the waitlist is still served in order', { skip: reason ?? false, timeout: 60_000 }, async () => {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  const ticketType = await createTicketType(owner.token, org.id, event.id, { quantity: 4, price_cents: PRICE, max_per_order: 4 });
  await publishEvent(owner.token, org.id, event.id);

  // Three holders take all four units: one holds two, two hold one each.
  const holds = [];
  for (const quantity of [2, 1, 1]) {
    const holder = await registerUser();
    const res = await createOrder(holder.token, event.id, [{ ticket_type_id: ticketType.id, quantity }]);
    assert.equal(res.status, 201, res.text);
    holds.push({ holder, order: res.body.order });
  }
  assert.equal(await remainingOf(event.id, ticketType.id), 0);

  // Six people join the waitlist, in this order.
  const waiting = [];
  for (let i = 0; i < 6; i += 1) {
    const person = await registerUser();
    const joined = await joinWaitlist(person.token, event.id, ticketType.id);
    assert.equal(joined.status, 201, joined.text);
    waiting.push(person);
  }

  // All three holds lapse at the same moment.
  sql(`UPDATE orders SET expires_at = now() - interval '2 seconds' WHERE id IN (${holds.map((hold) => `'${id(hold.order.id)}'`).join(',')})`);

  // The four units go to the first four in line, one each; the last two keep waiting.
  const deadline = Date.now() + 15_000;
  let promoted = [];
  while (Date.now() < deadline) {
    promoted = [];
    for (const person of waiting) promoted.push((await ordersFor(person.token, event.id))[0] ?? null);
    if (promoted.slice(0, 4).every(Boolean)) break;
    await sleep(200);
  }
  assert.deepEqual(promoted.map(Boolean), [true, true, true, true, false, false], 'the first four in line were promoted, in order');
  for (const order of promoted.slice(0, 4)) {
    assert.equal(order.status, 'pending');
    assert.equal(order.items[0].quantity, 1);
    assert.equal(order.total_cents, PRICE);
  }
  // Promoted in the order they joined: the orders were created in that order.
  const listed = await api('GET', `/api/orgs/${org.id}/orders?limit=100`, { token: owner.token });
  assert.equal(listed.status, 200, listed.text);
  const position = new Map(listed.body.items.map((order, index) => [order.id, index]));
  const promotedPositions = promoted.slice(0, 4).map((order) => position.get(order.id));
  assert.deepEqual(promotedPositions, [...promotedPositions].sort((a, b) => a - b), 'promotion orders follow the order of the waitlist');

  for (const hold of holds) {
    const res = await api('GET', `/api/orders/${hold.order.id}`, { token: hold.holder.token });
    assert.equal(res.body.order.status, 'expired');
  }
  assert.deepEqual((await waitlistMe(waiting[4].token, event.id, ticketType.id)).body, { position: 1 });
  assert.deepEqual((await waitlistMe(waiting[5].token, event.id, ticketType.id)).body, { position: 2 });
  assert.equal(await remainingOf(event.id, ticketType.id), 0, 'the released units are held again by the promoted orders');
  assert.equal(sql(`SELECT held || ',' || sold FROM ticket_types WHERE id = '${id(ticketType.id)}'`), '4,0');
});
