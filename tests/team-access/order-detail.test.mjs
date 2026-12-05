// Addendum A rules 8 and 9: order detail, pay and cancel for staff in teams, and buyers' own routes.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, expectError } from '../helpers/api.mjs';
import { payOrder } from '../helpers/fixtures.mjs';
import { EVENT_KEYS, SEES, USER_KEYS, brief, pending, teamWorld, walk } from '../helpers/team-money.mjs';

let w;

before(async () => {
  w = await teamWorld({ tickets: 1 });
});

const getOrder = (token, id) => api('GET', `/api/orders/${id}`, { token });

describe('order detail (rule 8)', () => {
  for (const who of USER_KEYS) {
    test(`rule 8: ${who} gets 200 on orders of events they see and 404 on the others`, async () => {
      for (const key of EVENT_KEYS) {
        const res = await getOrder(w.users[who].token, w.events[key].order.id);
        if (SEES[who].includes(key)) {
          assert.equal(res.status, 200, `${who} on a ${key} order: ${brief(res)}`);
          assert.equal(res.body.order.id, w.events[key].order.id);
        } else {
          expectError(res, 404, 'not_found');
        }
      }
    });
  }

  test('rule 8: paying a pending order of an event a member cannot see is 404, not 403', async () => {
    const p = await pending(w, 'music');
    expectError(await payOrder(w.users.memberSports.token, p.order.id), 404, 'not_found');
    expectError(await api('POST', `/api/orders/${p.order.id}/cancel`, { token: w.users.memberSports.token }), 404, 'not_found');
  });

  test('rule 8: paying a pending order of an event the member sees but did not buy is still 403', async () => {
    const p = await pending(w, 'none');
    expectError(await payOrder(w.users.memberSports.token, p.order.id), 403, 'forbidden');
    expectError(await api('POST', `/api/orders/${p.order.id}/cancel`, { token: w.users.memberSports.token }), 403, 'forbidden');
  });

  test('rule 8: the refused calls leave the order pending', async () => {
    const p = await pending(w, 'jazz');
    expectError(await payOrder(w.users.memberSports.token, p.order.id), 404, 'not_found');
    const res = await getOrder(p.buyer.token, p.order.id);
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.order.status, 'pending');
  });
});

describe("buyers' own orders and tickets (rule 9)", () => {
  test('rule 9: a member of Sports buys, reads and pays their own order on a Music event', async () => {
    const me = w.users.memberSports;
    const p = await pending(w, 'music', me);
    const read = await getOrder(me.token, p.order.id);
    assert.equal(read.status, 200, brief(read));
    const payRes = await payOrder(me.token, p.order.id);
    assert.equal(payRes.status, 200, brief(payRes));
    assert.equal(payRes.body.order.status, 'paid', brief(payRes));
    assert.equal(payRes.body.tickets.length, 1, brief(payRes));
    const after = await getOrder(me.token, p.order.id);
    assert.equal(after.status, 200, brief(after));
    assert.equal(after.body.tickets.length, 1, 'the buyer sees their own tickets');
  });

  test('rule 9: a member of Jazz cancels their own pending order on a Sports event', async () => {
    const me = w.users.memberJazz;
    const p = await pending(w, 'sports', me);
    const res = await api('POST', `/api/orders/${p.order.id}/cancel`, { token: me.token });
    assert.equal(res.status, 200, brief(res));
    assert.equal(res.body.order.status, 'cancelled', brief(res));
  });

  test('rule 9: /api/me/orders and /api/me/tickets list a member\'s purchases on events they cannot see', async () => {
    const me = w.users.leadMusic;
    const p = await pending(w, 'ottawa', me);
    const payRes = await payOrder(me.token, p.order.id);
    assert.equal(payRes.status, 200, brief(payRes));
    const orders = await walk(me.token, '/api/me/orders');
    assert.ok(orders.items.some((o) => o.id === p.order.id), 'the order is in /api/me/orders');
    const tickets = await walk(me.token, '/api/me/tickets');
    const ids = new Set(tickets.items.map((t) => t.id));
    assert.ok(payRes.body.tickets.every((t) => ids.has(t.id)), 'the tickets are in /api/me/tickets');
  });

  test('rule 9: the buyer of every fixture order still reads each of them', async () => {
    for (const key of EVENT_KEYS) {
      const res = await getOrder(w.buyer.token, w.events[key].order.id);
      assert.equal(res.status, 200, `buyer on the ${key} order: ${brief(res)}`);
    }
  });

  test('rule 9: the member who bought on a hidden event still has it out of the org order list', async () => {
    const me = w.users.memberJazz;
    const p = await pending(w, 'toronto', me);
    const list = await walk(me.token, `/api/orgs/${w.org.id}/orders`);
    assert.ok(!list.items.some((o) => o.id === p.order.id), 'the org list stays filtered by rule 8');
    const own = await getOrder(me.token, p.order.id);
    assert.equal(own.status, 200, brief(own));
  });
});
