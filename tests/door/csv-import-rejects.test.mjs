// CSV import: files the API refuses as a whole (header, upload shape, stock, size).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { buyTickets, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import {
  HEADER, allAttendees, assertImported, brief, eventPath, fileForm, guestRow, importCsv, rawBody, remainingOf, setupDoor, toCsv,
} from '../helpers/door.mjs';

const run = (ctx, text, opts) => importCsv(ctx.owner.token, ctx.org.id, ctx.event.id, text, opts);
const importPath = (ctx) => `${eventPath(ctx.org.id, ctx.event.id)}/attendees/import`;
const count = async (ctx) => (await allAttendees(ctx.owner.token, ctx.org.id, ctx.event.id)).length;

describe('CSV import: header and upload shape', () => {
  test('D36: a file without the header row: 400 validation_error, nothing imported', async () => {
    const ctx = await setupDoor();
    expectError(await run(ctx, toCsv([guestRow('Halima Oyelaran'), guestRow('Viktor Sandberg')])), 400, 'validation_error');
    assert.equal(await count(ctx), 0);
  });

  test('D36: a header with a missing, extra or unknown column: 400 validation_error', async () => {
    const ctx = await setupDoor();
    const row = guestRow('Nikolai Abiodun');
    const headers = [
      ['email', 'name'],
      ['email', 'name', 'ticket_type', 'notes'],
      ['email', 'full_name', 'ticket_type'],
      ['email', 'email', 'ticket_type'],
    ];
    for (const header of headers) {
      expectError(await run(ctx, toCsv([header, row.slice(0, header.length)])), 400, 'validation_error');
    }
    assert.equal(await count(ctx), 0);
  });

  test('an empty file: 400 validation_error', async () => {
    const ctx = await setupDoor();
    expectError(await run(ctx, ''), 400, 'validation_error');
  });

  test('D36: a multipart body with no file part: 400 validation_error', async () => {
    const ctx = await setupDoor();
    const empty = new FormData();
    empty.append('note', 'no file here');
    expectError(await api('POST', importPath(ctx), { token: ctx.owner.token, form: empty }), 400, 'validation_error');
    const wrongField = fileForm(toCsv([HEADER, guestRow('Esme Kovalenko')]), { field: 'upload' });
    expectError(await api('POST', importPath(ctx), { token: ctx.owner.token, form: wrongField }), 400, 'validation_error');
    assert.equal(await count(ctx), 0);
  });

  test('D36: a body that is not multipart: 400 validation_error', async () => {
    const ctx = await setupDoor();
    const csv = toCsv([HEADER, guestRow('Rafaela Oduya')]);
    expectError(await rawBody('POST', importPath(ctx), { token: ctx.owner.token, contentType: 'text/csv', body: csv }), 400, 'validation_error');
    expectError(await api('POST', importPath(ctx), { token: ctx.owner.token, body: { file: csv } }), 400, 'validation_error');
    expectError(await api('POST', importPath(ctx), { token: ctx.owner.token }), 400, 'validation_error');
    assert.equal(await count(ctx), 0);
  });

  test('the file is read as CSV whatever its file name or declared type says', async () => {
    const ctx = await setupDoor();
    const res = await run(ctx, toCsv([HEADER, guestRow('Mattias Onwuachi')]), { filename: 'guests.bin', type: 'application/octet-stream' });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.imported, 1);
  });
});

describe('CSV import: stock', () => {
  test('more valid rows than remaining: 409 sold_out and nothing is created', async () => {
    const ctx = await setupDoor({ quantity: 3 });
    const rows = [guestRow('Aurelia Bjornstad'), guestRow('Kofi Marchetti'), guestRow('Lina Oyelowo'), guestRow('Piotr Aguinaldo')];
    expectError(await run(ctx, toCsv([HEADER, ...rows])), 409, 'sold_out');
    assert.equal(await count(ctx), 0);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 3);
  });

  test('only valid rows count against remaining, and an exact fit is imported', async () => {
    const ctx = await setupDoor({ quantity: 3 });
    const rows = [
      guestRow('Sunniva Okpara'), ['bad-email', 'Tomasz Ferreira', 'General Admission'], guestRow('Inaya Blomqvist'),
      guestRow('Rurik Mwangi', 'No Such Type'), guestRow('Delia Stavros'),
    ];
    const res = await run(ctx, toCsv([HEADER, ...rows]));
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.imported, 3);
    assert.deepEqual(res.body.errors.map((e) => e.row).sort(), [2, 4]);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 0);
    expectError(await run(ctx, toCsv([HEADER, guestRow('Wendell Achebe')])), 409, 'sold_out');
    assert.equal(await count(ctx), 3);
  });

  test('tickets already sold count: an import that no longer fits is refused', async () => {
    const ctx = await setupDoor({ quantity: 3 });
    const buyer = await registerUser();
    await buyTickets(buyer.token, ctx.event.id, ctx.ticketType.id, 2);
    expectError(await run(ctx, toCsv([HEADER, guestRow('Odalys Brennan'), guestRow('Jarrah Vukovic')])), 409, 'sold_out');
    assert.equal(await count(ctx), 2);
    const fits = await run(ctx, toCsv([HEADER, guestRow('Odalys Brennan')]));
    assert.equal(fits.status, 200, brief(fits));
  });

  test('one ticket type over its remaining refuses the whole file, the other types included', async () => {
    const ctx = await setupDoor({ quantity: 5 });
    const small = await createTicketType(ctx.owner.token, ctx.org.id, ctx.event.id, { name: 'Front Row', quantity: 1 });
    const rows = [guestRow('Iskander Holm'), guestRow('Paloma Ncube', 'Front Row'), guestRow('Quentin Arslan', 'Front Row')];
    expectError(await run(ctx, toCsv([HEADER, ...rows])), 409, 'sold_out');
    assert.equal(await count(ctx), 0);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 5);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, small.id), 1);
  });
});

describe('CSV import: size limits', () => {
  const manyRows = (n) => toCsv([HEADER, ...Array.from({ length: n }, (_, i) => guestRow(`Invited Guest ${i + 1}`))]);

  test('exactly 1,000 data rows are imported', async () => {
    const ctx = await setupDoor({ quantity: 1500 });
    const res = await run(ctx, manyRows(1000));
    assert.equal(res.status, 200, brief(res));
    assertImported(res, 1000);
    assert.equal(await remainingOf(ctx.owner.token, ctx.org.id, ctx.event.id, ctx.ticketType.id), 500);
  });

  test('1,001 data rows: 413 payload_too_large and nothing is created', async () => {
    const ctx = await setupDoor({ quantity: 1500 });
    expectError(await run(ctx, manyRows(1001)), 413, 'payload_too_large');
    assert.equal(await count(ctx), 0);
  });

  test('a file of 1,048,577 bytes: 413 payload_too_large', async () => {
    const ctx = await setupDoor();
    const head = toCsv([HEADER, guestRow('Evander Lindqvist')]);
    const text = head + 'x'.repeat(1_048_577 - Buffer.byteLength(head));
    assert.equal(Buffer.byteLength(text), 1_048_577);
    expectError(await run(ctx, text), 413, 'payload_too_large');
    assert.equal(await count(ctx), 0);
  });

  test('a file of exactly 1,048,576 bytes is not too large', async () => {
    const ctx = await setupDoor();
    const good = guestRow('Marguerite Osei');
    const head = toCsv([HEADER, good]);
    const filler = `filler@example.org,${'n'.repeat(1_048_576 - Buffer.byteLength(head) - 38)},General Admission\n`;
    const text = head + filler;
    assert.equal(Buffer.byteLength(text), 1_048_576);
    const res = await run(ctx, text);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.imported, 1);
    assert.deepEqual(res.body.errors.map((e) => e.row), [2]);
  });
});
