// P8: mixed traffic. 60% reads from P1 to P6, 25% order creation, 10% payment,
// 5% check-in. 50 clients for 120 s. Pass: every route's p95 under 500 ms, no 5xx.
import { mixed, collectCodes, requireRoute, ZERO } from './common.js';

const routes = ['P1 public event list', 'P2 public event detail', 'P3 order detail', 'P4 org order list', 'P5 attendee list', 'P6 ledger', 'P7 order creation', 'P8 payment', 'P8 check-in'];
const thresholds = { server_errors: ['count==0'] };
for (const r of routes) thresholds[`http_req_duration{name:${r}}`] = ['p(95)<500'];

export const options = {
  scenarios: { main: { executor: 'constant-vus', vus: 50, duration: '120s' } },
  thresholds,
};

export function setup() {
  requireRoute('POST', `/api/events/${ZERO}/orders`);
  requireRoute('POST', `/api/orders/${ZERO}/pay`);
  requireRoute('GET', `/api/orgs/${ZERO}/ledger`);
  return { codes: collectCodes(40) };
}

export default function (data) {
  mixed(data.codes);
}
