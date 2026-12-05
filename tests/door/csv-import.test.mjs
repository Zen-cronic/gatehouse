// CSV import: valid rows issue complimentary tickets, invalid rows are reported.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError, uniq } from '../helpers/api.mjs';
import { createEvent, createOrder, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import {
  HEADER, allAttendees, cancelEvent, checkIn, guestRow, importCsv, remainingOf, setupDoor, toCsv,
} from '../helpers/door.mjs';

const run = (ctx, text, token = ctx.owner.token) => importCsv(token, ctx.org.id, ctx.event.id, text);

describe('CSV import', () => {
  test('valid rows each issue one complimentary ticket with that holder', async () => {
    const ctx = await setupDoor({ quantity: 10 });
    const rows = [guestRow('Ottilie Brandvold'), guestRow('Yusuf Karadeniz'), guestRow('Noor Jahangir')];
    const res = await run(ctx, toCsv([HEADER, ...rows]));
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { imported: 3, errors: [] });
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(items.length, 3);
    for (const [email, name] of rows) {
      const t = items.find((a) => a.holder_email === email);
      assert.ok(t, `${email} has a ticket`);
      assert.equal(t.holder_name, name);
      assert.equal(t.status, 'valid');
      assert.equal(t.price_cents, 0);
      assert.equal(t.order_id, null);
      assert.equal(t.ticket_type_id, ctx.ticketType.id);
    }
  });

  test('an import writes no ledger entry and creates no order', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, toCsv([HEADER, guestRow('Anneliese Okonjo'), guestRow('Bartek Wisniewski')]));
    assert.equal(res.body.imported, 2, res.text);
    const ledger = await api('GET', `/api/orgs/${ctx.org.id}/ledger`, { token: ctx.owner.token });
    assert.equal(ledger.status, 200, ledger.text);
    assert.deepEqual(ledger.body.items, []);
    assert.deepEqual(ledger.body.summary, { gross_cents: 0, refunded_cents: 0, net_cents: 0 });
    const orders = await api('GET', `/api/orgs/${ctx.org.id}/orders`, { token: ctx.owner.token });
    assert.deepEqual(orders.body.items, []);
  });

  test('a staff member may import', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, toCsv([HEADER, guestRow('Imogen Achterberg')]), ctx.staff.token);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 1);
  });

  test('invalid rows are skipped and reported by data row number; valid rows are still imported', async () => {
    const ctx = await setupDoor({ quantity: 10 });
    const good1 = guestRow('Rosalind Mbeki');
    const good2 = guestRow('Tavish Lindgren');
    const text = toCsv([
      HEADER,
      good1,
      ['not-an-email', 'Pavel Dragomir', 'General Admission'],
      [`${uniq('guest')}@example.org`, '', 'General Admission'],
      [`${uniq('guest')}@example.org`, 'Signe Halloran', 'Balcony Seat'],
      good2,
      [`${uniq('guest')}@example.org`, 'Emeka Vasquez'],
      [`${uniq('guest')}@example.org`, 'N'.repeat(201), 'General Admission'],
      [`${uniq('guest')}@example.org`, 'Greta Yamamoto', 'General Admission', 'extra cell'],
    ]);
    const res = await run(ctx, text);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 2);
    assert.deepEqual(res.body.errors.map((e) => e.row).sort((a, b) => a - b), [2, 3, 4, 6, 7, 8]);
    for (const e of res.body.errors) assert.ok(typeof e.reason === 'string' && e.reason.length > 0, 'each error has a reason');
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.deepEqual(items.map((a) => a.holder_email).sort(), [good1[0], good2[0]].sort());
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 8);
  });

  test('a file whose rows are all invalid: 200 with imported 0', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, toCsv([HEADER, ['missing-at-sign', 'Colm Baptiste', 'General Admission']]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 0);
    assert.deepEqual(res.body.errors.map((e) => e.row), [1]);
  });

  test('a header with no data rows: 200 with nothing imported', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, 'email,name,ticket_type\n');
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { imported: 0, errors: [] });
  });

  test('D36: emails are lower-cased', async () => {
    const ctx = await setupDoor();
    const email = `${uniq('guest')}@example.org`;
    const res = await run(ctx, toCsv([HEADER, [email.toUpperCase(), 'Ludovica Abernathy', 'General Admission']]));
    assert.equal(res.body.imported, 1, res.text);
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(items[0].holder_email, email);
  });

  test('D36: blank lines are skipped and not counted in row numbers', async () => {
    const ctx = await setupDoor();
    const a = guestRow('Mirela Sandoval');
    const c = guestRow('Jorah Whitlock');
    const text = `email,name,ticket_type\n\n${a.join(',')}\n\n\nbroken-email,Idris Calloway,General Admission\n\n${c.join(',')}\n\n`;
    const res = await run(ctx, text);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 2);
    assert.deepEqual(res.body.errors.map((e) => e.row), [2]);
  });

  test('D36: a UTF-8 byte order mark before the header is ignored', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, `﻿${toCsv([HEADER, guestRow('Zdenka Moreau')])}`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { imported: 1, errors: [] });
  });

  test('D36: the header columns may come in any order', async () => {
    const ctx = await setupDoor();
    const email = `${uniq('guest')}@example.org`;
    const res = await run(ctx, toCsv([['ticket_type', 'email', 'name'], ['General Admission', email, 'Anouk Fitzgerald']]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 1);
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(items[0].holder_email, email);
    assert.equal(items[0].holder_name, 'Anouk Fitzgerald');
  });

  test('quoted cells, CRLF row ends and non-ASCII names are read as CSV', async () => {
    const ctx = await setupDoor();
    const rows = [guestRow('Okafor, Chidinma "Chi"'), guestRow('Željko Nuñez-Østergård'), guestRow('渡辺 春香')];
    const res = await run(ctx, toCsv([HEADER, ...rows], { eol: '\r\n' }));
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { imported: 3, errors: [] });
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.deepEqual(items.map((a) => a.holder_name).sort(), rows.map((r) => r[1]).sort());
  });

  test('D36: a name shared by several ticket types uses the oldest one', async () => {
    const ctx = await setupDoor();
    const twin = await createTicketType(ctx.owner.token, ctx.org.id, ctx.event.id, { name: 'General Admission' });
    const res = await run(ctx, toCsv([HEADER, guestRow('Bronwen Akintola')]));
    assert.equal(res.body.imported, 1, res.text);
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(items[0].ticket_type_id, ctx.ticketType.id);
    assert.notEqual(items[0].ticket_type_id, twin.id);
  });

  test('rows may name different ticket types of the event', async () => {
    const ctx = await setupDoor();
    const vip = await createTicketType(ctx.owner.token, ctx.org.id, ctx.event.id, { name: 'Backstage Pass', price_cents: 9000 });
    const res = await run(ctx, toCsv([HEADER, guestRow('Leopold Nakashima', 'Backstage Pass'), guestRow('Farah Winterbourne')]));
    assert.deepEqual(res.body, { imported: 2, errors: [] }, res.text);
    const items = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    const backstage = items.find((a) => a.holder_name === 'Leopold Nakashima');
    assert.equal(backstage.ticket_type_id, vip.id);
    assert.equal(backstage.ticket_type_name, 'Backstage Pass');
    assert.equal(backstage.price_cents, 0);
  });

  test('D36: a draft event can be imported into', async () => {
    const ctx = await setupDoor();
    const draft = await createEvent(ctx.owner.token, ctx.org.id, { title: 'Members Preview Night' });
    await createTicketType(ctx.owner.token, ctx.org.id, draft.id);
    const res = await importCsv(ctx.owner.token, ctx.org.id, draft.id, toCsv([HEADER, guestRow('Soren Adebayo')]));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.imported, 1);
  });

  test('D23: importing into a cancelled event: 409 event_cancelled', async () => {
    const ctx = await setupDoor();
    const cancelled = await cancelEvent(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(cancelled.status, 200, cancelled.text);
    expectError(await run(ctx, toCsv([HEADER, guestRow('Katya Rosenthal')])), 409, 'event_cancelled');
  });

  test('an imported ticket can be checked in, and its holder finds it under /api/me/tickets', async () => {
    const ctx = await setupDoor();
    const holder = await registerUser({ name: 'Thandiwe Lacroix' });
    const res = await run(ctx, toCsv([HEADER, [holder.email, 'Thandiwe Lacroix', 'General Admission']]));
    assert.equal(res.body.imported, 1, res.text);
    const mine = await api('GET', '/api/me/tickets', { token: holder.token });
    assert.equal(mine.status, 200, mine.text);
    assert.equal(mine.body.items.length, 1);
    assert.equal(mine.body.items[0].event_id, ctx.event.id);
    const door = await checkIn(ctx.staff.token, ctx.org.id, ctx.event.id, mine.body.items[0].code);
    assert.equal(door.status, 200, door.text);
    assert.equal(door.body.ticket.status, 'checked_in');
  });

  test('imported tickets take stock away from buyers', async () => {
    const ctx = await setupDoor({ quantity: 2 });
    const res = await run(ctx, toCsv([HEADER, guestRow('Calliope Brennagh'), guestRow('Dawit Sorensen')]));
    assert.equal(res.body.imported, 2, res.text);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 0);
    const buyer = await registerUser();
    const order = await createOrder(buyer.token, ctx.event.id, [{ ticket_type_id: ctx.ticketType.id, quantity: 1 }]);
    expectError(order, 409, 'sold_out');
  });
});
