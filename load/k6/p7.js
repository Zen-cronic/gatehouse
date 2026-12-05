// P7: order creation with fresh idempotency keys on large stock.
// 50 clients, 60 s after a 10 s ramp. Pass: p95 under 500 ms, only 201s.
import { check } from 'k6';
import { Rate } from 'k6/metrics';
import { createOrder, requireRoute, steady, ZERO } from './common.js';

const not201 = new Rate('not_201');

export const options = {
  scenarios: { main: steady },
  thresholds: {
    'http_req_duration{scenario:main}': ['p(95)<500'],
    server_errors: ['count==0'],
    not_201: ['rate==0'],
  },
};

export function setup() {
  requireRoute('POST', `/api/events/${ZERO}/orders`);
}

export default function () {
  const { res } = createOrder();
  not201.add(res.status !== 201);
  check(res, { 'status 201': (r) => r.status === 201 });
}
