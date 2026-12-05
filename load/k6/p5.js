// P5: attendee list, paged. 50 clients, 60 s after a 10 s ramp. Pass: p95 under 500 ms, no 5xx.
import { check } from 'k6';
import { reads, requireRoute, steady, ZERO } from './common.js';

export const options = {
  scenarios: { main: steady },
  thresholds: {
    'http_req_duration{scenario:main}': ['p(95)<500'],
    server_errors: ['count==0'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  requireRoute('GET', `/api/orgs/${ZERO}/events/${ZERO}/attendees`);
}

export default function () {
  const res = reads.P5();
  check(res, { 'status 200': (r) => r.status === 200 });
}
