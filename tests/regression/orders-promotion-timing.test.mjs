// Regression: what a waitlist promotion gets when it is made by a
// transaction that takes a while, for example a batch of holds expiring
// together.
//
//   1. The promoted buyer gets the whole configured payment window from the
//      moment the order can be seen. The hold used to start at the order's
//      own insert, so an order promoted early in a long transaction had
//      used up part of its hold, or all of a short one, before its buyer
//      could see it.
//   2. Nobody is promoted once the event has started (D34), decided for each
//      promotion by the database clock when its order is inserted. The
//      start used to be checked once per ticket type, before the first
//      promotion.
//
// Both tests make one sweeper transaction long on purpose. Two holds of one
// event lapse together, on two ticket types, each with one person waiting.
// The sweeper expires both in one transaction and promotes for the ticket
// types in ascending id. The test holds a row lock on the waitlist entry of
// the second ticket type, so the transaction promotes the first person and
// then waits; when the test lets go, it promotes (or not) the second and
// commits.
//
// The holds are made to lapse, the event's start is moved and the lock is
// held through `docker compose exec db psql`, so these tests run only when
// Docker is reachable and this checkout's compose project is the stack that
// BASE_URL points at; otherwise they are skipped with the reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, BASE_URL } from '../helpers/api.mjs';
import { createEvent, createOrder, createOrg, createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';
import { joinWaitlist, ordersFor } from '../helpers/refunds.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function compose(...args) {
  return execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).trim();
}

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

const PSQL = ['exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-qtA', '-v', 'ON_ERROR_STOP=1'];

/** One statement as the database owner; returns what it printed. */
function sql(statement) {
  return compose(...PSQL, '-c', statement);
}

/** A psql session as the database owner. `ask` sends one statement and waits for the line it prints. */
function openPsql() {
  const child = spawn('docker', ['compose', ...PSQL], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
  });
  return {
    send(statement) {
      child.stdin.write(`${statement}\n`);
    },
    async ask(statement, prefix) {
      buffer = '';
      child.stdin.write(`${statement}\n`);
      const deadline = Date.now() + 10_000;
      for (;;) {
        const line = buffer.split('\n').find((candidate) => candidate.startsWith(prefix));
        if (line !== undefined) return line.slice(prefix.length);
        if (Date.now() > deadline) throw new Error(`psql did not answer "${prefix}" in time`);
        await sleep(50);
      }
    },
    close() {
      child.stdin.end('\\q\n');
    },
  };
}

function id(value) {
  assert.match(value, UUID, 'an id from the API');
  return value;
}

const PRICE = 2500;
const HOLD = Number(process.env.ORDER_HOLD_SECONDS) > 0 ? Number(process.env.ORDER_HOLD_SECONDS) : 600;

/**
 * An event with two ticket types of one unit each, both held, and one
 * person waiting for each. `first` is the ticket type with the lower id:
 * the one a transaction that holds both releases, and promotes for, first.
 */
async function twoHeldTicketTypes() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  const made = [];
  for (const name of ['Floor', 'Balcony']) {
    made.push(await createTicketType(owner.token, org.id, event.id, { name, quantity: 1, price_cents: PRICE, max_per_order: 1 }));
  }
  await publishEvent(owner.token, org.id, event.id);
  const [first, second] = made.sort((a, b) => (a.id < b.id ? -1 : 1));
  const sides = [];
  for (const ticketType of [first, second]) {
    const holder = await registerUser();
    const hold = await createOrder(holder.token, event.id, [{ ticket_type_id: ticketType.id, quantity: 1 }]);
    assert.equal(hold.status, 201, hold.text);
    const left = (Date.parse(hold.body.order.expires_at) - Date.now()) / 1000;
    assert.ok(left > HOLD - 2 && left < HOLD + 2, `this stack's hold is not ${HOLD} s (a new order has ${left.toFixed(1)} s)`);
    const waiter = await registerUser();
    const joined = await joinWaitlist(waiter.token, event.id, ticketType.id);
    assert.equal(joined.status, 201, joined.text);
    sides.push({ ticketType, holder, hold: hold.body.order, waiter });
  }
  return { owner, org, event, first: sides[0], second: sides[1] };
}

/** Takes the row lock on the waitlist entry of a ticket type and keeps it until `release()`. */
async function lockWaitlistEntry(ticketTypeId) {
  const psql = openPsql();
  psql.send('BEGIN;');
  const locked = await psql.ask(
    `SELECT 'locked:' || count(*) FROM (SELECT 1 FROM waitlist_entries WHERE ticket_type_id = '${id(ticketTypeId)}' FOR UPDATE) held;`,
    'locked:',
  );
  assert.equal(locked, '1', 'the waitlist entry is locked');
  return {
    async release() {
      await psql.ask("COMMIT; SELECT 'released:' || 1;", 'released:');
      psql.close();
    },
  };
}

function lapse(orders) {
  sql(`UPDATE orders SET expires_at = now() - interval '2 seconds' WHERE id IN (${orders.map((order) => `'${id(order.id)}'`).join(',')})`);
}

async function waitFor(check, ms, step = 100) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() > deadline) return value;
    await sleep(step);
  }
}

const reason = whyNot();

test('a promoted buyer gets the whole payment window from the moment the order can be seen', { skip: reason ?? false, timeout: 60_000 }, async () => {
  const t = await twoHeldTicketTypes();
  const STALL_MS = 3500;
  const lock = await lockWaitlistEntry(t.second.ticketType.id);
  let released = false;
  try {
    // Both holds lapse together; the sweeper promotes the first person and then waits for the lock.
    lapse([t.first.hold, t.second.hold]);
    await sleep(STALL_MS);
    assert.deepEqual(await ordersFor(t.first.waiter.token, t.event.id), [], 'the promotion is not visible before its transaction commits');
    await lock.release();
    released = true;
  } finally {
    if (!released) await lock.release();
  }

  const promoted = await waitFor(async () => (await ordersFor(t.first.waiter.token, t.event.id))[0], 10_000);
  assert.ok(promoted, 'the first person in line was promoted');
  const seenAt = Date.now();
  const left = (Date.parse(promoted.expires_at) - seenAt) / 1000;
  assert.equal(promoted.status, 'pending', `the promoted order is ${promoted.status} when its buyer first sees it`);
  // The order was inserted about STALL_MS before it could be seen. A hold
  // that started at the insert would have at most HOLD - 2.5 s left here.
  assert.ok(left >= HOLD - 1, `the promoted buyer has ${left.toFixed(1)} s of a ${HOLD} s hold left when the order first shows`);
  assert.ok(left <= HOLD + 1.5, `the hold is not longer than configured: ${left.toFixed(1)} s`);

  // The second person was promoted in the same transaction and has the same deadline.
  const other = await waitFor(async () => (await ordersFor(t.second.waiter.token, t.event.id))[0], 5_000);
  assert.ok(other, 'the second person in line was promoted');
  assert.equal(other.expires_at, promoted.expires_at);

  // What the waitlist.promoted event carries is the deadline that is enforced.
  for (const order of [promoted, other]) {
    const carried = sql(`SELECT payload -> 'order' ->> 'expires_at' FROM webhook_events WHERE type = 'waitlist.promoted' AND payload -> 'order' ->> 'id' = '${id(order.id)}'`);
    assert.equal(carried, order.expires_at);
  }
  assert.equal(sql(`SELECT string_agg(held || '/' || sold, ',') FROM ticket_types WHERE event_id = '${id(t.event.id)}'`), '1/0,1/0');
});

test('nobody is promoted once the event has started, even inside a transaction that began before', { skip: reason ?? false, timeout: 60_000 }, async () => {
  const t = await twoHeldTicketTypes();
  const lock = await lockWaitlistEntry(t.second.ticketType.id);
  let released = false;
  try {
    // The event starts in 3 seconds. Both holds lapse now: the first person
    // is promoted before the start; the second promotion is held back until
    // after it.
    sql(`UPDATE events SET starts_at = now() + interval '3 seconds', ends_at = now() + interval '2 hours' WHERE id = '${id(t.event.id)}'`);
    lapse([t.first.hold, t.second.hold]);
    await sleep(5000);
    await lock.release();
    released = true;
  } finally {
    if (!released) await lock.release();
  }

  const promoted = await waitFor(async () => (await ordersFor(t.first.waiter.token, t.event.id))[0], 10_000);
  assert.ok(promoted, 'the first person in line was promoted before the event started');
  await sleep(1500);

  const eventId = id(t.event.id);
  assert.deepEqual(await ordersFor(t.second.waiter.token, t.event.id), [], 'the second person got no order: the event had started');
  assert.equal(sql(`SELECT count(*) FROM orders WHERE event_id = '${eventId}' AND source = 'waitlist'`), '1', 'one promotion order exists');
  assert.equal(
    sql(`SELECT count(*) FROM webhook_events WHERE type = 'waitlist.promoted' AND payload -> 'order' ->> 'event_id' = '${eventId}'`),
    '1',
    'one waitlist.promoted event exists',
  );
  assert.equal(sql(`SELECT count(*) FROM waitlist_entries WHERE ticket_type_id = '${id(t.second.ticketType.id)}'`), '1', 'the second person is still on the waitlist');
  assert.equal(sql(`SELECT count(*) FROM waitlist_entries WHERE ticket_type_id = '${id(t.first.ticketType.id)}'`), '0');
  // The first unit is held by the promoted order; the second is free and nobody holds it.
  assert.equal(sql(`SELECT held || '/' || sold FROM ticket_types WHERE id = '${id(t.first.ticketType.id)}'`), '1/0');
  assert.equal(sql(`SELECT held || '/' || sold FROM ticket_types WHERE id = '${id(t.second.ticketType.id)}'`), '0/0');
  for (const hold of [t.first.hold, t.second.hold]) {
    assert.equal(sql(`SELECT status FROM orders WHERE id = '${id(hold.id)}'`), 'expired');
  }
});
