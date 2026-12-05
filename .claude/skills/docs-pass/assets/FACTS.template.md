# Facts

Every claim this project makes about its behavior or numbers, with the test that proves it. If a claim is not here, the docs should not make it. `check_facts.py` checks that each test file exists and contains the named test.

| Claim | Test | Last verified |
|---|---|---|
| Creating an order with the same idempotency key twice charges once | `tests/orders.test.ts` :: `charges once for a repeated idempotency key` | 2026-11-29 |
| p95 latency of GET /api/items is under 300 ms at 50 virtual users on the CI runner | `load/items.k6.js` :: `p(95)<300` | 2026-11-29 |
| A user cannot read another user's invoices | `tests/test_invoices.py` :: `test_other_users_invoice_returns_404` | 2026-11-29 |
