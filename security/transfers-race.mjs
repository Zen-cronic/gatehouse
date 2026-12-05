// Ticket transfers, scenario 6: the limit of 3 transfers under concurrency.
// Run: BASE_URL=http://localhost:8190 node security/transfers-race.mjs
import { setTimeout as sleep } from 'node:timers/promises';
import {
  api, registerUser, record, summary, st, transfer, attendees, ownerView,
  makeWorld, buy, mustTransfer, together, tally, uniq,
} from './transfers-lib.mjs';
import { hookUrl } from '../tests/helpers/webhooks.mjs';

const N = Number(process.env.RACE_N || 40);
const ROUNDS = Number(process.env.RACE_ROUNDS || 6);

const world = await makeWorld({ teams: false, quantity: 600 });
const { owner, org, event } = world;
const hook = await api('POST', `/api/orgs/${org.id}/webhooks`, { token: owner.token, body: { url: hookUrl('/transfers-race'), events: ['ticket.transferred'] } });

// Registered users to pass tickets between.
const people = await together(N + 3, (i) => registerUser({ name: `Racer ${String.fromCharCode(65 + (i % 26))}${i} Okonjo-Varela` }));
const [a, b, c] = people;
const crowd = people.slice(3);
const byEmail = new Map(people.map((p) => [p.email, p]));

let wins = 0;
const count = (list) => {
  const ok = list.filter((r) => r.status === 200).length;
  wins += ok;
  return ok;
};
const servers = (list) => list.filter((r) => r.status >= 500 || r.status === 429).length;

async function ticketAt(countWanted) {
  const t = (await buy(world, a, 1)).tickets[0];
  let holder = a;
  const order = [b, a, b];
  for (let i = 0; i < countWanted; i += 1) {
    await mustTransfer(holder, t.id, order[i].email);
    wins += 1;
    holder = order[i];
  }
  return { id: t.id, holder };
}

// Part A: many transfers at once at the 3rd step, then many at once at the 4th.
for (let round = 1; round <= ROUNDS; round += 1) {
  const { id, holder } = await ticketAt(2);
  const third = await together(N, (i) => transfer(holder.token, id, { to_email: crowd[i].email }));
  const ok3 = count(third);
  const row3 = await ownerView(world, id);
  const others = third.filter((r) => r.status !== 200);
  const othersFine = others.every((r) => r.status === 404 || (r.status === 409 && r.body?.error?.code === 'transfer_limit_reached'));
  const winner = third.find((r) => r.status === 200)?.body?.ticket?.holder_email;
  record(`S6.a${round}`, ok3 === 1 && row3.transfer_count === 3 && othersFine && servers(third) === 0 && row3.holder_email === winner,
    `${N} transfers at once at the 3rd step: exactly one wins`, `${JSON.stringify(tally(third))}, transfer_count ${row3.transfer_count}, holder is the winner's recipient: ${row3.holder_email === winner}`);

  const last = byEmail.get(row3.holder_email);
  if (!last) { record(`S6.b${round}`, false, 'the holder after the race is one of the recipients', 'holder not found'); continue; }
  // Targets never include the holder's own address (that is a 400, which comes before the 409).
  const rest = crowd.filter((p) => p !== last);
  const fourth = await together(N, (i) => transfer(last.token, id, { to_email: i % 2 ? rest[i % rest.length].email : `${uniq('late')}@example.org` }));
  const ok4 = count(fourth);
  const row4 = await ownerView(world, id);
  record(`S6.b${round}`, ok4 === 0 && fourth.every((r) => r.status === 409 && r.body?.error?.code === 'transfer_limit_reached') && row4.transfer_count === 3 && row4.holder_email === row3.holder_email && row4.code === row3.code,
    `${N} transfers at once at the 4th step: all refused, nothing changes`, `${JSON.stringify(tally(fourth))}, transfer_count ${row4.transfer_count}, holder unchanged: ${row4.holder_email === row3.holder_email}, code unchanged: ${row4.code === row3.code}`);
}

// Part B: a chain race at the limit. The ticket is at 2 and held by `holder`; the
// next holders fire their own transfers before and while the 3rd one lands.
for (let round = 1; round <= ROUNDS; round += 1) {
  const { id, holder } = await ticketAt(2);
  const ring = [holder, c, crowd[0], crowd[1]];
  const shots = [];
  for (let i = 0; i < N * 2; i += 1) {
    const from = ring[i % ring.length];
    const to = ring[(i + 1) % ring.length];
    shots.push((async () => {
      await sleep(Math.floor(Math.random() * 25));
      return transfer(from.token, id, { to_email: to.email });
    })());
    if (i % 4 === 3) {
      shots.push((async () => {
        await sleep(Math.floor(Math.random() * 25));
        return transfer(to.token, id, { to_email: holder.email });
      })());
    }
  }
  const res = await Promise.all(shots);
  const ok = count(res);
  const row = await ownerView(world, id);
  // A 400 here is a transfer to the caller's own address, which the ring produces on purpose.
  record(`S6.c${round}`, ok === 1 && row.transfer_count === 3 && servers(res) === 0,
    `${res.length} staggered transfers by four users in a ring at the 3rd step: the count stops at 3`, `${JSON.stringify(tally(res))}, transfer_count ${row.transfer_count}`);
}

// Part C: ping-pong from zero. Two holders pass the ticket back and forth as fast as they can.
for (let round = 1; round <= ROUNDS; round += 1) {
  const { id } = await ticketAt(0);
  const shots = [];
  for (let wave = 0; wave < 6; wave += 1) {
    for (let i = 0; i < 10; i += 1) {
      shots.push((async () => { await sleep(wave * 8 + Math.floor(Math.random() * 6)); return transfer(a.token, id, { to_email: b.email }); })());
      shots.push((async () => { await sleep(wave * 8 + Math.floor(Math.random() * 6)); return transfer(b.token, id, { to_email: a.email }); })());
    }
  }
  const res = await Promise.all(shots);
  const ok = count(res);
  const row = await ownerView(world, id);
  record(`S6.d${round}`, ok === row.transfer_count && row.transfer_count <= 3 && servers(res) === 0,
    `${res.length} ping-pong transfers between two users from zero: successes equal the count, never above 3`, `${JSON.stringify(tally(res))}, transfer_count ${row.transfer_count}`);
}

// Every ticket of the event, once more.
const rows = await attendees(owner.token, org.id, event.id);
const over = rows.filter((r) => r.transfer_count > 3);
record('S6.all', over.length === 0, 'no ticket of the event has a transfer_count above 3', `tickets ${rows.length}, max transfer_count ${Math.max(...rows.map((r) => r.transfer_count))}, above 3: ${over.length}`);
record('S6.sum', rows.reduce((s, r) => s + r.transfer_count, 0) === wins, 'the sum of transfer_count equals the number of 200 answers (no lost or extra transfer)', `sum ${rows.reduce((s, r) => s + r.transfer_count, 0)}, 200 answers ${wins}`);
const codes = new Set(rows.map((r) => r.code));
record('S6.codes', codes.size === rows.length, 'every ticket still has its own code', `tickets ${rows.length}, distinct codes ${codes.size}`);

// One logical ticket.transferred event per successful transfer.
if (hook.status === 201) {
  let ids = new Set();
  const deadline = Date.now() + 25000;
  for (;;) {
    ids = new Set();
    let cursor = null;
    for (let page = 0; page < 100; page += 1) {
      const d = await api('GET', `/api/orgs/${org.id}/webhooks/${hook.body.webhook.id}/deliveries?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token: owner.token });
      if (d.status !== 200) break;
      for (const it of d.body.items) if (it.event_type === 'ticket.transferred') ids.add(it.event_id);
      cursor = d.body.next_cursor;
      if (!cursor) break;
    }
    if (ids.size >= wins || Date.now() > deadline) break;
    await sleep(1000);
  }
  record('S6.hook', ids.size === wins, 'one ticket.transferred event per successful transfer in the delivery history', `distinct events ${ids.size}, 200 answers ${wins}`);
} else record('S6.hook', null, 'webhook could not be registered', st(hook));

summary('transfers-race');
