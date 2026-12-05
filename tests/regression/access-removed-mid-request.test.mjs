// Regression (F61, E10): a caller's access is built from one statement, so a
// request that runs while an owner removes the caller from the org, or changes
// their role, never pairs a membership of one moment with teams of another.
//
// Before the fix the pipeline read the membership, then the teams in a second
// statement. A removal in between deleted the team rows, the caller was built
// as "staff in no team", and that one request saw every event of the org:
// lists of another team's attendees and promo codes answered 200, and a
// refund of another team's order answered 403, which says the order exists.
//
// Each scenario runs 150 rounds per route, split over three tests so that no
// test comes near the per-test timeout on a busy machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { api, brief } from '../helpers/api.mjs';
import { addMember, buyTickets, createOrg, registerUser } from '../helpers/fixtures.mjs';
import { createTeam, createTeamEvent, mustAddTeamMember } from '../helpers/teams.mjs';

const ROUNDS_PER_TEST = 50;
const TESTS_PER_SCENARIO = 3;
const READS_PER_ROUTE = 6;

const isNotFound = (res) => res.status === 404 && res.body?.error?.code === 'not_found';

// One org with two root teams. The caller under test belongs to Music only;
// everything the routes below return belongs to Sports.
async function buildWorld() {
  const [owner, buyer] = await Promise.all([
    registerUser({ name: 'Marguerite Lindqvist' }),
    registerUser({ name: 'Anselm Drozdowski' }),
  ]);
  const org = await createOrg(owner.token, { name: 'Harbourfront Athletic and Arts' });
  const music = await createTeam(owner.token, org.id, 'Music');
  const sports = await createTeam(owner.token, org.id, 'Sports');
  const sportsEvent = await createTeamEvent(owner.token, org.id, sports.id, { title: 'Harbour Cup Final' });
  const musicEvent = await createTeamEvent(owner.token, org.id, music.id, { title: 'Brass on the Breakwater' });
  const sportsSale = await buyTickets(buyer.token, sportsEvent.event.id, sportsEvent.ticketType.id, 1);
  await buyTickets(buyer.token, musicEvent.event.id, musicEvent.ticketType.id, 1);

  const sportsId = sportsEvent.event.id;
  const eventPath = `/api/orgs/${org.id}/events/${sportsId}`;
  // `carriesSports` is what an answer looks like when the caller was let
  // through to Sports data. For a read under the Sports event, any 200 is.
  const any200 = (res) => res.status === 200;
  const routes = [
    { name: 'event detail', path: eventPath, carriesSports: any200 },
    { name: 'attendee list', path: `${eventPath}/attendees`, carriesSports: any200 },
    {
      name: 'org order list',
      path: `/api/orgs/${org.id}/orders?limit=100`,
      listsOnly: true,
      carriesSports: (res) => res.status === 200 && res.body.items.some((order) => order.event_id === sportsId),
    },
    {
      // An empty list is refused once the caller is through the gate, so
      // nothing is ever refunded: 400 for someone who may refund the order,
      // 403 for someone who sees it but may not, 404 for everyone else.
      name: 'refund of a Sports order',
      method: 'POST',
      path: `/api/orgs/${org.id}/orders/${sportsSale.order.id}/refunds`,
      body: { ticket_ids: [] },
      carriesSports: (res) => res.status !== 404,
    },
  ];
  // The promo routes came with Addendum B; on a build without them the list is an unknown route.
  const promoPath = `${eventPath}/promo-codes`;
  if ((await api('GET', promoPath, { token: owner.token })).status === 200) {
    const made = await api('POST', promoPath, {
      token: owner.token,
      body: { code: 'CUPFINAL10', discount_type: 'percent', discount_value: 10 },
    });
    assert.equal(made.status, 201, brief(made));
    routes.push({ name: 'promo code list', path: promoPath, carriesSports: any200 });
  }
  for (const route of routes) {
    const seen = await send(route, owner.token);
    assert.ok(isOwnerAnswer(route, seen), `the owner should get the Sports data from the ${route.name}: ${brief(seen)}`);
  }

  const member = async (role, name) => {
    const person = await registerUser({ name });
    const added = await addMember(owner.token, org.id, person.email, role);
    assert.equal(added.status, 201, brief(added));
    await mustAddTeamMember(owner.token, org.id, music.id, person.user.id);
    return { ...person, path: `/api/orgs/${org.id}/members/${person.user.id}` };
  };
  return {
    owner,
    org,
    music,
    routes,
    staff: await member('staff', 'Ottoline Vanterpool'),
    deputy: await member('owner', 'Cornelius Abernathy-Ruiz'),
  };
}

let shared;
const world = () => (shared ??= buildWorld());

// What an owner gets: the Sports data, or the refusal of the empty refund list.
const isOwnerAnswer = (route, res) => route.carriesSports(res) && res.status === (route.method ? 400 : 200);

function send(route, token) {
  if (!route.method) return api('GET', route.path, { token });
  return api(route.method, route.path, { token, body: route.body, headers: { 'idempotency-key': randomUUID() } });
}

// The answer a Music member may get: no Sports data, and the route's own
// "hidden" answer, which is a 404 and never a 403. `removed` allows the 404
// of a non-member on a list.
function wrongForMusicMember(route, res, { removed }) {
  if (route.carriesSports(res)) return `${route.name}: answered ${res.status} as if the caller could see another team's data`;
  if (route.listsOnly) {
    if (res.status === 200 || (removed && isNotFound(res))) return null;
  } else if (isNotFound(res)) {
    return null;
  }
  return `${route.name}: ${brief(res)}`;
}

// READS_PER_ROUTE requests to every route, started a fraction of a millisecond
// apart so that the change made by `change` lands between two statements of
// some of them. Returns the reads and whatever `change` returned.
async function readDuring(w, token, change) {
  const reads = [];
  for (let i = 0; i < READS_PER_ROUTE; i += 1) {
    w.routes.forEach((route, r) => {
      const at = (i * w.routes.length + r) * 0.4;
      reads.push(wait(at).then(async () => ({ route, res: await send(route, token) })));
    });
  }
  const [changed, ...answers] = await Promise.all([wait(3).then(change), ...reads]);
  return { changed, answers };
}

function report(problems, answered) {
  const counts = {};
  for (const problem of problems) counts[problem] = (counts[problem] ?? 0) + 1;
  const lines = Object.entries(counts).map(([problem, count]) => `${count} x ${problem}`);
  return `${problems.length} of ${answered} answers were wrong:\n  ${lines.join('\n  ')}`;
}

for (let part = 1; part <= TESTS_PER_SCENARIO; part += 1) {
  test(`E10: a Music member being removed from the org never reaches Sports data (part ${part} of ${TESTS_PER_SCENARIO})`, async () => {
    const w = await world();
    const { staff, owner, org, music } = w;
    const problems = [];
    let answered = 0;
    for (let round = 0; round < ROUNDS_PER_TEST; round += 1) {
      for (const route of w.routes) {
        const before = await send(route, staff.token);
        const wrong = wrongForMusicMember(route, before, { removed: false });
        assert.equal(wrong, null, `before the removal, round ${round}: ${wrong}`);
      }
      const { changed, answers } = await readDuring(w, staff.token, () => api('DELETE', staff.path, { token: owner.token }));
      assert.equal(changed.status, 204, brief(changed));
      for (const { route, res } of answers) {
        answered += 1;
        const wrong = wrongForMusicMember(route, res, { removed: true });
        if (wrong) problems.push(wrong);
      }
      // Back in, the org first and then the team. Nothing of the caller's is in
      // flight here: between the two calls they are staff in no team, who see all.
      const added = await addMember(owner.token, org.id, staff.email, 'staff');
      assert.equal(added.status, 201, brief(added));
      await mustAddTeamMember(owner.token, org.id, music.id, staff.user.id);
    }
    assert.equal(problems.length, 0, report(problems, answered));
  });
}

for (let part = 1; part <= TESTS_PER_SCENARIO; part += 1) {
  test(`A14: an owner in Music being demoted to staff never reaches Sports data afterwards (part ${part} of ${TESTS_PER_SCENARIO})`, async () => {
    const w = await world();
    const { deputy, owner } = w;
    const problems = [];
    let answered = 0;
    for (let round = 0; round < ROUNDS_PER_TEST; round += 1) {
      // Demote, then read every route again at once: those reads were sent
      // after the demotion was answered, so the team must already count.
      const demoteThenRead = async () => {
        const demoted = await api('PATCH', deputy.path, { token: owner.token, body: { role: 'staff' } });
        const after = await Promise.all(
          w.routes.map(async (route) => ({ route, res: await send(route, deputy.token) })),
        );
        return { demoted, after };
      };
      const { changed, answers } = await readDuring(w, deputy.token, demoteThenRead);
      assert.equal(changed.demoted.status, 200, brief(changed.demoted));
      for (const { route, res } of changed.after) {
        answered += 1;
        const wrong = wrongForMusicMember(route, res, { removed: false });
        if (wrong) problems.push(`sent after the demotion, ${wrong}`);
      }
      // A read that was in flight is answered as the owner they were on
      // arrival (E10) or as the Music member they are now, and nothing else.
      for (const { route, res } of answers) {
        answered += 1;
        if (isOwnerAnswer(route, res)) continue;
        const wrong = wrongForMusicMember(route, res, { removed: false });
        if (wrong) problems.push(`in flight during the demotion, ${wrong}`);
      }
      const promoted = await api('PATCH', deputy.path, { token: owner.token, body: { role: 'owner' } });
      assert.equal(promoted.status, 200, brief(promoted));
    }
    assert.equal(problems.length, 0, report(problems, answered));
  });
}
