// P12: the ledger with its summary as a team lead, on the org with 5,000
// entries. 50 clients, 60 s after a 10 s ramp. Pass: p95 under 500 ms.
import { check } from 'k6';
import { get, pickOne, requireRoute, seed, steady, ZERO } from './common.js';

export const options = {
  scenarios: { main: steady },
  thresholds: { 'http_req_duration{scenario:main}': ['p(95)<500'], server_errors: ['count==0'], checks: ['rate>0.99'] },
};

const leads = (seed.teams?.staff || []).filter((s) => s.leads.length);

export function setup() {
  requireRoute('GET', `/api/orgs/${ZERO}/teams`);
  if (!leads.length) throw new Error('the seed has no leads: run load/seed-teams.mjs');
}

export default function () {
  const res = get(`/api/orgs/${seed.org_id}/ledger`, pickOne(leads).token, 'P12 ledger as lead');
  check(res, { 'status 200': (r) => r.status === 200 });
}
