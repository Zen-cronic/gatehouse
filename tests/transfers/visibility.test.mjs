// Addendum B part 4, "Who sees the code": what the buyer still sees of a ticket
// they passed on (the order detail and their order list), and what the org's
// attendee list and CSV export show after a transfer.
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { exportCsv } from '../helpers/door.mjs';
import { getOrder } from '../helpers/orders.mjs';
import {
  attendees, brief, differentCode, hasCode, leaks, mustTransfer, readTicket, sameCode, transferWorld,
} from '../helpers/transfers.mjs';

describe('after a transfer: what the buyer and the org see', () => {
  let w;
  let friend;
  let nobody;
  let passed;
  let passedToNobody;
  let returned;
  let kept;
  let friendCode;
  let orgList;

  before(async () => {
    w = await transferWorld({ tickets: 5 });
    [passed, passedToNobody, returned, ...kept] = w.tickets;
    friend = await registerUser({ name: 'Leocadia Fairweather' });
    nobody = `nobody-${friend.email}`;
    await mustTransfer(w.buyer.token, passed.id, friend.email);
    await mustTransfer(w.buyer.token, passedToNobody.id, nobody);
    await mustTransfer(w.buyer.token, returned.id, friend.email);
    await mustTransfer(friend.token, returned.id, w.buyer.email);
    friendCode = (await readTicket(friend.token, passed.id)).code;
    orgList = await attendees(w.owner.token, w.org.id, w.event.id);
  });

  const orgTicket = (id) => orgList.find((t) => t.id === id);
  const newCodes = () => [friendCode, orgTicket(passedToNobody.id).code];

  // The rules for the tickets of the buyer's order, wherever they are listed.
  function checkBuyerTickets(tickets, where) {
    assert.deepEqual(tickets.map((t) => t.id).sort(), w.tickets.map((t) => t.id).sort(), `${where} lists every ticket of the order`);
    const byId = Object.fromEntries(tickets.map((t) => [t.id, t]));
    assert.equal(byId[passed.id].holder_email, friend.email, `${where} shows the new holder`);
    assert.equal(byId[passedToNobody.id].holder_email, nobody, `${where} shows a new holder who has no account`);
    assert.ok(!('code' in byId[passed.id]), `${where}: a ticket someone else holds has no code`);
    assert.ok(!('code' in byId[passedToNobody.id]), `${where}: a ticket sent to an address with no account has no code`);
    assert.ok(byId[passed.id].transfer_count === 1, `${where} shows transfer_count 1`);
    for (const t of kept) {
      assert.equal(byId[t.id].holder_email, w.buyer.email);
      sameCode(byId[t.id].code, t.code, `${where}: a ticket the buyer still holds keeps its code`);
    }
    assert.equal(byId[returned.id].holder_email, w.buyer.email);
    assert.ok(hasCode(byId[returned.id]), `${where}: a ticket that came back to the buyer shows its code again`);
    differentCode(byId[returned.id].code, returned.code, `${where}: the ticket that came back has a new code`);
    sameCode(byId[returned.id].code, orgTicket(returned.id).code, `${where}: it is the code the org has for it`);
    assert.ok(byId[returned.id].transfer_count === 2, `${where} shows transfer_count 2 for the ticket that came back`);
  }

  test('T17: GET /api/orders/{orderId} shows the buyer every ticket, with holder_email and without code once someone else holds it', async () => {
    const res = await getOrder(w.buyer.token, w.order.id);
    assert.ok(res.status === 200, brief(res));
    assert.equal(res.body.order.id, w.order.id);
    assert.equal(res.body.order.user_id, w.buyer.user.id);
    assert.equal(res.body.order.status, 'paid');
    checkBuyerTickets(res.body.tickets, 'the order detail');
    for (const code of newCodes()) assert.ok(!leaks(res, code), 'the order detail does not carry a code issued to someone else');
  });

  test('T17: GET /api/me/orders never carries a code issued to someone else', async () => {
    const res = await api('GET', '/api/me/orders?limit=100', { token: w.buyer.token });
    assert.ok(res.status === 200, brief(res));
    assert.ok(res.body.items.some((o) => (o.id ?? o.order?.id) === w.order.id), 'the order is in the list');
    for (const code of newCodes()) assert.ok(!leaks(res, code), 'the order list does not carry a code issued to someone else');
  });

  test('T17: GET /api/me/orders shows the buyer every ticket of the order, under the same rules', async () => {
    const res = await api('GET', '/api/me/orders?limit=100', { token: w.buyer.token });
    assert.ok(res.status === 200, brief(res));
    const item = res.body.items.find((o) => (o.id ?? o.order?.id) === w.order.id);
    assert.ok(item, 'the order is in the list');
    assert.ok(Array.isArray(item.tickets), 'the order in the list carries its tickets');
    checkBuyerTickets(item.tickets, 'the order list');
  });

  test('T17: the new holder is not shown the order of a ticket they were given', async () => {
    const res = await getOrder(friend.token, w.order.id);
    assert.ok(res.status === 404 && res.body?.error?.code === 'not_found', `expected 404 not_found, got ${brief(res)}`);
    const mine = await api('GET', '/api/me/orders?limit=100', { token: friend.token });
    assert.ok(mine.status === 200, brief(mine));
    assert.ok(mine.body.items.length === 0, 'the order list of the new holder is empty');
  });

  test('T18: the attendee list shows the current holder of each ticket', async () => {
    assert.equal(orgList.length, w.tickets.length);
    assert.equal(orgTicket(passed.id).holder_email, friend.email);
    assert.equal(orgTicket(passedToNobody.id).holder_email, nobody);
    assert.equal(orgTicket(returned.id).holder_email, w.buyer.email);
    for (const t of kept) assert.equal(orgTicket(t.id).holder_email, w.buyer.email);
    assert.ok(orgTicket(passed.id).transfer_count === 1, 'the attendee list shows transfer_count 1');
    sameCode(orgTicket(passed.id).code, friendCode, 'the attendee list shows the code the new holder has');
    const asStaff = await attendees(w.staff.token, w.org.id, w.event.id);
    assert.equal(asStaff.find((t) => t.id === passed.id).holder_email, friend.email, 'staff see the same holder');
  });

  test('T18: ?q= finds a transferred ticket by its new holder and no longer by the old one', async () => {
    const byNew = await attendees(w.owner.token, w.org.id, w.event.id, `?q=${encodeURIComponent(friend.email)}`);
    assert.ok(byNew.some((t) => t.id === passed.id), 'found by the new holder email');
    assert.ok(byNew.some((t) => t.id === passedToNobody.id), 'the address with no account contains the same text and is found too');
    const byOld = await attendees(w.owner.token, w.org.id, w.event.id, `?q=${encodeURIComponent(w.buyer.email)}`);
    assert.ok(!byOld.some((t) => t.id === passed.id), 'not found by the previous holder email');
    assert.deepEqual(byOld.map((t) => t.id).sort(), [returned, ...kept].map((t) => t.id).sort(), 'the buyer is found for the tickets they hold now');
  });

  test('T18 D30: the CSV export shows the current holder and no code, old or new', async () => {
    const out = await exportCsv(w.owner.token, w.org.id, w.event.id);
    assert.ok(out.res.status === 200, brief(out.res));
    const byId = Object.fromEntries(out.records.map((r) => [r.ticket_id, r]));
    assert.equal(out.records.length, w.tickets.length);
    assert.equal(byId[passed.id].email, friend.email);
    assert.equal(byId[passedToNobody.id].email, nobody);
    assert.equal(byId[returned.id].email, w.buyer.email);
    for (const t of kept) assert.equal(byId[t.id].email, w.buyer.email);
    for (const t of w.tickets) assert.equal(byId[t.id].status, 'valid');
    assert.ok(!out.header.includes('code'), 'the export has no code column');
    for (const t of w.tickets) assert.ok(!leaks(out.res, t.code), 'no code issued with the order is in the export');
    for (const t of orgList) assert.ok(!leaks(out.res, t.code), 'no current code is in the export');
  });
});
