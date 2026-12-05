// Addendum B part 2, new fields: `fee_cents` on ticket types and
// `tax_rate_bps` on events. Ranges, defaults, PATCH, and the public view.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { createEvent, createOrg, createTicketType, registerUser } from '../helpers/fixtures.mjs';
import { brief, eventPath, expectErr, pricedEvent, ticketTypePath } from '../helpers/pricing.mjs';

async function draft() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  const event = await createEvent(owner.token, org.id);
  return { owner, org, event };
}

const BAD_INTEGERS = [
  ['a string', '100'],
  ['a decimal', 10.5],
  ['null', null],
  ['a boolean', true],
  ['a list', [100]],
  ['an object', { cents: 100 }],
];

describe('fee_cents on ticket types', () => {
  test('defaults to 0 on create', async () => {
    const w = await draft();
    const res = await api('POST', `${eventPath(w.org.id, w.event.id)}/ticket-types`, {
      token: w.owner.token, body: { name: 'Balcony', price_cents: 1500, quantity: 5 },
    });
    assert.equal(res.status, 201, brief(res));
    assert.equal(res.body.ticket_type.fee_cents, 0, brief(res));
  });

  for (const fee of [0, 1, 375, 100000000]) {
    test(`accepts ${fee} on create and returns it`, async () => {
      const w = await draft();
      const res = await api('POST', `${eventPath(w.org.id, w.event.id)}/ticket-types`, {
        token: w.owner.token, body: { name: 'Balcony', price_cents: 1500, quantity: 5, fee_cents: fee },
      });
      assert.equal(res.status, 201, brief(res));
      assert.equal(res.body.ticket_type.fee_cents, fee, brief(res));
    });
  }

  for (const [label, fee] of [['-1', -1], ['100,000,001', 100000001], ...BAD_INTEGERS]) {
    test(`rejects ${label} on create with 400 validation_error`, async () => {
      const w = await draft();
      const res = await api('POST', `${eventPath(w.org.id, w.event.id)}/ticket-types`, {
        token: w.owner.token, body: { name: 'Balcony', price_cents: 1500, quantity: 5, fee_cents: fee },
      });
      expectErr(res, 400, 'validation_error');
    });
  }

  test('PATCH sets it, changes only it, and keeps the rest', async () => {
    const w = await draft();
    const tt = await createTicketType(w.owner.token, w.org.id, w.event.id, { price_cents: 1500, fee_cents: 100 });
    const res = await api('PATCH', ticketTypePath(w.org.id, w.event.id, tt.id), { token: w.owner.token, body: { fee_cents: 250 } });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.ticket_type.fee_cents, 250, brief(res));
    assert.equal(res.body.ticket_type.price_cents, 1500, brief(res));
    const other = await api('PATCH', ticketTypePath(w.org.id, w.event.id, tt.id), { token: w.owner.token, body: { price_cents: 900 } });
    assert.equal(other.body.ticket_type.fee_cents, 250, `a PATCH without fee_cents keeps it, ${brief(other)}`);
  });

  for (const [label, fee] of [['-1', -1], ['100,000,001', 100000001], ...BAD_INTEGERS]) {
    test(`PATCH rejects ${label} with 400 validation_error and changes nothing`, async () => {
      const w = await draft();
      const tt = await createTicketType(w.owner.token, w.org.id, w.event.id, { fee_cents: 100 });
      const res = await api('PATCH', ticketTypePath(w.org.id, w.event.id, tt.id), { token: w.owner.token, body: { fee_cents: fee } });
      expectErr(res, 400, 'validation_error');
      const read = await api('GET', eventPath(w.org.id, w.event.id), { token: w.owner.token });
      assert.equal(read.body.ticket_types.find((t) => t.id === tt.id).fee_cents, 100, brief(read));
    });
  }
});

describe('tax_rate_bps on events', () => {
  test('defaults to 0 on create', async () => {
    const w = await draft();
    assert.equal(w.event.tax_rate_bps, 0);
  });

  for (const bps of [0, 1, 1300, 2500]) {
    test(`accepts ${bps} on create and returns it`, async () => {
      const owner = await registerUser();
      const org = await createOrg(owner.token);
      const event = await createEvent(owner.token, org.id, { tax_rate_bps: bps });
      assert.equal(event.tax_rate_bps, bps);
    });
  }

  for (const [label, bps] of [['-1', -1], ['2,501', 2501], ...BAD_INTEGERS]) {
    test(`rejects ${label} on create with 400 validation_error`, async () => {
      const owner = await registerUser();
      const org = await createOrg(owner.token);
      const res = await api('POST', `/api/orgs/${org.id}/events`, {
        token: owner.token,
        body: {
          title: 'Harbour Lights Concert', description: '', timezone: 'America/Toronto',
          starts_at_local: '2027-06-12T19:00', ends_at_local: '2027-06-12T22:00', tax_rate_bps: bps,
        },
      });
      expectErr(res, 400, 'validation_error');
    });
  }

  test('PATCH sets it and keeps it on a later PATCH without it', async () => {
    const w = await draft();
    const res = await api('PATCH', eventPath(w.org.id, w.event.id), { token: w.owner.token, body: { tax_rate_bps: 1300 } });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.event.tax_rate_bps, 1300, brief(res));
    const other = await api('PATCH', eventPath(w.org.id, w.event.id), { token: w.owner.token, body: { title: 'Renamed Evening' } });
    assert.equal(other.body.event.tax_rate_bps, 1300, brief(other));
  });

  for (const [label, bps] of [['-1', -1], ['2,501', 2501], ...BAD_INTEGERS]) {
    test(`PATCH rejects ${label} with 400 validation_error and changes nothing`, async () => {
      const owner = await registerUser();
      const org = await createOrg(owner.token);
      const event = await createEvent(owner.token, org.id, { tax_rate_bps: 500 });
      const res = await api('PATCH', eventPath(org.id, event.id), { token: owner.token, body: { tax_rate_bps: bps } });
      expectErr(res, 400, 'validation_error');
      const read = await api('GET', eventPath(org.id, event.id), { token: owner.token });
      assert.equal(read.body.event.tax_rate_bps, 500, brief(read));
    });
  }
});

describe('buyers see the full price before ordering', () => {
  test('public event detail shows tax_rate_bps and each ticket type fee_cents', async () => {
    const w = await pricedEvent({ tax_rate_bps: 1300, types: [{ price_cents: 2500, fee_cents: 150 }, { price_cents: 0 }] });
    const res = await api('GET', `/api/events/${w.event.id}`);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.event.tax_rate_bps, 1300, brief(res));
    const fees = Object.fromEntries(res.body.ticket_types.map((t) => [t.id, t.fee_cents]));
    assert.deepEqual(fees, { [w.types[0].id]: 150, [w.types[1].id]: 0 }, brief(res));
  });

  test('the public event list shows tax_rate_bps', async () => {
    const w = await pricedEvent({ tax_rate_bps: 2500 });
    const res = await api('GET', `/api/events?org=${w.org.slug}`);
    assert.equal(res.status, 200, brief(res));
    const ev = res.body.items.find((e) => e.id === w.event.id);
    assert.ok(ev, brief(res));
    assert.equal(ev.tax_rate_bps, 2500, brief(res));
  });

  test('the member view of the event shows both too', async () => {
    const w = await pricedEvent({ tax_rate_bps: 700, types: [{ fee_cents: 99 }] });
    const res = await api('GET', eventPath(w.org.id, w.event.id), { token: w.owner.token });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.event.tax_rate_bps, 700, brief(res));
    assert.equal(res.body.ticket_types[0].fee_cents, 99, brief(res));
  });
});
