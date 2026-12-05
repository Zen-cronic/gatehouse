// P11: org event list, event detail, order list and attendee list as staff who
// are in teams, against the same routes as the owner. 50 clients for 60 s
// each, owner first, then staff. Pass: staff p95 under 500 ms, and no more than
// 25% slower than the owner on the same route (compared in load/report.mjs).
import { check } from 'k6';
import { get, pickOne, requireRoute, seed, ZERO } from './common.js';

const ROUTES = ['P11 org event list', 'P11 event detail', 'P11 order list', 'P11 attendee list'];
const thresholds = { server_errors: ['count==0'], 'http_req_duration{role:staff}': ['p(95)<500'] };
for (const r of ROUTES) for (const role of ['owner', 'staff']) thresholds[`http_req_duration{name:${r},role:${role}}`] = ['p(95)<100000'];
const phase = { executor: 'ramping-vus', startVUs: 0, stages: [{ duration: '10s', target: 50 }, { duration: '60s', target: 50 }], gracefulRampDown: '5s' };

export const options = {
  scenarios: {
    owner: { ...phase, exec: 'asOwner', tags: { role: 'owner' } },
    staff: { ...phase, exec: 'asStaff', startTime: '80s', tags: { role: 'staff' } },
  },
  thresholds,
};

const org = seed.org_id;
const inTeams = (seed.teams?.staff || []).filter((s) => s.memberships.length);

export function setup() {
  requireRoute('GET', `/api/orgs/${ZERO}/teams`);
  if (!inTeams.length) throw new Error('the seed has no team staff: run load/seed-teams.mjs');
}

function routes(token, eventId) {
  const r = Math.random();
  const res = r < 0.25 ? get(`/api/orgs/${org}/events`, token, ROUTES[0])
    : r < 0.5 ? get(`/api/orgs/${org}/events/${eventId}`, token, ROUTES[1])
      : r < 0.75 ? get(`/api/orgs/${org}/orders`, token, ROUTES[2])
        : get(`/api/orgs/${org}/events/${eventId}/attendees`, token, ROUTES[3]);
  check(res, { 'status 200': (x) => x.status === 200 });
}

export function asOwner() {
  routes(seed.owner.token, pickOne(seed.events).id);
}

export function asStaff() {
  const s = pickOne(inTeams);
  routes(s.token, pickOne(s.covers));
}
