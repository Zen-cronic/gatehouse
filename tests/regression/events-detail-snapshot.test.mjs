// Regression: an event detail shows the event and its ticket types as they
// were at one moment. Each round renames the event to "Round N" and then adds
// a ticket type "Tier N", so a detail that lists "Tier N" must show a title of
// round N or later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { createEvent, createOrg, createTicketType, publishEvent, registerUser } from '../helpers/fixtures.mjs';

const ROUNDS = 60;
const READERS = 8;

function check(res) {
  if (res.status !== 200) return `status ${res.status}`;
  const round = Number(res.body.event.title.replace('Round ', '')) || 0;
  const tiers = res.body.ticket_types.map((t) => Number(t.name.replace('Tier ', '')) || 0);
  const newest = Math.max(0, ...tiers);
  return newest > round ? `title round ${round} with tier ${newest}` : null;
}

async function race(read) {
  let done = false;
  const problems = [];
  const reader = async () => {
    while (!done) {
      const problem = check(await read());
      if (problem) problems.push(problem);
    }
  };
  return { problems, start: () => Array.from({ length: READERS }, reader), stop: () => { done = true; } };
}

for (const kind of ['member', 'public']) {
  test(`the ${kind} detail never shows a ticket type newer than the event it shows`, async () => {
    const owner = await registerUser({ name: 'Cosima Abernathy' });
    const org = await createOrg(owner.token, { name: 'Weir Street Players' });
    const event = await createEvent(owner.token, org.id, { title: 'Round 0' });
    await createTicketType(owner.token, org.id, event.id, { name: 'Tier 0' });
    await publishEvent(owner.token, org.id, event.id);
    const read = kind === 'member'
      ? () => api('GET', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token })
      : () => api('GET', `/api/events/${event.id}`);
    const r = await race(read);
    const readers = r.start();
    for (let n = 1; n <= ROUNDS; n += 1) {
      await api('PATCH', `/api/orgs/${org.id}/events/${event.id}`, { token: owner.token, body: { title: `Round ${n}` } });
      await createTicketType(owner.token, org.id, event.id, { name: `Tier ${n}` });
    }
    r.stop();
    await Promise.all(readers);
    assert.deepEqual(r.problems, []);
  });
}
