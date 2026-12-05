// Addendum B part 1: who may use the promo code routes. Owner and staff yes;
// anyone outside the org 404; staff in teams only for events they cover (B7).
import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../helpers/api.mjs';
import { registerUser } from '../helpers/fixtures.mjs';
import { SEES, setupTeamOrg } from '../helpers/teams.mjs';
import {
  brief, expectErr, mustPromo, pricedEvent, promoCode, promoPath, promosPath, staffOf,
} from '../helpers/pricing.mjs';

const body = () => ({ code: promoCode(), discount_type: 'percent', discount_value: 10 });

function routes(orgId, eventId, promoId) {
  return [
    ['POST', promosPath(orgId, eventId), body()],
    ['GET', promosPath(orgId, eventId), undefined],
    ['PATCH', promoPath(orgId, eventId, promoId), { active: true }],
  ];
}

describe('org roles', () => {
  let w;
  let p;
  before(async () => {
    w = await pricedEvent();
    p = await mustPromo(w.owner.token, w);
  });

  test('no token is 401 on every route', async () => {
    for (const [method, path, b] of routes(w.org.id, w.event.id, p.id)) {
      expectErr(await api(method, path, { body: b }), 401, 'unauthenticated');
    }
  });

  test('staff may create, list and edit', async () => {
    const staff = await staffOf(w);
    const expected = { POST: 201, GET: 200, PATCH: 200 };
    for (const [method, path, b] of routes(w.org.id, w.event.id, p.id)) {
      const res = await api(method, path, { token: staff.token, body: b });
      assert.equal(res.status, expected[method], brief(res));
    }
  });

  test('a user who is not a member gets 404 on every route', async () => {
    const outsider = await registerUser();
    for (const [method, path, b] of routes(w.org.id, w.event.id, p.id)) {
      expectErr(await api(method, path, { token: outsider.token, body: b }), 404, 'not_found');
    }
  });

  test("another org's owner gets 404, through their own org path too", async () => {
    const v = await pricedEvent();
    for (const [method, path, b] of routes(w.org.id, w.event.id, p.id)) {
      expectErr(await api(method, path, { token: v.owner.token, body: b }), 404, 'not_found');
    }
    for (const [method, path, b] of routes(v.org.id, w.event.id, p.id)) {
      expectErr(await api(method, path, { token: v.owner.token, body: b }), 404, 'not_found');
    }
  });

  test('an unknown event is 404', async () => {
    const path = promosPath(w.org.id, '00000000-0000-4000-8000-000000000000');
    expectErr(await api('GET', path, { token: w.owner.token }), 404, 'not_found');
    expectErr(await api('POST', path, { token: w.owner.token, body: body() }), 404, 'not_found');
  });

  test('D1: a non-member with a bad body still gets 404, not 400', async () => {
    const outsider = await registerUser();
    expectErr(await api('POST', promosPath(w.org.id, w.event.id), { token: outsider.token, body: { code: 'x' } }), 404, 'not_found');
  });
});

describe('B7: team rules', () => {
  let t;
  const promos = {};
  before(async () => {
    t = await setupTeamOrg({ tickets: 0 });
    for (const key of ['music', 'sports', 'none']) {
      promos[key] = await mustPromo(t.owner.token, { org: t.org, event: t.events[key].event });
    }
  });

  for (const who of ['memberMusic', 'memberSports', 'leadMusic', 'staffNoTeam']) {
    for (const key of ['music', 'sports', 'none']) {
      const sees = SEES[who].includes(key);
      test(`${who} on the ${key} event: ${sees ? 'allowed' : '404'}`, async () => {
        const u = t.users[who];
        const eventId = t.events[key].event.id;
        for (const [method, path, b] of routes(t.org.id, eventId, promos[key].id)) {
          const res = await api(method, path, { token: u.token, body: b });
          if (sees) assert.equal(res.status, method === 'POST' ? 201 : 200, `${who} ${key}: ${brief(res)}`);
          else expectErr(res, 404, 'not_found');
        }
      });
    }
  }
});
