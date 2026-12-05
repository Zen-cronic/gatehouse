// P14: the team list and team member lists, paged; and team create, move and
// delete in the 40-team tree. 50 clients, 60 s after a 10 s ramp; 80% reads,
// 20% write cycles (create a leaf, move it, delete it) as the owner.
// Pass: p95 under 500 ms on every route, no 5xx.
import http from 'k6/http';
import { check } from 'k6';
import { BASE, get, pickOne, post, requireRoute, seed, steady, serverErrors, ZERO } from './common.js';

const ROUTES = ['P14 team list', 'P14 team member list', 'P14 team create', 'P14 team move', 'P14 team delete'];
const thresholds = { server_errors: ['count==0'], checks: ['rate>0.99'] };
for (const r of ROUTES) thresholds[`http_req_duration{name:${r}}`] = ['p(95)<500'];
export const options = { scenarios: { main: steady }, thresholds };

const org = seed.org_id;
const tree = seed.teams?.tree || [];
const shallow = tree.filter((t) => t.level <= 4);
const readers = (seed.teams?.staff || []).map((s) => s.token).concat(seed.owner.token);
const auth = (token) => ({ headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });

export function setup() {
  requireRoute('GET', `/api/orgs/${ZERO}/teams`);
}

export default function () {
  if (Math.random() < 0.8) {
    const token = pickOne(readers);
    if (Math.random() < 0.5) {
      const first = get(`/api/orgs/${org}/teams?limit=10`, token, ROUTES[0]);
      check(first, { 'list 200': (r) => r.status === 200 });
      const next = first.status === 200 ? first.json().next_cursor : null;
      if (next) get(`/api/orgs/${org}/teams?limit=10&cursor=${encodeURIComponent(next)}`, token, ROUTES[0]);
    } else {
      const res = get(`/api/orgs/${org}/teams/${pickOne(tree).id}/members`, token, ROUTES[1]);
      check(res, { 'members 200': (r) => r.status === 200 });
    }
    return;
  }
  const owner = seed.owner.token;
  const made = post(`/api/orgs/${org}/teams`, { name: 'Pop-up Crew', parent_team_id: pickOne(shallow).id }, owner, ROUTES[2]);
  check(made, { 'create 201': (r) => r.status === 201 });
  if (made.status !== 201) return;
  const id = made.json().team.id;
  const moved = http.patch(`${BASE}/api/orgs/${org}/teams/${id}`, JSON.stringify({ parent_team_id: pickOne(shallow).id }), { ...auth(owner), tags: { name: ROUTES[3] } });
  if (moved.status >= 500) serverErrors.add(1);
  check(moved, { 'move 200': (r) => r.status === 200 });
  const gone = http.del(`${BASE}/api/orgs/${org}/teams/${id}`, null, { ...auth(owner), tags: { name: ROUTES[4] } });
  if (gone.status >= 500) serverErrors.add(1);
  check(gone, { 'delete 204': (r) => r.status === 204 });
}
