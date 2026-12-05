# Test plan: load, stress and security

What is tested beyond the functional test suite in `tests/`, with exact pass criteria, and who runs each part and when. A scenario that fails is a finding and follows `harness/workflows/review-after-change.md`: it is reproduced, fixed by the module's builder, and pinned by a regression test.

## What the graders check

From `SPEC.md`: p95 under 500 ms at 50 concurrent clients on an org with 100 events, 10,000 tickets and 5,000 ledger entries; no overselling, double payment or double check-in; a ledger that balances after concurrent buying and refunding; automated attacks and a code review, where a caller changing another organization's data is the worst finding.

## Who runs what, and when

Each part is run by a different model or harness from the one that wrote the code under test, and the black-box parts are run twice by two model families that do not see each other's scripts.

| Run | When | Runner | What |
|---|---|---|---|
| Gate | Every landing | `harness/scripts/land.sh` | Every test file, including the concurrency files (C1 to C4 at small scale) |
| Code review | Every landing | Codex CLI, `gpt-6.2-astra`, xhigh, read-only (`harness/scripts/review.sh`) | The landed diff |
| Second code review | Landings that touch authentication, tenancy, money, stock, uploads or outbound requests | Claude Fable 5.2, high effort, agent `reviewer` | The diff, with live requests to confirm findings |
| Load and stress, as modules land | After each of: orders, door, refunds, webhooks | Claude Opus 5.5, skill `load-pass`, k6 in Docker and Node scripts, on the probe stack (port 8186) | Every scenario below whose routes exist |
| Attack run, as modules land | After events and orders have landed, and again after all modules have | Claude Opus 5.5, skill `security-pass` | S1 to S10 for the routes that exist |
| Independent black-box run | After events lands, after orders lands, and at the freeze | Codex CLI, `gpt-6.2-astra`, xhigh, in its own directory, given only `SPEC.md` and the base URL | Its own contract and concurrency scripts, written without seeing our tests or code. Its provider declined the attack part of the brief, so the attack runs stay with Claude and the tools in S11. |
| Acceptance | After all modules land, and at the freeze | Claude Fable 5.2, agent `acceptance-judge` | The spec against the running API |
| Final | At the freeze | All of the above in full, then `harness/scripts/compose-check.sh --no-env` | The hand-in criteria at the end of this file |

Scripts live in `load/`. Results go to `reports/load/` and `reports/security/`, one file per run with the time, the commit, the numbers and a pass or fail per scenario. The probe stack is a separate copy of the app at the current `main` (worktree `probe`, port 8186), so load never disturbs the integration stack on 8080.

## Performance (P)

Tool: k6 (`grafana/k6` image) against a stack seeded by `load/seed.mjs` with one org holding 100 published events, 10,000 tickets and 5,000 ledger entries, plus 20 smaller orgs as background.

| Id | Scenario | Load | Pass |
|---|---|---|---|
| P1 | Public event list | 50 clients, 60 s after a 10 s ramp | p95 under 500 ms, no 5xx |
| P2 | Public event detail | same | same |
| P3 | Order detail (buyer) | same | same |
| P4 | Org order list, paged | same | same |
| P5 | Attendee list, paged | same | same |
| P6 | Ledger with summary | same | same |
| P7 | Order creation (fresh keys, large stock) | same | p95 under 500 ms, only 201s |
| P8 | Mixed: 60% reads from P1 to P6, 25% order creation, 10% payment, 5% check-in | 50 clients, 120 s | every route's p95 under 500 ms, no 5xx |
| P9 | Stress: P8 at 200 clients | 60 s | no 5xx, no crash or restart, p95 back under 500 ms within 30 s of dropping to 50 clients |
| P10 | Login burst while P1 runs | 100 logins at once | P1's p95 stays under 500 ms |

The target on the build machine is p95 under 250 ms, to leave room for a slower grading machine.

## Correctness under load (C)

Each scenario is a Node script that fires real HTTP requests at the same instant and then checks the end state through the API. Each runs 10 times in a row; one bad round fails it.

| Id | Scenario | Pass |
|---|---|---|
| C1 | Oversell: 10 tickets; 15, then 50, then 200 buyers order 1 each at once | Exactly 10 get 201, the rest 409 `sold_out`, no 5xx; `remaining` is 0 |
| C2 | Oversell with mixed lines: quantities 1 to 3, two ticket types named in opposite order, `max_per_order` in play | Tickets held or sold never exceed quantity for either type; no 5xx |
| C3 | Double payment: 20 pay requests on one pending order at once | One 200, the rest 409 `invalid_order_state`; one `payment` entry; tickets issued once |
| C4 | Same idempotency key: 20 identical order requests at once | One order; every response is 201 with the same body |
| C5 | Payment racing cancel, and payment racing expiry (3 second hold) | The order ends `paid` with tickets and one ledger entry, or not paid with none and its stock back; never both |
| C6 | Double check-in: 20 check-ins of one code at once | One 200, the rest 409 `already_checked_in`; one `ticket.checked_in` event |
| C7 | Refund races: one ticket refunded by 10 requests with different keys; a refund racing a check-in | One refund entry for the ticket; exactly one of refund and check-in wins |
| C8 | Ledger balance: 60 s of mixed orders, payments, refunds, cancels and one event cancellation from 30 clients | `gross_cents` equals the total of every order the run saw paid; `refunded_cents` equals the price of every ticket voided by refund or cancellation; `net_cents` is their difference; no ticket refunded twice |
| C9 | Waitlist: 1 unit released with 5 people waiting while 5 buyers order at once | The first in line gets the pending order; nobody else gets the unit; no oversell |
| C10 | Expiry: 50 holds lapse together while buyers order | Stock comes back exactly once per hold; a lapsed order cannot be paid |
| C11 | Last owner: two owners demote each other at once, 20 rounds | The org always has an owner |
| C12 | Restart: `docker compose restart` during C8 | Health answers within 60 s; no paid order is lost; the ledger still balances; the API process is never restarted by a crash; no 5xx outside the outage window (from the restart command to 3 s after health answers again). A 5xx for a request caught in flight inside that window is counted and reported, not failed: the spec names no code for an outage (ruling, 2026-12-05) |
| C13 | Webhooks: 200 events to one receiver across two restarts of the API | Each event is delivered once per webhook, signatures verify, nothing is delivered to another org's webhook |

## Security (S)

| Id | Check | Pass |
|---|---|---|
| S1 | Authorization matrix: every route in `SPEC.md` called with no token, a malformed token, a logged-out token, a non-member, another org's owner, staff, the owner, and where it applies the buyer and another buyer | Each cell matches the spec's role table; cross-tenant access is 404 |
| S2 | Object references: every id in a path or body replaced by an id of the same kind from another org or another buyer | 404 (or the spec's 400 for a ticket from another order), and nothing changes |
| S3 | Mass assignment: `role`, `org_id`, `user_id`, `status`, `price_cents`, `id`, `created_at` added to every write | 400, and nothing changes |
| S4 | Malformed input on every field: wrong types, 1 MB strings, deep nesting, numbers out of range, NUL bytes, invalid UTF-8, SQL and template metacharacters | Always a 4xx with the standard error body; never a 5xx; no SQL or stack trace in a response |
| S5 | Authentication: the login limit against letter case, spaces and Unicode forms of an email; a victim cannot be locked out forever; tokens after logout; tampered tokens; response time for known and unknown emails | The limit holds; a logged-out or altered token is 401; the timing difference is under 5 ms at the median |
| S6 | Webhook addresses: at least 100 forms of loopback, private, link-local, metadata and reserved addresses in IPv4, IPv6 and mixed notations; names that resolve to them; a redirect to one; a host that changes its answer between the check and the request; the allow list not widening anything else | None is ever requested |
| S7 | Uploads: wrong magic bytes, a file that is two formats at once, SVG, 5 MB plus one byte, a path in the file name, a truncated multipart body | Refused with the spec's code; the served cover has the detected type and `nosniff` |
| S8 | CSV: formula cells, 1 MB plus one byte, the row limit plus one, quotes and newlines in cells, a byte order mark | The export is formula-safe; the limits return the spec's codes |
| S9 | Secrets: the run plants marker values as passwords, tokens, card numbers, webhook secrets and ticket codes, then searches the API's logs, every response it received, and the database's text columns | No marker in any log; none in a response other than the one that issues it; no card number stored |
| S10 | Webhook confidentiality: the secret is shown once; payloads carry no ticket code; an org receives only its own events | As stated |
| S11 | Static: `gitleaks` on the history, `trivy` on the repo and on both images, `npm audit --omit=dev`, the container's user, the published ports | No secret; no fixable HIGH or CRITICAL; the API runs as a non-root user; only port 8080 is published |
| S12 | Cost of bad input: every validator and parser given a 1 MB worst-case string | Each answers in under 100 ms |

## Hand-in criteria

- P1 to P8 pass on the seeded org; P9 and P10 pass or are listed in the README's known limitations with numbers.
- C1 to C13 pass 10 rounds in a row.
- S1 to S12 pass, with no confirmed critical or high finding open, and every medium fixed or listed.
- Both black-box runs (Claude and Codex) and both code reviewers have run on the final commit's code.
