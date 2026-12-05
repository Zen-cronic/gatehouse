// CSV export: columns, every ticket in every status, quoting, formula-safe cells.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { uniq } from '../helpers/api.mjs';
import { buyTickets, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import {
  HEADER, TS, allAttendees, assertImported, brief, cancelEvent, checkIn, exportCsv, guestRow, importCsv, refundTickets, setupDoor, toCsv,
} from '../helpers/door.mjs';

// The export has these six columns, or the same with `seat` after `ticket_type`.
const COLUMNS = ['ticket_id', 'email', 'name', 'ticket_type', 'status', 'checked_in_at'];
const COLUMNS_WITH_SEAT = ['ticket_id', 'email', 'name', 'ticket_type', 'seat', 'status', 'checked_in_at'];

// Asserts the header is exactly one of the two column lists, that every row has
// one cell per column, and that ordinary (unseated) tickets have an empty seat.
function assertColumns(out) {
  const want = out.header.includes('seat') ? COLUMNS_WITH_SEAT : COLUMNS;
  assert.deepEqual(out.header, want);
  for (const row of out.rows) assert.equal(row.length, want.length, 'every row has one cell per column');
  if (want === COLUMNS_WITH_SEAT) {
    for (const record of out.records) assert.equal(record.seat, '', 'an ordinary ticket has an empty seat cell');
  }
}

describe('CSV export', () => {
  let ctx;
  let buyer;
  let bought;
  let door;
  let out;
  const guest = guestRow('Ines Vandermeer');

  before(async () => {
    ctx = await setupDoor({ quantity: 20 });
    buyer = await registerUser({ name: 'Cormac Adeleke' });
    bought = await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 3);
    const imported = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, guest]));
    assert.equal(imported.body.imported, 1, brief(imported));
    door = await checkIn(ctx.owner.token, ctx.org.id, ctx.event.id, bought.tickets[0].code);
    assert.equal(door.status, 200, brief(door));
    const refund = await refundTickets(ctx.owner.token, ctx.org.id, bought.order.id, [bought.tickets[1].id]);
    assert.equal(refund.status, 201, brief(refund));
    out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
  });

  test('answers 200 with content type text/csv', async () => {
    assert.equal(out.res.status, 200, brief(out.res));
    assert.match(out.res.headers.get('content-type'), /^text\/csv\b/i);
  });

  test('the first row is the header ticket_id,email,name,ticket_type,status,checked_in_at, with seat after ticket_type once seats exist', async () => {
    assertColumns(out);
    assert.ok(out.res.text.startsWith(`${out.header.join(',')}\r\n`), 'the header is the first line, unquoted');
  });

  test('every ticket of the event is listed once, in every status', async () => {
    assert.equal(out.records.length, 4);
    const byId = Object.fromEntries(out.records.map((r) => [r.ticket_id, r]));
    assert.equal(byId[bought.tickets[0].id].status, 'checked_in');
    assert.equal(byId[bought.tickets[1].id].status, 'void');
    assert.equal(byId[bought.tickets[2].id].status, 'valid');
    for (const t of bought.tickets) {
      assert.equal(byId[t.id].email, buyer.email);
      assert.equal(byId[t.id].ticket_type, 'General Admission');
    }
    const comp = out.records.find((r) => r.email === guest[0]);
    assert.equal(comp.name, 'Ines Vandermeer');
    assert.equal(comp.status, 'valid');
    assert.equal(comp.ticket_type, 'General Admission');
    assertColumns(out);
  });

  test('D37: checked_in_at is empty until check-in, then the check-in time', async () => {
    const byId = Object.fromEntries(out.records.map((r) => [r.ticket_id, r]));
    assert.equal(byId[bought.tickets[0].id].checked_in_at, door.body.ticket.checked_in_at);
    assert.match(byId[bought.tickets[0].id].checked_in_at, TS);
    assert.equal(byId[bought.tickets[1].id].checked_in_at, '');
    assert.equal(byId[bought.tickets[2].id].checked_in_at, '');
  });

  test('D30: no ticket code appears anywhere in the file', async () => {
    const listed = await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(listed.length, 4);
    for (const t of listed) {
      assert.ok(t.code.length > 0);
      assert.ok(!out.res.text.includes(t.code), 'a ticket code leaked into the export');
    }
    assert.ok(!out.header.includes('code'));
  });

  test('D37: rows end with CRLF', async () => {
    const lines = out.res.text.replace(/\r\n$/, '').split('\r\n');
    assert.equal(lines.length, 5, 'a header and four tickets, each ended by CRLF');
    assert.ok(!/[\r\n]/.test(out.res.text.replaceAll('\r\n', '')), 'no bare CR or LF');
  });

  test('a staff member may export', async () => {
    const res = await exportCsv(ctx.staff.token, ctx.org.id, ctx.event.id);
    assert.equal(res.res.status, 200, brief(res.res));
    assert.equal(res.records.length, 4);
  });

  test('an event with no tickets exports the header row only', async () => {
    const empty = await setupDoor();
    const res = await exportCsv(empty.owner.token, empty.org.id, empty.event.id);
    assert.equal(res.res.status, 200, brief(res.res));
    assert.equal(res.rows.length, 1, 'only the header row');
    assertColumns(res);
  });

  test('a cancelled event still exports, with every ticket void', async () => {
    const gone = await setupDoor();
    const guestBuyer = await registerUser();
    await buyTickets(guestBuyer.token, gone.event.id, gone.ticketType.id, 2);
    const cancelled = await cancelEvent(gone.owner.token, gone.org.id, gone.event.id);
    assert.equal(cancelled.status, 200, brief(cancelled));
    const res = await exportCsv(gone.owner.token, gone.org.id, gone.event.id);
    assert.equal(res.res.status, 200, brief(res.res));
    assert.deepEqual(res.records.map((r) => r.status), ['void', 'void']);
  });
});

describe('CSV export: quoting and spreadsheet safety', () => {
  const formulas = [
    '=HYPERLINK("http://198.51.100.7/x","Open me")',
    '+1+1',
    '-2+3',
    '@SUM(A1:A9)',
    '=cmd|\' /C calc\'!A0',
  ];

  test('D37: a name that starts with =, +, - or @ is written with a leading apostrophe', async () => {
    const ctx = await setupDoor({ quantity: 20 });
    const rows = formulas.map((f) => guestRow(f));
    const imported = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    assertImported(imported, formulas.length);
    const out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(out.res.status, 200, brief(out.res));
    for (const [email, name] of rows) {
      const record = out.records.find((r) => r.email === email);
      assert.ok(record, `${email} is in the export`);
      assert.equal(record.name, `'${name}`);
    }
    for (const record of out.records) {
      for (const cell of Object.values(record)) assert.doesNotMatch(cell, /^[=+\-@\t\r]/, `unsafe cell: ${cell}`);
    }
  });

  test('D37: a ticket type name that starts with a formula character is escaped too', async () => {
    const ctx = await setupDoor();
    await createTicketType(ctx.owner.token, ctx.org.id, ctx.event.id, { name: '=1+1 Early Bird' });
    const imported = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, guestRow('Beatrix Olawale', '=1+1 Early Bird')]));
    assert.equal(imported.body.imported, 1, brief(imported));
    const out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(out.records[0].ticket_type, "'=1+1 Early Bird");
    assert.equal(out.records[0].name, 'Beatrix Olawale');
  });

  test('D37: commas, quotes and line breaks in a name are quoted so the row keeps one cell per column', async () => {
    const ctx = await setupDoor();
    const names = ['Abernathy, Solveig', 'Dmitri "Mitya" Okonkwo', 'Line one\nLine two', 'Plain Name'];
    const rows = names.map((n) => guestRow(n));
    const imported = await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    assertImported(imported, names.length);
    const out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(out.rows.length, names.length + 1);
    assertColumns(out);
    for (const [email, name] of rows) {
      assert.equal(out.records.find((r) => r.email === email).name, name);
    }
    assert.ok(out.res.text.includes('"Abernathy, Solveig"'));
    assert.ok(out.res.text.includes('"Dmitri ""Mitya"" Okonkwo"'));
  });

  test('a harmless name is written unchanged, also when a formula character is not first', async () => {
    const ctx = await setupDoor();
    const names = ['Anne-Sophie Lefebvre', 'Ray = Sunshine', `O'Brien Castellanos ${uniq('n')}`];
    const rows = names.map((n) => guestRow(n));
    await importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, toCsv([HEADER, ...rows]));
    const out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.deepEqual(out.records.map((r) => r.name).sort(), [...names].sort());
  });

  test('a buyer whose account name is a formula is exported safely', async () => {
    const ctx = await setupDoor();
    const buyer = await registerUser({ name: '=IMPORTXML("http://198.51.100.7","//a")' });
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 1);
    const out = await exportCsv(ctx.owner.token, ctx.org.id, ctx.event.id);
    assert.equal(out.records.length, 1);
    for (const cell of Object.values(out.records[0])) assert.doesNotMatch(cell, /^[=+\-@\t\r]/, `unsafe cell: ${cell}`);
  });
});
