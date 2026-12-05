// P10: a burst of 100 logins at once while P1 runs. Pass: P1's p95 stays under
// 500 ms. The logins use seeded buyers' own passwords, one login each.
import { check } from 'k6';
import http from 'k6/http';
import exec from 'k6/execution';
import { BASE, reads, seed, steady } from './common.js';

export const options = {
  scenarios: {
    reads: { ...steady, exec: 'readP1' },
    logins: { executor: 'per-vu-iterations', vus: 100, iterations: 1, startTime: '30s', exec: 'login' },
  },
  thresholds: {
    'http_req_duration{scenario:reads}': ['p(95)<500'],
    'http_req_duration{scenario:logins}': ['p(95)<100000'],
    'checks{scenario:logins}': ['rate==1'],
    server_errors: ['count==0'],
  },
};

export function readP1() {
  reads.P1();
}

export function login() {
  const b = seed.buyers[(exec.vu.idInTest - 1) % seed.buyers.length];
  const res = http.post(`${BASE}/api/auth/login`, JSON.stringify({ email: b.email, password: b.password }), { headers: { 'Content-Type': 'application/json' }, tags: { name: 'P10 login' } });
  check(res, { 'login 200': (r) => r.status === 200 });
}
