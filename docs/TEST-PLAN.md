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

## Addendum A (teams)

A change to the spec gets its own scenarios before its code is written, and the same runners as the base spec: the load agent on the probe stack, the security pass on its own stack, both code reviewers on every landing, and the acceptance judge on the spec with the addendum. They run as the team code lands and again at the freeze.

Seed for these runs: the base seed plus a team tree in the seeded org (3 roots, 5 levels deep, about 40 teams), every event assigned to a team or to none, and 30 staff: leads and members at every level, some in several teams, some in none.

### Performance

| Id | Scenario | Load | Pass |
|---|---|---|---|
| P11 | Org event list, event detail, order list and attendee list as staff who are in teams | 50 clients, 60 s | p95 under 500 ms; no more than 25% slower than the same route as an owner |
| P12 | Ledger with summary as a lead, on the org with 5,000 entries | same | p95 under 500 ms |
| P13 | Order creation and payment while 20 lead webhooks and 5 owner webhooks are registered | same | p95 under 500 ms, only 2xx |
| P14 | Team list and team member list, paged; team create, move and delete in a 40-team tree | same | p95 under 500 ms |

### Correctness under load

Each runs 10 rounds; one bad round fails it.

| Id | Scenario | Pass |
|---|---|---|
| C14 | Last team: two leads remove one user from that user's last two teams at the same instant | The user is never left in no team by leads: at most one removal succeeds |
| C15 | Tree: concurrent moves that would together make a cycle or pass level 5; a delete racing a child being created under the same team | The tree is valid afterwards: no cycle, no level 6, no child of a deleted team |
| C16 | A lead refunds orders of an event they lead while an owner removes them from the team | Every refund that answered 201 began before the removal answered; none after; the ledger balances |
| C17 | An owner moves events between teams while leads read the ledger and the order list | Each response is one moment in time: `summary` equals the entries of exactly the events that lead led at that moment |
| C18 | Ledger balance per lead: 60 s of buying and refunding across teams from 30 clients | For each lead, gross and refunded equal the payments and refunds of the events they lead; the owner's totals equal the sum over all events |
| C19 | Webhook scope: events fire while a lead is removed from and added back to their team | A lead's webhook receives no event that fired while they did not lead it, and misses none that fired while they did |
| C20 | First team: a lead and an owner add the same user to two teams at once; the same user added to one team 20 times at once | One 201 and the rest 409 `already_member`; a lead never succeeds in giving a user their first team |

### Security

| Id | Check | Pass |
|---|---|---|
| S13 | Team authorization matrix: every route that takes an event, an order, the ledger, a webhook or a team, called as owner, owner in a team, lead at each level, member, staff in no team, a member of a sibling team, a member of the parent team, and another org's owner | Each cell matches the addendum: nothing sideways or upward; 404 and not 403 for what the caller cannot see |
| S14 | Object references: team ids, `team_id` and `parent_team_id` of another org, and of a team outside the caller's subtree, in every path and body that takes one | 404 or 403 as the addendum says; nothing changes |
| S15 | Mass assignment on the team routes and on `team_id`: `org_id`, `id`, `created_at`, roles other than `lead` and `member` | 400; nothing changes |
| S16 | Ways to gain access: a lead adds themselves or another user to a team outside their subtree; a lead gives a user their first team or takes their last; a member makes themselves a lead; staff create an event in a team they do not cover, or move an event to reach it; an owner is demoted while in a team; a removed org member's team rows | None succeeds; rights change from the moment the membership changes |
| S17 | Cost of bad input: a chain of moves at the depth limit, a 40-team tree walked by every request, names of 1 MB, ids that are not ids | A 4xx in under 100 ms; never a 5xx |
| S18 | A lead's webhooks: events of events they do not lead, of other leads and of other orgs; another lead's webhook id on delete and on the deliveries list; the secret shown once | Nothing received or shown that is not theirs |

## Addendum B

Each of the four parts of Addendum B has its own scenarios, written before its landing, and its own verifiers: a security run and a load run by a Claude model that did not write the code, and a contract and concurrency run by the Codex CLI from the spec text alone. Ids carry the part: FT is fees and tax.

### Fees and tax

Seed for these runs: an org with events that have a tax rate (0, 500, 1,300 and 2,500 bps) and ticket types with a fee (0, 1, 250 and the highest fee), next to events with neither; teams with a lead on some of the events.

Performance:

| Id | Scenario | Load | Pass |
|---|---|---|---|
| FT-P1 | Order creation on events with a fee and a tax rate (fresh keys, large stock), then payment | 50 clients, 60 s | p95 under 500 ms, only 2xx, and no more than 25% slower than the same run on an event with no fee and no tax |
| FT-P2 | Ledger with summary (`fees_cents` and `tax_cents` included), as the owner and as a lead, on an org with 5,000 entries that carry fees and tax | same | p95 under 500 ms, and no more than 25% slower than the figure recorded before this change (P6, P12) |

Correctness under load. Each runs 10 rounds; one bad round fails it.

| Id | Scenario | Pass |
|---|---|---|
| FT-C1 | Ledger balance with fees and tax: 60 s of buying, paying and refunding from 30 clients on events with fees and tax, with one event cancelled during the run | At the end, and at every ledger read during the run: `gross_cents` is the total of every order ever paid; `refunded_cents` is the sum of `refunded_cents` over every void ticket; `net_cents = gross_cents - refunded_cents`; `fees_cents` is the fees of paid orders minus the fees paid back by the cancellation; `tax_cents` is the tax of paid orders minus the tax of every void ticket. No value is negative |
| FT-C2 | Amounts are fixed at order time: an owner changes a ticket type's price and fee and the event's tax rate while 30 clients create and pay orders | Every order's amounts match a price, a fee and a tax rate that were each in force when the order was created (the three are edited by separate requests, so any committed combination is right; a value that was never set, or two values of one field inside one order, is wrong). Its tickets add up to it, and its payment entry is its total |

Security:

| Id | Check | Pass |
|---|---|---|
| FT-S1 | A buyer sets an amount: `subtotal_cents`, `discount_cents`, `fees_cents`, `tax_cents`, `total_cents`, `unit_price_cents`, `fee_cents`, `tax_rate_bps`, `price_paid_cents`, `refunded_cents` in the order body, in an order line, and in the pay, cancel and refund bodies | 400, or the field has no effect; the stored amounts are the ones the server worked out |
| FT-S2 | Who may set the fee and the tax rate: a buyer, a member of another org, staff in a team that does not cover the event | 401, 403 or 404 as for any other field of the event; nothing changes |
| FT-S3 | Limits: `fee_cents` and `tax_rate_bps` below 0, above the limit, as a decimal, a string, null, a number of 400 digits; an order of the most tickets at the highest price, fee and rate | 400 for a value out of range; no amount is negative, rounded wrongly or loses digits; never a 5xx |
| FT-S4 | A team lead's ledger: fees and tax of events the lead does not lead, of other teams and of other orgs | `summary.fees_cents` and `summary.tax_cents` cover exactly the entries the lead may list |
| FT-S5 | Refunds: a refund never pays back more than was paid for a ticket, never pays a ticket back twice, and never returns the fee; a cancellation returns each amount once | `refunded_cents` per ticket is `price_paid + tax` (refund) or `price_paid + fee + tax` (cancellation); the ledger never goes negative |

### Ticket transfers

Run against the transfers stack by a security agent on another model, a load agent, and the Codex CLI writing contract and concurrency tests from the spec text alone.

| Id | Kind | Scenario | Pass |
|---|---|---|---|
| TC1 | Correctness under load | Transfer at the same moment as a check-in with the old code, 10 rounds | Exactly one wins each round: checked in and the transfer gets 409 `ticket_checked_in`, or transferred and the check-in gets 404 |
| TC2 | Correctness under load | Transfer at the same moment as a refund, 10 rounds | Void and the transfer gets 409 `ticket_void`, or transferred and then refunded; the void ticket's code admits nobody |
| TC3 | Correctness under load | 2 and 10 transfers of one ticket at once, 10 rounds | One 200, the rest 404 |
| TC4 | Correctness under load | A chain of three transfers while the event is cancelled, 10 rounds | Afterwards every ticket is void and no code, old or new, admits |
| TP1 | Performance | Ticket read, the tickets list by holder email and check-in, 50 clients | p95 under 500 ms and within 25% of today's numbers |
| TS1 | Security | Both ticket routes as the buyer after a transfer, the former holder, an org owner and staff who are not the holder, a member of another team, another org's owner, a stranger | 404 for each |
| TS2 | Security | Every response to anyone but the holder and the org's owners and staff: order reads, lists, webhook payloads, error messages, logs | No ticket code |
| TS3 | Security | Check-in with the old code right after a transfer | 404 |
| TS4 | Security | `to_email` in odd forms: the holder's own in another case, very long, non-ASCII, CR and LF, arrays, numbers, null | 400, nothing changes |
| TS5 | Security | Mass assignment of `holder_email`, `code`, `transfer_count`, `status` in the transfer body | 400, nothing changes |
| TS6 | Security | Many transfers at once at the third and fourth step | `transfer_count` never passes 3 |

### Promo codes

Runners: the load agent (Claude Opus, skill `load-pass`, scripts `load/scenarios/promo-*.mjs`, report `reports/load/promo-codes.md`), the security pass (Claude Opus, skill `security-pass`, scripts `security/promo-*.mjs`, report `reports/security/promo-codes.md`) and a contract and concurrency test written from the spec text alone by a second tool (Codex CLI). All three run against the promo builder's own stack before the landing, and get only the spec, the base URL and these scenarios. The black-box tests are `tests/promo/`; the builder's race tests are `tests/regression/promo-*.test.mjs`.

#### Performance

| Id | Scenario | Load | Pass |
|---|---|---|---|
| P15 | Order creation with a promo code | 50 clients, at least 30 s | p95 under 500 ms, no 5xx; compared with the same load without a code |

#### Correctness under load

Each runs 10 rounds; one bad round fails it.

| Id | Scenario | Pass |
|---|---|---|
| C21 | 30 users order with one code that has `max_redemptions` 5, all at once | Exactly 5 orders; 25 answers of 409 `promo_code_exhausted`; `redemptions` reads 5 |
| C22 | One user sends 10 orders with the same code at once, with different keys, and again with one key | Different keys: one order, 9 answers of 409 `promo_code_already_used`. One key: ten identical 201 answers, one order. `redemptions` reads 1 |
| C23 | Holds lapse while new orders use the code (stack with a short hold) | `redemptions` never above the maximum; no order accepted while every place is live; after the lapse every place is usable again and no more; a user whose order lapsed can use the code again once |
| C24 | `max_redemptions` is lowered by PATCH while orders with the code arrive; pending orders are cancelled while others order | Every PATCH is 200 or 409 `max_redemptions_below_used`; every order is 201 or 409 `promo_code_exhausted`; `redemptions` equals the live orders and is never above the stored maximum |

#### Security

| Id | Check | Pass |
|---|---|---|
| S19 | A code of another event or another org, on an order and on every promo route | 400 `invalid_promo_code` on the order; 404 on the routes; nothing changes |
| S20 | Staff of another team on the three promo routes | 404, before any 400; staff in no team, covering staff and owners are allowed |
| S21 | Guessing codes: unknown, inactive, outside the window, not covering the order | Same status, code, message and shape; no timing difference that tells them apart; nothing held or counted |
| S22 | Mass assignment on create and edit: `redemptions`, `id`, `event_id`, `created_at`, and the fields that cannot change | 400; nothing changes |
| S23 | A discount never exceeds the price and never touches a fee | No ticket with a negative price paid; fees and their tax are charged in full; no negative total |
| S24 | The count never goes negative or drifts: repeated cancels, cancel with expiry, replays, pay with cancel, refunds | `redemptions` equals the orders with the code that are pending or were paid; a refund releases nothing |

### Reserved seats

Part 3 of Addendum B. Run against the seats builder's own stack by agents that did not write the code: a Claude agent on another model with the `load-pass` skill (`load/seats-lib.mjs`, `load/seats-perf.mjs`, `load/scenarios/seats-*.mjs`, report `reports/load/seats-1421.md`), one with the `security-pass` skill (`security/seats-*.mjs`, report `reports/security/seats-1410.md`), and the Codex CLI with a contract and concurrency test written from the spec text alone. The ids start with B3 so they do not collide with the other parts.

#### Correctness under load

Each runs 10 rounds; one bad round fails it. In every round: no seat is in two live orders or on two valid tickets; the seat map equals the orders and tickets (held: in a pending order; sold: on a valid ticket; otherwise available) and `remaining` equals the number of available seats; every answer is a normal one (a 2xx or the 4xx the spec names, never a 5xx or a timeout). No answer is slower than 2 s, except in B3-C3 and B3-C4, where 200 buyers queue on one ticket type: there the limit is the spec's own ("a normal response, never a 500 or a timeout"), with the client's timeout of 30 s. See "Known limit" below.

| Id | Scenario | Pass |
|---|---|---|
| B3-C1 | 20 buyers ask for the same single seat at the same moment | One 201, 19 times 409 `seat_unavailable` |
| B3-C2 | Three buyers ask for overlapping pairs at the same moment (A1+A2, A2+A3, A3+A1) | At most one order per seat, nothing half held |
| B3-C3 | A 50-seat type sold out by 200 buyers choosing 1 to 3 seats at random and paying | Every seat sold once; the map is all `sold`; every answer within the client's 30 s timeout |
| B3-C4 | A 5,000-seat type and 200 buyers choosing 1 to 10 seats at random | As B3-C3, on the largest seat list the spec allows |
| B3-C5 | A refund freeing a seat with people waiting, while walk-in buyers ask for that seat | The seat becomes a pending order of the first person in line, never of a walk-in, never of two people |
| B3-C6 | An event cancelled in the middle of a seat sale | Afterwards no order is pending, every paid order is refunded, every ticket is void |
| B3-C7 | Holds lapsing while buyers order the same seats (stack started with a 3 second hold) | A lapsed seat goes to one new order; the lapsed order reads `expired` |
| B3-C8 | 50 buyers each ask for a random pair of seats of a 30-seat type, retrying on a 409, and pay | Every seat sold once; nothing held at the end |

#### Performance

The spec's rule is "under 50 concurrent clients, p95 latency stays under 500 ms on reads and order creation", measured on an org with 100 events. B3-P2 follows it: the 50 clients are spread over 100 events.

| Id | Scenario | Pass |
|---|---|---|
| B3-P1 | The seat map of a 5,000-seat type paged through (limit 100) by 50 clients | p95 under 500 ms |
| B3-P2 | Seat orders by 50 clients spread over 100 events of 500 seats each, all in one org, 1 to 2 seats an order, half paid and half cancelled alongside | p95 of order creation under 500 ms; every measured order answers 201 |
| B3-P2h | The same 50 clients on two 5,000-seat ticket types (a hot ticket type) | No limit: recorded. See "Known limit" |
| B3-P3 | The public event detail of an event with a 5,000-seat type, partly held and sold, 50 clients | p95 under 500 ms |
| B3-P4 | Unseated order creation, measured as the existing order scenario does, on main's code and on the seats branch on the same stack | Within 25% of each other |

#### Security

| Id | Check | Pass |
|---|---|---|
| B3-S1 | Seat labels with odd forms and at the length limits, on ticket type creation and in order lines: Unicode letters and look-alikes, full-width digits, control characters, spaces, 10 and 11 characters, numbers, nulls, nested values | A 4xx or a correct success, never a 5xx; no label stored that the rule forbids |
| B3-S2 | Cost of bad input: 5,001 seats and a label list of about 1 MB, on creation and in an order line | A 4xx in under 100 ms |
| B3-S3 | A seat label of another ticket type, another event or another org in an order line | 400; no seat of the other ticket type is held or shown |
| B3-S4 | The seat map of a draft event, a cancelled event, a ticket type under another event's path, with cursors from another list | 404 or 400; nothing of an unpublished event is shown |
| B3-S5 | Mass assignment: a seat's status or holder, `seated`, `remaining`, `held`, `sold`, `seat` sent on every write route that touches seats | Refused or ignored; the seat map does not change |
| B3-S6 | The public seat map and event detail for held and sold seats | Only `label` and `status`: no order, user, email, ticket id or code |

#### Results, 2026-12-05

The machine was busy during every run: 40 to 48 containers running (`docker ps -q | wc -l`) and load averages of 12 to 20 (`uptime`), from the other builders' stacks and their own load runs. Each row gives the state at its run.

Correctness and performance, on a stack recreated from empty volumes. Rows marked "final" ran at 15:04 to 15:10 on the integrated build (seats on main with fees and tax, transfers and promo codes); the others at 14:52 to 14:57 on seats with fees and tax and transfers.

| Id | Script and settings | Result | Worst answer | Containers, load averages |
|---|---|---|---|---|
| B3-C1 | `load/scenarios/seats-c1-one-seat.mjs` | 10 of 10 rounds (final) | 103 ms | 44, 13.08 15.41 16.89 |
| B3-C2 | `load/scenarios/seats-c2-overlap.mjs` | 10 of 10 rounds, 50 bursts, one winner each (final) | 21 ms | 45, 12.75 15.31 16.84 |
| B3-C3 | `SLOW_MS=30000 node load/scenarios/seats-c3-sellout-50.mjs` | 10 of 10 rounds; 500 seats sold, none twice | 1,023 ms (p95 806 ms) | 44, 16.40 20.09 19.00 |
| B3-C4 | `SLOW_MS=30000 SEATS=5000 MAX_SEATS=10 ID=SEATS-C4 node load/scenarios/seats-c3-sellout-50.mjs` | 10 of 10 rounds; 2,000 orders, 9,960 seats sold | 3,182 ms (p95 1,847 ms) | 44, 15.58 19.68 18.87 |
| B3-C5 | `load/scenarios/seats-c5-refund-waitlist.mjs` | 10 of 10 rounds; 450 walk-in tries all 409 (final) | 63 ms | 48, 13.06 15.29 16.82 |
| B3-C6 | `load/scenarios/seats-c6-cancel-mid-sale.mjs` | Correctness 30 of 30 rounds in three runs. The 2 s limit: 10 of 10, then 9 of 10 twice (one order at 2,103 ms, one event cancellation at 2,505 ms) | 2,505 ms | 47, 16.31 15.85 16.98 |
| B3-C7 | `ORDER_HOLD_SECONDS=3 node load/scenarios/seats-c7-hold-lapse.mjs` on a stack with a 3 s hold | 10 of 10 rounds (final): 100 lapsed orders read `expired`, 30 late payments all 409 `invalid_order_state`, each lapsed seat to at most one new order. A first run failed 1 round because the script waited 3.6 s for a hold that lasts up to 4 s; the script was corrected | 293 ms | 48, 13.84 15.08 16.33 |
| B3-C8 | `SEATS=30 BUYERS=50 MIN_SEATS=2 MAX_SEATS=2 ID=SEATS-C8 node load/scenarios/seats-c3-sellout-50.mjs` | 10 of 10 rounds; 300 seats sold, none twice (final) | 348 ms | 46, 12.75 15.31 16.84 |
| B3-P1 | `node load/seats-perf.mjs P1` | p50 12, p95 20, p99 27 ms; 3,586 requests a second; pass. After the seat map change of 15:58 (release and read in one transaction when a page shows a lapsed seat): p50 10, p95 16, p99 19 ms; 4,608 requests a second | 1,003 ms; 55 ms after the change | 46, 13.98 18.83 18.60; after the change 30, 9.12 11.11 12.24 |
| B3-P2 | `EVENTS=100 SEATS=500 SEED_ORDERS=5000 node load/seats-perf.mjs P2` | With the org seeded before timing (100 events, 10,000 tickets, 5,000 ledger entries), at 16:18: p50 24, p95 93, p99 267 ms; 632 orders a second; pass. Unseeded in one org, at 15:59: p50 32, p95 59, p99 188 ms; 626 orders a second, all 34,527 measured orders 201; pass. By the end the org held 104 events, 17,341 paid orders and as many ledger entries. An earlier run, at 14:54, had made an org for each event (the review of the landing found it): p95 109 ms, 419 orders a second | 1,062 ms | 30, 13.03 11.85 12.44 |
| B3-P2h | `node load/seats-perf.mjs P2` (two 5,000-seat types) | p50 129, p95 1,123, p99 2,340 ms; 84 orders a second; recorded | 4,304 ms | 40, 19.85 19.19 18.74 |
| B3-P3 | `node load/seats-perf.mjs P3` | p50 13, p95 25, p99 38 ms; 3,276 requests a second; pass | 332 ms | 41, 17.09 18.52 18.52 |
| B3-P4 | `RAMP_S=5 STEADY_S=20 node load/seats-perf.mjs P4`, main's build and the branch's build taken in turn on the same stack, three times, 14:58 to 15:01 | Main: 628, 338, 578 orders a second, p95 200, 334, 198 ms. Branch: 645, 515, 478 orders a second, p95 152, 225, 225 ms. No difference beyond the spread between runs; pass | | 41 to 47, 10.37 to 15.51 |

Security: 220 of 220 checks pass (`reports/security/seats-1410.md`), B3-S1 to B3-S6 and a seventh script of races. The cost check (B3-S2) had a median of 59 to 78 ms on the slowest case, a 1 MB label list, with single sends up to 117 ms while the load run shared the stack.

Tests: the nine files of `tests/seats/` and the four `tests/regression/seats-*` files, 142 tests, all pass on the integrated build: 136 on the default hold and the six hold-expiry tests on a stack with a 3 s hold.

The first load pass (`reports/load/seats-1421.md`, 14:05 to 14:21) held every invariant in 100 of 100 rounds and missed the 2 s limit in B3-C3 and B3-C4 (answers of 4 to 9 s) while the security run and a test run shared the stack. A rerun at 14:37 to 14:46 was discarded: 113,889 lapsed unpaid orders from the B3-P4 runs were waiting for the sweeper, and every order creation reads the lapsed set first. Load figures are only comparable on a stack with no such backlog; the runs above start from an empty database.

The review of the landing (range 8e07aa0 to b441b33, by the second model that `land.sh` starts; nine findings, all accepted) led to three code changes and four changes to these scripts: a sell-out scenario now fails unless every seat is sold (B3-C3, B3-C8), a performance run fails unless every measured request got its expected status, B3-P2 keeps its events in one org, and a failed security check prints the status and error code of a response, never its body. After them: the seat tests and the orders tests pass (282 tests, 268 on the default hold, the six hold-expiry seat tests on a 3 s hold), the seven security scripts pass 220 of 220 checks, and B3-C3, B3-C7 and B3-C8 pass.

A second review, of that follow-up landing (range 549fdb2 to 93ae708, seven findings), was acted on as follows. The new regression test for the two orders of ticket type ids no longer depends on one random draw (it failed about once in 20 runs). The performance runner checks every request against its own expected status, P3 stops unless its setup left 3,000 of 5,000 seats, the sell-out check applies only when the buyers must take every seat, and the security scripts print an error code only when it has the form of one. B3-P2 can seed the org before timing (`SEED_ORDERS=5000`: 10,000 tickets and 5,000 ledger entries): run that way at 16:18 (30 containers, load averages 5.41 6.46 9.15), order creation answered at p50 24, p95 93, p99 267 ms, 632 orders a second, every one of 34,850 measured orders 201 and every payment and cancellation 200. One finding is not acted on here: a stored key with a body that the route's schema refuses is still 400 on a cancelled event, which orders decision H2 records as its one edge. The review also notes, correctly, that no test fails without the seat map change of 15:58: the case needs a hold to lapse between two statements and cannot be made from outside the server.

#### The four contention cases the contract run left untested

The Codex contract run passed 43 checks and reported that it had not run four synchronised cases. Each is covered by a load scenario that sends the requests at the same moment and asserts the outcome:

| Case, as the contract run named it | Scenario | The assertion that covers it | Result |
|---|---|---|---|
| 20 buyers for one seat | B3-C1, `load/scenarios/seats-c1-one-seat.mjs` | Exactly one 201 (`if (ok !== 1)` fails the round); every other answer is 409 `seat_unavailable` (`checkAnswers(res, ['201', '409 seat_unavailable'])`); `checkSeats` finds the seat held by one pending order and `remaining` equal to the available seats | 10 of 10 rounds; also `tests/seats/races.test.mjs` S-R1, 10 rounds |
| Three overlapping pairs | B3-C2, `load/scenarios/seats-c2-overlap.mjs` | At most one of the three orders succeeds, and the seats held are exactly two for each success (`if (held !== ok * 2)`, "half-held"); `checkSeats` | 10 of 10 rounds, 50 bursts; also S-R2, 10 rounds |
| 50 random pairs across 30 seats | B3-C8, `load/scenarios/seats-c3-sellout-50.mjs` with `SEATS=30 BUYERS=50 MIN_SEATS=2 MAX_SEATS=2` | `checkSeats`: no seat in two pending orders (`held by two pending orders`), none on two live tickets (`on two live tickets`), none both sold and held, the map equal to both; nothing left held once every winner has paid | 10 of 10 rounds; added for this case, since the first pass had 200 buyers on 50 seats instead |
| Purchases competing with a refund while buyers are queued | B3-C5, `load/scenarios/seats-c5-refund-waitlist.mjs` | The first person in line has exactly one pending order and its seats are `["A3"]`; every walk-in order is 409 `seat_unavailable` (`checkAnswers(walk, ['409 seat_unavailable'])`); nobody else in line got an order; the positions afterwards are `[404, 1, 2, 3]`; the map shows 1 held and 5 sold | 10 of 10 rounds; also `tests/regression/seats-release.test.mjs` |

#### Known limit: many buyers on one ticket type

Every order, payment and cancellation of one ticket type runs one after the other under that ticket type's row lock (`lockTicketTypes`), for seated and unseated ticket types alike; that lock is what makes overselling impossible and was kept on purpose (DECISIONS.md, Addendum B, "What we kept"). One such transaction takes about 15 ms on this machine, so 50 clients on one or two ticket types wait for each other:

| Load, 50 clients, each ordering then paying or cancelling | Orders a second | p50 | p95 | p99 |
|---|---|---|---|---|
| Two seated ticket types of 5,000 seats, 14:25 | 67 | 222 ms | 959 ms | 1,626 ms |
| Two ordinary ticket types, 14:26 | 80 | 172 ms | 878 ms | 1,537 ms |
| One hundred seated ticket types of 500 seats in one org (B3-P2), 15:59 | 626 | 32 ms | 59 ms | 188 ms |

During the first two rows 23 to 25 of the 50 requests were waiting for the row lock at any moment and the database's CPU was at 48%; the machine's load averages were not recorded for those two runs (a later pair, with 42 containers and load averages of 16.96 16.67 15.69, gave 56 and 59 orders a second). Seats add about one fifth to the time under the lock (four more statements an order). The spec's rule spreads 50 clients over an org with 100 events, and B3-P2 meets it. A sale where hundreds of buyers want seats of one ticket type at the same second is served correctly and in arrival order, with answers of 1 to 3 s at 200 buyers at once on this machine. Changing that means changing the stock lock for every ticket type, which this part does not do.

## Hand-in criteria

- P1 to P8 pass on the seeded org; P9 and P10 pass or are listed in the README's known limitations with numbers.
- C1 to C13 pass 10 rounds in a row.
- S1 to S12 pass, with no confirmed critical or high finding open, and every medium fixed or listed.
- P11 to P14 pass; C14 to C20 pass 10 rounds in a row; S13 to S18 pass.
- FT-P1 and FT-P2 pass; FT-C1 and FT-C2 pass 10 rounds in a row; FT-S1 to FT-S5 pass.
- Reserved seats: B3-C1 to B3-C8 pass 10 rounds in a row; B3-P1 to B3-P4 and B3-S1 to B3-S6 pass; B3-P2h is recorded as a known limit.
- Both black-box runs (Claude and Codex) and both code reviewers have run on the final commit's code.
