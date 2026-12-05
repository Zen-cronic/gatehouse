// Builds the graded load profile on a fresh stack:
//   one org with 100 published events, 10,000 tickets and 5,000 ledger entries,
//   plus 20 small orgs as background.
// Users, orgs, events and ticket types go through the public API. The 5,000
// paid orders, their 10,000 tickets and 5,000 payment entries are bulk-inserted
// with psql on the probe stack's own database, keeping every invariant the API
// keeps: ticket type `sold` counters equal live tickets, one payment entry per
// paid order for the order total, order total equals its items (no fee, no
// tax, no discount: `subtotal_cents` equals `total_cents`).
//
// Writes the ids and tokens the scenarios need to load/.seed.json (git-ignored).
//
//   BASE_URL=http://localhost:8186 COMPOSE_PROJECT=gatehouse-probe node load/seed.mjs

import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BASE_URL, COMPOSE_PROJECT, api, createEvent, createOrg, createTicketType, eventTitle, publish, registerUsers, show, waitHealthy,
} from './lib.mjs';

const EVENTS = 100;
const ORDERS = 5000;
const TICKETS_PER_ORDER = 2;
const BUYERS = 100;
const SMALL_ORGS = 20;
const OUT = fileURLToPath(new URL('./.seed.json', import.meta.url));

function psql(sql) {
  return execFileSync('docker', ['compose', '-p', COMPOSE_PROJECT, 'exec', '-T', 'db', 'psql', '-U', 'gatehouse', '-d', 'gatehouse', '-v', 'ON_ERROR_STOP=1', '-qtA'], {
    input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function main() {
  const t0 = Date.now();
  if ((await waitHealthy(60000)) === null) throw new Error(`${BASE_URL}/api/health did not answer`);

  console.log('registering users');
  const [owner, staff] = await registerUsers(2);
  const buyers = await registerUsers(BUYERS);

  console.log('creating the main org and 100 events');
  const org = await createOrg(owner.token, 7);
  const add = await api('POST', `/api/orgs/${org.id}/members`, { token: owner.token, body: { email: staff.email, role: 'staff' } });
  if (add.status !== 201) throw new Error(`add staff failed: ${show(add)}`);

  const events = await pool(Array.from({ length: EVENTS }, (_, i) => i), 10, async (i) => {
    const ev = await createEvent(owner.token, org.id, { i, days: 20 + (i % 60) });
    const general = await createTicketType(owner.token, org.id, ev.id, { name: 'General Admission', price_cents: 4500, quantity: 100000, max_per_order: 10 });
    const vip = await createTicketType(owner.token, org.id, ev.id, { name: 'VIP', price_cents: 12000, quantity: 2000, max_per_order: 4 });
    await publish(owner.token, org.id, ev.id);
    return { id: ev.id, general, vip };
  });

  console.log('creating 20 small orgs');
  const smallOrgs = await pool(Array.from({ length: SMALL_ORGS }, (_, i) => i), 5, async (i) => {
    const o = await createOrg(buyers[i].token, 20 + i);
    for (let e = 0; e < 3; e++) {
      const ev = await createEvent(buyers[i].token, o.id, { i: 200 + i * 3 + e, days: 10 + e });
      await createTicketType(buyers[i].token, o.id, ev.id, { name: 'General Admission', price_cents: 1500 + e * 500, quantity: 300 });
      await publish(buyers[i].token, o.id, ev.id);
    }
    return o.id;
  });

  console.log('bulk-inserting 5,000 paid orders, 10,000 tickets, 5,000 payment entries');
  const orders = [];
  const items = [];
  const tickets = [];
  const ledger = [];
  const sold = new Map();
  for (let k = 0; k < ORDERS; k++) {
    const ev = events[k % EVENTS];
    const tt = k % 5 === 0 ? ev.vip : ev.general;
    const buyer = buyers[k % BUYERS];
    const id = randomUUID();
    const total = tt.price_cents * TICKETS_PER_ORDER;
    // No fee, no tax and no discount in this fixture, so the subtotal is the total (migration 0700).
    orders.push(`(${q(id)},${q(buyer.user.id)},${q(ev.id)},${q(org.id)},'paid',${total},${total},now() + interval '10 minutes','4242',now(),now() - interval '${ORDERS - k} seconds')`);
    items.push(`(${q(id)},${q(tt.id)},${TICKETS_PER_ORDER},${tt.price_cents})`);
    for (let t = 0; t < TICKETS_PER_ORDER; t++) {
      tickets.push(`(${q(randomUUID())},${q(id)},${q(ev.id)},${q(tt.id)},${q(buyer.email.toLowerCase())},${q(buyer.name)},${q(randomBytes(24).toString('base64url'))},'valid',${tt.price_cents},now() - interval '${ORDERS - k} seconds')`);
    }
    ledger.push(`(${q(org.id)},${q(id)},'payment',${total},now() - interval '${ORDERS - k} seconds')`);
    sold.set(tt.id, (sold.get(tt.id) || 0) + TICKETS_PER_ORDER);
    orders[orders.length - 1] = { sql: orders[orders.length - 1], id, buyer: k % BUYERS, event: ev.id };
  }
  const chunks = (rows, n = 1000) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, i * n + n));
  let sql = 'BEGIN;\n';
  for (const c of chunks(orders.map((o) => o.sql))) sql += `INSERT INTO orders (id,user_id,event_id,org_id,status,subtotal_cents,total_cents,expires_at,card_last4,paid_at,created_at) VALUES ${c.join(',')};\n`;
  for (const c of chunks(items)) sql += `INSERT INTO order_items (order_id,ticket_type_id,quantity,unit_price_cents) VALUES ${c.join(',')};\n`;
  for (const c of chunks(tickets)) sql += `INSERT INTO tickets (id,order_id,event_id,ticket_type_id,holder_email,holder_name,code,status,price_cents,created_at) VALUES ${c.join(',')};\n`;
  for (const c of chunks(ledger)) sql += `INSERT INTO ledger_entries (org_id,order_id,type,amount_cents,created_at) VALUES ${c.join(',')};\n`;
  for (const [ttId, n] of sold) sql += `UPDATE ticket_types SET sold = sold + ${n} WHERE id = ${q(ttId)};\n`;
  sql += 'COMMIT;\n';
  psql(sql);

  console.log('checking invariants');
  const check = psql(`
    SELECT 'events', count(*) FROM events WHERE org_id = ${q(org.id)} AND status = 'published'
    UNION ALL SELECT 'tickets', count(*) FROM tickets t JOIN events e ON e.id = t.event_id WHERE e.org_id = ${q(org.id)}
    UNION ALL SELECT 'ledger', count(*) FROM ledger_entries WHERE org_id = ${q(org.id)}
    UNION ALL SELECT 'sold_mismatch', count(*) FROM ticket_types tt JOIN events e ON e.id = tt.event_id
       WHERE e.org_id = ${q(org.id)} AND tt.sold <> (SELECT count(*) FROM tickets t WHERE t.ticket_type_id = tt.id AND t.status IN ('valid','checked_in'))
    UNION ALL SELECT 'paid_without_one_payment', count(*) FROM orders o WHERE o.org_id = ${q(org.id)} AND o.status = 'paid'
       AND (SELECT count(*) FROM ledger_entries l WHERE l.order_id = o.id AND l.type = 'payment' AND l.amount_cents = o.total_cents) <> 1
    UNION ALL SELECT 'total_mismatch', count(*) FROM orders o WHERE o.org_id = ${q(org.id)}
       AND o.total_cents <> (SELECT sum(quantity * unit_price_cents) FROM order_items i WHERE i.order_id = o.id)
    UNION ALL SELECT 'gross_cents', coalesce(sum(amount_cents), 0) FROM ledger_entries WHERE org_id = ${q(org.id)} AND type = 'payment';`);
  const counts = Object.fromEntries(check.trim().split('\n').map((l) => l.split('|')).map(([k, v]) => [k, Number(v)]));
  console.log(counts);
  const bad = counts.events !== EVENTS || counts.tickets !== ORDERS * TICKETS_PER_ORDER || counts.ledger !== ORDERS
    || counts.sold_mismatch || counts.paid_without_one_payment || counts.total_mismatch;
  if (bad) throw new Error('seed invariants do not hold');

  const listed = await api('GET', `/api/orgs/${org.id}/events?limit=100`, { token: owner.token });
  console.log(`API: org event list answers ${listed.status} with ${listed.body?.items?.length} items`);

  const seed = {
    base_url: BASE_URL,
    created_at: new Date().toISOString(),
    org_id: org.id,
    owner: { token: owner.token, email: owner.email },
    staff: { token: staff.token },
    events: events.map((e) => ({ id: e.id, general: e.general.id, vip: e.vip.id })),
    buyers: buyers.map((b) => ({ id: b.user.id, email: b.email, password: b.password, token: b.token })),
    orders: orders.filter((_, i) => i % 10 === 0).map((o) => ({ id: o.id, buyer: o.buyer, event: o.event })),
    small_orgs: smallOrgs,
    gross_cents: counts.gross_cents,
  };
  writeFileSync(OUT, JSON.stringify(seed));
  console.log(`made: 1 org (${EVENTS} published events, ${counts.tickets} tickets, ${counts.ledger} payment entries, gross ${counts.gross_cents} cents), ${SMALL_ORGS} small orgs with 3 events each, ${BUYERS + 2} users`);
  console.log(`wrote ${OUT} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((err) => {
  console.error(err.stack || err);
  process.exit(1);
});
