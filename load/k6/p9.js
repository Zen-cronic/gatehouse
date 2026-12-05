// P9: stress. The P8 mix at 200 clients for 60 s, then back to 50 clients.
// Pass: no 5xx, no crash or restart (run.sh compares the container start time),
// and p95 back under 500 ms within 30 s of dropping to 50 clients: requests
// tagged phase=settled (from 30 s after the drop to the end) must have p95 < 500.
import { mixed, collectCodes, requireRoute, ZERO } from './common.js';
import exec from 'k6/execution';

export const options = {
  scenarios: {
    main: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 200 },
        { duration: '60s', target: 200 },
        { duration: '5s', target: 50 },
        { duration: '60s', target: 50 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    server_errors: ['count==0'],
    'http_req_duration{phase:settled}': ['p(95)<500'],
    'http_req_duration{phase:stress}': ['p(95)<100000'],
  },
};

export function setup() {
  requireRoute('POST', `/api/events/${ZERO}/orders`);
  requireRoute('POST', `/api/orders/${ZERO}/pay`);
  requireRoute('GET', `/api/orgs/${ZERO}/ledger`);
  return { codes: collectCodes(60) };
}

export default function (data) {
  const elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  exec.vu.metrics.tags.phase = elapsed < 75 ? 'stress' : elapsed < 105 ? 'recovering' : 'settled';
  mixed(data.codes);
}
