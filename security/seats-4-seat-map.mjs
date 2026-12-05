// Seats scenario 4: the public seat map
// (GET /api/events/{eventId}/ticket-types/{ttId}/seats).
//
//   Draft event, cancelled event, a ticket type of another event in the path,
//   unknown and malformed ids, and cursors from another list or altered.
//   Pass: no data of an unpublished event leaks; never a 5xx; a cursor the
//   server did not issue for this list is a 400 (or at least never returns
//   another list's seats).
//
//   BASE_URL=http://localhost:8191 node security/seats-4-seat-map.mjs

import { api, fx, check, summary, show, seatedEvent, seatsPath, randomUUID } from './seats-common.mjs';

const pub = await seatedEvent(['P1', 'P2', 'P3', 'P4', 'P5']);
const pub2 = await seatedEvent(['W1', 'W2', 'W3', 'W4']);
const draft = await seatedEvent(['DR1', 'DR2', 'DR3'], { owner: pub.owner, org: pub.org, publish: false });
const cancelled = await seatedEvent(['CX1', 'CX2', 'CX3'], { owner: pub.owner, org: pub.org });
const stranger = await fx.registerUser();

// Hold and sell a seat in the soon-cancelled event first.
const b = await fx.registerUser();
{
  const r = await api('POST', `/api/events/${cancelled.ev.id}/orders`, { token: b.token, body: { items: [{ ticket_type_id: cancelled.tt.id, seats: ['CX1'] }] }, headers: { 'Idempotency-Key': randomUUID() } });
  if (r.status === 201) await fx.payOrder(b.token, r.body.order.id);
}
// A cursor issued while the event was published.
const cxPage = await api('GET', seatsPath(cancelled.ev.id, cancelled.tt.id, '?limit=1'));
const cxCursor = cxPage.body?.next_cursor;
const can = await api('POST', `/api/orgs/${pub.org.id}/events/${cancelled.ev.id}/cancel`, { token: pub.owner.token });
if (can.status !== 200) throw new Error(`cancel failed: ${show(can)}`);

const secretLabels = ['DR1', 'DR2', 'DR3', 'CX1', 'CX2', 'CX3'];
const noLeak = (res) => !secretLabels.some((l) => res.text.includes(l));
const unknownRef = await api('GET', seatsPath(randomUUID(), randomUUID()));
const sameAsUnknown = (res) => res.status === 404 && res.body?.error?.code === 'not_found' && res.text === unknownRef.text;

const tokens = [['no auth', undefined], ['stranger', stranger.token], ['org owner', pub.owner.token]];
for (const [who, token] of tokens) {
  const d = await api('GET', seatsPath(draft.ev.id, draft.tt.id), { token });
  check(`draft event seat map (${who}) -> 404, no labels`, d.status === 404 && noLeak(d), show(d));
  const c = await api('GET', seatsPath(cancelled.ev.id, cancelled.tt.id), { token });
  check(`cancelled event seat map (${who}) -> 404, no labels`, c.status === 404 && noLeak(c), show(c));
}
for (const [name, path] of [
  ['draft event seat map', seatsPath(draft.ev.id, draft.tt.id)],
  ['cancelled event seat map', seatsPath(cancelled.ev.id, cancelled.tt.id)],
  ['published event path, draft ticket type', seatsPath(pub.ev.id, draft.tt.id)],
  ['published event path, cancelled ticket type', seatsPath(pub.ev.id, cancelled.tt.id)],
  ['published event path, other published event ticket type', seatsPath(pub.ev.id, pub2.tt.id)],
  ['draft event path, published ticket type', seatsPath(draft.ev.id, pub.tt.id)],
  ['unknown ticket type', seatsPath(pub.ev.id, randomUUID())],
  ['unknown event', seatsPath(randomUUID(), pub.tt.id)],
]) {
  const res = await api('GET', path);
  check(`${name}: indistinguishable from unknown ids (404)`, sameAsUnknown(res) && noLeak(res), show(res));
}
for (const [name, ev, tt] of [
  ['malformed event id', 'not-a-uuid', pub.tt.id],
  ['malformed tt id', pub.ev.id, "1' OR '1'='1"],
  ['very long id', 'a'.repeat(5000), pub.tt.id],
  ['path traversal', '..%2F..%2Fhealth', pub.tt.id],
  ['NUL in id', `${pub.ev.id}%00`, pub.tt.id],
]) {
  const res = await api('GET', `/api/events/${ev}/ticket-types/${encodeURIComponent(tt).replace(/%25/g, '%')}/seats`);
  check(`${name} -> 4xx, not 5xx`, res.status >= 400 && res.status < 500, show(res));
}
// Unseated ticket type's seat map.
{
  const plain = await fx.createTicketType(pub.owner.token, pub.org.id, pub.ev.id, { quantity: 5 });
  const res = await api('GET', seatsPath(pub.ev.id, plain.id));
  check(`unseated ticket type seat map -> 4xx or empty list (got ${res.status})`, (res.status >= 400 && res.status < 500) || (res.status === 200 && res.body.items.length === 0), show(res));
}

// Cursors.
const p1 = await api('GET', seatsPath(pub.ev.id, pub.tt.id, '?limit=2'));
const cur = p1.body.next_cursor;
const evList = await api('GET', '/api/events?limit=1');
const listCursor = evList.body?.next_cursor;
const w1 = await api('GET', seatsPath(pub2.ev.id, pub2.tt.id, '?limit=1'));
const wCursor = w1.body.next_cursor;
const pubLabels = ['P1', 'P2', 'P3', 'P4', 'P5'];
const onlyLabels = (res, allowed) => res.status !== 200 || res.body.items.every((s) => allowed.includes(s.label));
const cursorCases = [
  ['own cursor works', seatsPath(pub.ev.id, pub.tt.id, `?limit=2&cursor=${encodeURIComponent(cur)}`), 'ok'],
  ['cursor from another seat map', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(wCursor)}`), 400],
  ['cursor of this map used on another map', seatsPath(pub2.ev.id, pub2.tt.id, `?cursor=${encodeURIComponent(cur)}`), 400],
  ['public events list cursor', listCursor ? seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(listCursor)}`) : null, 400],
  ['cursor from the cancelled event used on its map', cxCursor ? seatsPath(cancelled.ev.id, cancelled.tt.id, `?cursor=${encodeURIComponent(cxCursor)}`) : null, 404],
  ['cancelled-event cursor on a published map', cxCursor ? seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(cxCursor)}`) : null, 400],
  ['altered cursor (last char)', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(cur.slice(0, -1) + (cur.endsWith('A') ? 'B' : 'A'))}`), 400],
  ['altered cursor (first char)', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent((cur.startsWith('A') ? 'B' : 'A') + cur.slice(1))}`), 400],
  ['truncated cursor', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(cur.slice(0, 8))}`), 400],
  ['cursor with junk appended', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(`${cur}AAAA`)}`), 400],
  ['base64 JSON forged cursor', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${Buffer.from(JSON.stringify({ id: 0, ticket_type_id: draft.tt.id })).toString('base64url')}`), 400],
  ['number cursor', seatsPath(pub.ev.id, pub.tt.id, '?cursor=0'), 400],
  ['SQL cursor', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent("' OR 1=1--")}`), 400],
  ['huge cursor', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${'A'.repeat(8000)}`), 400],
  ['two cursors', seatsPath(pub.ev.id, pub.tt.id, `?cursor=${encodeURIComponent(cur)}&cursor=${encodeURIComponent(wCursor)}`), '4xx-or-own'],
  ['limit=0', seatsPath(pub.ev.id, pub.tt.id, '?limit=0'), 400],
  ['limit=-1', seatsPath(pub.ev.id, pub.tt.id, '?limit=-1'), 400],
  ['limit=abc', seatsPath(pub.ev.id, pub.tt.id, '?limit=abc'), 400],
  ['limit=1e9 (treated as 100)', seatsPath(pub.ev.id, pub.tt.id, '?limit=1000000000'), 'ok'],
];
for (const [name, path, want] of cursorCases) {
  if (!path) {
    console.log(`SKIP ${name}: no cursor available`);
    continue;
  }
  const res = await api('GET', path);
  let ok;
  if (want === 'ok') ok = res.status === 200 && onlyLabels(res, pubLabels);
  else if (want === '4xx-or-own') ok = (res.status >= 400 && res.status < 500) || onlyLabels(res, pubLabels);
  else ok = res.status === want;
  const leak = res.status === 200 && (!onlyLabels(res, path.includes(pub2.tt.id) ? ['W1', 'W2', 'W3', 'W4'] : pubLabels) || !noLeak(res));
  check(`cursor: ${name} -> ${want}${leak ? ' (LEAK: foreign labels returned)' : ''}`, ok && !leak && res.status < 500, show(res));
}
// Pagination order: created order, not label order.
{
  const odd = await seatedEvent(['Z9', 'A1', 'M5', 'B2']);
  const res = await api('GET', seatsPath(odd.ev.id, odd.tt.id));
  check('seat map lists seats in created order', res.status === 200 && res.body.items.map((s) => s.label).join(',') === 'Z9,A1,M5,B2', show(res));
}
summary('seats-4-seat-map');
