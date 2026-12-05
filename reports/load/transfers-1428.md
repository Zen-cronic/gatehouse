# Load and concurrency pass: ticket transfers (Addendum B, part 4)

2026-12-05, 13:58 to 14:28 EST (18:58 to 19:28 UTC). Black-box: only the HTTP API on http://localhost:8190, the spec, and the container's request log were read.

## Verdict

- **Correctness under concurrency: pass.** Every round of every race had exactly one winner, the data read back matched the answers, and no code of a void or checked-in ticket ever got a 200 from check-in. 6 scenarios x 10 rounds, run twice (quiet, and with 30 background loops): 120 rounds, 0 bad. No correctness finding.
- **Performance, 500 ms target: pass** for the three routes asked for. At 50 clients: GET /api/tickets/{id} p95 19 ms, GET /api/me/tickets (holder of 4,000) p95 50 ms, check-in p95 124 ms.
- **Performance, "within 25% of the earlier numbers": not met as measured, and not provable either way on this machine today.** Check-in p95 was 99 to 137 ms against 45 ms earlier; GET /api/me/tickets first page 50 ms against 21 ms for the earlier ticket list. The same-run control (the earlier attendee-list route on 100-ticket events) was itself 38% to 120% slower than its earlier figure, other stacks on the machine used 300% to 1,400% CPU throughout, and the API was rebuilt and restarted under two of the three runs. See finding P1.
- **5xx: none in any run. Timeouts or no response: 31,643, all inside two API restarts** done by the landing work (14:08:39 to 14:08:43 and 14:24:36 to 14:24:40 EST); listed below, not findings.
- One observation outside the three routes: the attendee list of an 80,000-ticket event takes p95 981 ms at 50 clients (finding P2).

## Environment

| | |
|---|---|
| Machine | Apple M5 Pro, 18 cores, 48 GB, macOS (Darwin 25.5.0); Docker VM 15.66 GiB |
| Stack | compose project `gatehouse-b-transfers`: API (Node, `NODE_ENV=production`, `UV_THREADPOOL_SIZE=16`) and `postgres:17-alpine`, defaults (`ORDER_HOLD_SECONDS=600`, `WEBHOOK_RETRY_BASE_SECONDS=2`, no allowed webhook hosts) |
| Build | worktree HEAD `50e947d`. The API container was replaced by the landing work at 13:58, 14:00, 14:04:38, 14:06:20, 14:08:41, 14:20:26 and 14:24:39 EST; the database kept its data throughout. Each run below names the container start it ran on |
| Clients | races: Node v24.20.0 on the host; performance: k6 (`grafana/k6:latest` in Docker through `host.docker.internal:8190`), the same client as the earlier reports |
| Other load | 32 to 41 other containers on the machine, 300% to 1,400% CPU in total during the performance runs (`docker stats`); the coordinator also announced a full test suite against this stack in the same half hour |
| Data | made-up names only. Races: fresh orgs, one event per scenario (per round for the cancel scenario), paid tickets at 2,500 cents. Performance: one org; a holder with 5,000 comp tickets who transferred 1,000 to one recipient (so 4,000 and 1,000); a door event with 80,000 comp tickets; a 100-ticket event |

## A. Correctness under concurrency

Script: `load/scenarios/transfers-races.mjs` (`node load/scenarios/transfers-races.mjs`, `BG=30` adds background traffic, `OUT=` writes JSON). Two requests of a race are sent together, one of them 0 to 3 ms late at random (the transfer up to 16 ms late in T2, because a refund is slower) so that both orders of arrival occur.

Invariants checked in every round, by reading back through the API:

| Check | How it is read |
|---|---|
| Exactly one winner, and the loser fails as the spec words it | the two (or N) answers |
| The ticket matches the answers: status, `holder_email`, `transfer_count`, code changed or kept | `GET /api/orders/{orderId}` as the org owner |
| Only the new holder can open the ticket, and reads the same new code as the owner | `GET /api/tickets/{id}` as the old holder (404), the new holder (200), the losing recipients (404) |
| The old code is dead | check-in with it: 404 |
| No code of a void or checked-in ticket admits | check-in with every code ever seen for the ticket (the first, each later one, the current one): never 200 |
| After a transfer wins, the new code admits exactly once | check-in with it: 200, then 409 `already_checked_in` |
| Refunds: one refund entry per ticket for its price, order ends `refunded` | `GET /api/orgs/{orgId}/ledger`, order detail |
| Cancel: every ticket void, orders `refunded`, payments equal refunds per order, no transfer answers 200 once the cancel has answered, a later transfer is 409 | order detail, ledger, request times |
| One `ticket.transferred` event per transfer that answered 200 | deliveries of a webhook registered to a host that never resolves (nothing leaves the machine) |

### Summary of the reported runs (API container started 14:08:41 EST)

| Scenario | Quiet, 14:12:34 to 14:12:54 | With 30 background loops, 14:12:54 to 14:13:37 |
|---|---|---|
| T1 transfer vs check-in with the old code, 4 tickets a round (2 of them on their second code) | 10 of 10 ok. 40 tickets: transfer won 29, check-in won 11, none with two or no winners | 10 of 10 ok. Transfer won 36, check-in won 4 |
| T2 transfer vs refund, 4 tickets a round (2 in one order, 2 in their own) | 10 of 10 ok. Refund first (transfer 409 `ticket_void`) 8, transferred then refunded 32; 40 refund entries for 40 tickets | 10 of 10 ok. Refund first 4, transferred then refunded 36; 40 entries |
| T3 2 transfers of one ticket at once | 10 of 10 ok: one 200, one 404 every round | 10 of 10 ok |
| T4 10 transfers of one ticket at once | 10 of 10 ok: one 200, nine 404 every round | 10 of 10 ok |
| T5 chain of three transfers of each of 6 tickets while the event is cancelled | 10 of 10 ok. 60 tickets void after, 87 transfers got in before the cancel and 93 were refused, 12 chains completed, 0 transfers answered 200 after the cancel had answered, no code admits | 10 of 10 ok. 60 void, 71 in, 109 refused, 0 late |
| T6 (extra) 10 transfers at once of a ticket already transferred twice | 10 of 10 ok: one 200, nine 404, then the fourth transfer 409 `transfer_limit_reached` | 10 of 10 ok |
| `ticket.transferred` events vs transfers that answered 200 | 49/49, 32/32, 10/10, 10/10, 87/87, 30/30 | 56/56, 36/36, 10/10, 10/10, 71/71, 30/30 |
| 5xx or no response | 0 | 0 |

Background traffic in the second run: 30 loops on another org (list a recipient's tickets, read the public event, or buy a ticket, transfer it and check it in with the new code): 87,895 requests, 832 buy-transfer-check-in cycles, 0 unexpected answers.

Earlier runs of the same five scenarios (T1 to T5, before T1 and T2 were widened), on earlier builds: 14:03:54 (container started about 14:00), 14:04:50 quiet and 14:05:06 with background (container of 14:04:38): 150 more rounds, all ok, 0 5xx.

The first run, at 14:02, flagged every round. That was a defect in the scenario, not in the app: it expected the transfer's 200 answer to carry the new code, and the build leaves the code out of the answer to the previous holder (commit `1356182`, in line with "only the new holder and the org's owners and staff may see the new code"). The winners in that run were already right. The scenario now reads the new code as the owner and as the new holder, and reports an answer that shows the old holder the new code.

### Every round


**T1: transfer vs check-in with the old code** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 49 for 49 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 4 tickets: transfer won 2, check-in won 2, no single winner 0 |
| 2 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 3 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 4 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 5 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 6 | ok | 4 tickets: transfer won 2, check-in won 2, no single winner 0 |
| 7 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 8 | ok | 4 tickets: transfer won 2, check-in won 2, no single winner 0 |
| 9 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 10 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |

**T2: transfer vs refund** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 32 for 32 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 2 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 3 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 4 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 5 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 6 | ok | 4 tickets: refund first (transfer 409 ticket_void) 2, transferred then refunded 2, other 0; 4 refund entries |
| 7 | ok | 4 tickets: refund first (transfer 409 ticket_void) 2, transferred then refunded 2, other 0; 4 refund entries |
| 8 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 9 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 10 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |

**T3: 2 transfers of one ticket at once** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 10 for 10 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 1, other 0 |
| 2 | ok | 200 x 1, 404 x 1, other 0 |
| 3 | ok | 200 x 1, 404 x 1, other 0 |
| 4 | ok | 200 x 1, 404 x 1, other 0 |
| 5 | ok | 200 x 1, 404 x 1, other 0 |
| 6 | ok | 200 x 1, 404 x 1, other 0 |
| 7 | ok | 200 x 1, 404 x 1, other 0 |
| 8 | ok | 200 x 1, 404 x 1, other 0 |
| 9 | ok | 200 x 1, 404 x 1, other 0 |
| 10 | ok | 200 x 1, 404 x 1, other 0 |

**T4: 10 transfers of one ticket at once** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 10 for 10 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 9, other 0 |
| 2 | ok | 200 x 1, 404 x 9, other 0 |
| 3 | ok | 200 x 1, 404 x 9, other 0 |
| 4 | ok | 200 x 1, 404 x 9, other 0 |
| 5 | ok | 200 x 1, 404 x 9, other 0 |
| 6 | ok | 200 x 1, 404 x 9, other 0 |
| 7 | ok | 200 x 1, 404 x 9, other 0 |
| 8 | ok | 200 x 1, 404 x 9, other 0 |
| 9 | ok | 200 x 1, 404 x 9, other 0 |
| 10 | ok | 200 x 1, 404 x 9, other 0 |

**T5: chain of three transfers while the event is cancelled** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 87 for 87 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | cancel sent after 17 ms, took 35 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 2 | ok | cancel sent after 0 ms, took 52 ms; of 18 transfers 3 answered 200 and 15 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 3 | ok | cancel sent after 69 ms, took 38 ms; of 18 transfers 18 answered 200 and 0 were refused; 6 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 4 | ok | cancel sent after 51 ms, took 42 ms; of 18 transfers 13 answered 200 and 5 were refused; 1 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 5 | ok | cancel sent after 0 ms, took 30 ms; of 18 transfers 2 answered 200 and 16 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 6 | ok | cancel sent after 8 ms, took 46 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 7 | ok | cancel sent after 55 ms, took 31 ms; of 18 transfers 17 answered 200 and 1 were refused; 5 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 8 | ok | cancel sent after 29 ms, took 30 ms; of 18 transfers 7 answered 200 and 11 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 9 | ok | cancel sent after 5 ms, took 42 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 10 | ok | cancel sent after 35 ms, took 48 ms; of 18 transfers 9 answered 200 and 9 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |

**T6: 10 transfers at once of a ticket already transferred twice (extra)** (quiet): pass, 0 bad rounds of 10; ticket.transferred events 30 for 30 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 2 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 3 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 4 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 5 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 6 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 7 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 8 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 9 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 10 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |

5xx or no-response answers (quiet): 0


**T1: transfer vs check-in with the old code** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 56 for 56 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 2 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 3 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 4 | ok | 4 tickets: transfer won 3, check-in won 1, no single winner 0 |
| 5 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 6 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 7 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 8 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |
| 9 | ok | 4 tickets: transfer won 2, check-in won 2, no single winner 0 |
| 10 | ok | 4 tickets: transfer won 4, check-in won 0, no single winner 0 |

**T2: transfer vs refund** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 36 for 36 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 2 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 3 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 4 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 5 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 6 | ok | 4 tickets: refund first (transfer 409 ticket_void) 1, transferred then refunded 3, other 0; 4 refund entries |
| 7 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 8 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 9 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |
| 10 | ok | 4 tickets: refund first (transfer 409 ticket_void) 0, transferred then refunded 4, other 0; 4 refund entries |

**T3: 2 transfers of one ticket at once** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 10 for 10 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 1, other 0 |
| 2 | ok | 200 x 1, 404 x 1, other 0 |
| 3 | ok | 200 x 1, 404 x 1, other 0 |
| 4 | ok | 200 x 1, 404 x 1, other 0 |
| 5 | ok | 200 x 1, 404 x 1, other 0 |
| 6 | ok | 200 x 1, 404 x 1, other 0 |
| 7 | ok | 200 x 1, 404 x 1, other 0 |
| 8 | ok | 200 x 1, 404 x 1, other 0 |
| 9 | ok | 200 x 1, 404 x 1, other 0 |
| 10 | ok | 200 x 1, 404 x 1, other 0 |

**T4: 10 transfers of one ticket at once** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 10 for 10 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 9, other 0 |
| 2 | ok | 200 x 1, 404 x 9, other 0 |
| 3 | ok | 200 x 1, 404 x 9, other 0 |
| 4 | ok | 200 x 1, 404 x 9, other 0 |
| 5 | ok | 200 x 1, 404 x 9, other 0 |
| 6 | ok | 200 x 1, 404 x 9, other 0 |
| 7 | ok | 200 x 1, 404 x 9, other 0 |
| 8 | ok | 200 x 1, 404 x 9, other 0 |
| 9 | ok | 200 x 1, 404 x 9, other 0 |
| 10 | ok | 200 x 1, 404 x 9, other 0 |

**T5: chain of three transfers while the event is cancelled** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 71 for 71 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | cancel sent after 6 ms, took 106 ms; of 18 transfers 5 answered 200 and 13 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 2 | ok | cancel sent after 65 ms, took 299 ms; of 18 transfers 7 answered 200 and 11 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 3 | ok | cancel sent after 64 ms, took 129 ms; of 18 transfers 11 answered 200 and 7 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 4 | ok | cancel sent after 22 ms, took 259 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 5 | ok | cancel sent after 14 ms, took 169 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 6 | ok | cancel sent after 9 ms, took 95 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 7 | ok | cancel sent after 59 ms, took 109 ms; of 18 transfers 10 answered 200 and 8 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 8 | ok | cancel sent after 45 ms, took 96 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 9 | ok | cancel sent after 60 ms, took 86 ms; of 18 transfers 8 answered 200 and 10 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |
| 10 | ok | cancel sent after 46 ms, took 232 ms; of 18 transfers 6 answered 200 and 12 were refused; 0 of 6 chains complete; 200s sent after the cancel answered: 0; void after: 6 of 6 |

**T6: 10 transfers at once of a ticket already transferred twice (extra)** (30 background loops): pass, 0 bad rounds of 10; ticket.transferred events 30 for 30 transfers that answered 200

| Round | Result | Outcome |
|---|---|---|
| 1 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 2 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 3 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 4 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 5 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 6 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 7 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 8 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 9 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |
| 10 | ok | 200 x 1, 404 x 9, other 0; fourth transfer refused |

5xx or no-response answers (30 background loops): 0

Background traffic (30 background loops): {"loops":30,"requests":87895,"cycles_ok":832,"unexpected":0,"examples":[]}

## B. Performance at 50 concurrent clients

Script: `load/transfers-perf-k6.mjs` (seed: `load/transfers-perf-seed.mjs`, read-back: `load/transfers-perf-check.mjs`). Each phase ramps to 50 clients in 10 s and holds 45 s (mix 30 s, control 20 s, big list 15 s). Thresholds were written in the script before the run: p95 under 500 ms on every route, no 5xx, no missing answers; check-in p95 under 56 ms (45 ms in `1259-1722961.md`, plus 25%); GET /api/me/tickets first page p95 under 26 ms (the earlier ticket list, "P5 attendee list", 21 ms in `1240-c79d393.md` and `1259-1722961.md`, plus 25%). There is no earlier number for GET /api/me/tickets or GET /api/tickets/{id}.

### Run 2, 14:14:14 to 14:19:14 EST: the clean run (no restart, API container of 14:08:41)

| Route, 50 clients | Requests | p50 | p95 | p99 | max | Errors | 500 ms target | 25% rule |
|---|---|---|---|---|---|---|---|---|
| GET /api/tickets/{id} (80% the holder of 4,000, 20% the recipient of 1,000) | 242,175 | 7 ms | 19 ms | 55 ms | 629 ms | 0 | pass | no earlier number (earlier order detail: p95 13 to 22 ms) |
| GET /api/me/tickets, holder of 4,000: first page | 38,974 | 29 ms | 50 ms | 188 ms | 717 ms | 0 | pass | **fail**: 50 ms against the 26 ms limit (and 69% above the same-run control) |
| GET /api/me/tickets `?limit=100` | 19,356 | 29 ms | 50 ms | 116 ms | 680 ms | 0 | pass | |
| GET /api/me/tickets `?limit=100&cursor=` (random deeper page) | 19,548 | 29 ms | 50 ms | 132 ms | 692 ms | 0 | pass | |
| Check-in, all 50 clients, fresh codes | 37,889 | 53 ms | 124 ms | 323 ms | 1,658 ms | 0 | pass | **fail**: 124 ms against the 56 ms limit |
| of which the new code of a transferred ticket | 1,000 | 45 ms | 104 ms | 259 ms | 1,604 ms | 0 | pass | |
| of which never transferred | 36,889 | 53 ms | 124 ms | 327 ms | 1,658 ms | 0 | pass | |
| Mix, the shape of the earlier check-in figure (5% check-ins, 95% reads): check-in | 5,295 (3,388 x 200, 1,907 x 409 on reused codes) | 49 ms | 137 ms | 395 ms | 532 ms | 0 | pass | **fail**: 137 ms against 56 ms |
| Mix: GET ticket | 52,926 | 10 ms | 23 ms | 42 ms | 498 ms | 0 | pass | |
| Mix: GET /api/me/tickets first page | 26,282 | 10 ms | 23 ms | 41 ms | 319 ms | 0 | pass | |
| Mix: attendee list, 100-ticket event | 21,025 | 17 ms | 37 ms | 81 ms | 539 ms | 0 | pass | |
| Control: attendee list, 100-ticket event (earlier: p50 13 to 14, p95 21 ms) | 72,492 | 16 ms | 29 ms | 42 ms | 733 ms | 0 | pass | 38% above its own earlier figure |
| Big list: attendee list, 80,000-ticket event | 1,768 | 558 ms | 981 ms | 1,183 ms | 1,621 ms | 0 | **over 500 ms** (not one of the three routes) | |

`docker stats` during the run: 14:15:01 (GET ticket) API 71% CPU, database 148%, other containers 1,065%; 14:16:03 (me/tickets) API 75%, database 69%, others 712%; 14:17:05 (check-in) API 33%, database 122%, others 1,402%. API memory 214 to 235 MiB. No 5xx in the API log.

Read-back after the run (`node load/transfers-perf-check.mjs <seed> 41277`): tickets checked in 41,277 = check-ins that answered 200 41,277; every checked-in ticket has `checked_in_at`; 0 duplicate codes among 85,000; the holder still lists 4,000 tickets (all `transfer_count` 0) and the recipient 1,000 (all `transfer_count` 1). Pass.

Seed step, also a measurement: 1,000 transfers by one holder, 10 at once: 1,000 x 200, p50 11 to 23 ms, p95 20 to 73 ms over three seeds.

### Runs 1 and 3: restarted under load, timings not to be compared

| Run | What happened | Usable result |
|---|---|---|
| 1, 14:07:00 to 14:10:50 | API container replaced at 14:08:41, in the middle of the me/tickets phase | GET ticket before the restart: p50 7, p95 21 ms (221,763 requests, 0 errors). Read-back: 41,340 checked in = 41,340 answers of 200, across the restart |
| 3, 14:23:01 to 14:26:31, phases mix, control, me/tickets, check-in (meant as a quieter rerun; the machine was not quieter: others 697% to 1,067% CPU) | API container replaced at 14:24:39, in the me/tickets phase | Mix check-in p50 60, p95 119 ms; control p95 46 ms; check-in alone, answers of 200: p50 41, p95 101 ms (44,263), transferred codes p50 43, p95 139 ms (1,000), repeats (409) p50 31, p95 68 ms. Read-back: 49,716 = 49,716 |

### Does latency follow data size? (`load/transfers-scale-probe.mjs`, 14:20:34 to 14:22:15, API container of 14:20:26, host-side Node client)

| Request | 1 client: p50 / p95 | 50 clients: p50 / p95 |
|---|---|---|
| Check-in, 40 events of 100 tickets | 8 / 17 ms | 37 / 169 ms |
| Check-in, one event of 5,000 tickets | 11 / 96 ms | 40 / 187 ms |
| Check-in, one event of 80,000 tickets | 8 / 15 ms | 33 / 97 ms |
| Attendee list first page, 100 tickets | 3 / 5 ms | 27 / 45 ms |
| Attendee list first page, 5,000 tickets | 5 / 8 ms | 23 / 39 ms |
| Attendee list first page, 80,000 tickets | 114 / 243 ms | 605 / 976 ms |
| GET /api/me/tickets first page, holder of 60 | 3 / 5 ms | 19 / 32 ms |
| GET /api/me/tickets first page, holder of 1,000 | 3 / 5 ms | 21 / 30 ms |
| GET /api/me/tickets first page, holder of 4,000 | 3 / 5 ms | 15 / 25 ms |

Check-in and GET /api/me/tickets do not slow down with the size of the event or of the holder's list. The attendee list does.

## Every 5xx and every timeout or missing answer

- 5xx: 0 in every run (races, background traffic, three k6 runs, probe; also 0 lines with a 5xx status in the API container's request log after each k6 run).
- Run 1: 17,016 requests without an answer, all sent between 14:08:39 and 14:08:43 EST (connection refused, EOF, reset) while the API container was being replaced. Five of them hung for 30.3 s and were reset at 14:09:09 to 14:09:12. All were GET /api/me/tickets.
- Run 3: 14,627 requests without an answer, all sent between 14:24:36 and 14:24:40 EST, same cause (container start 14:24:39); one hung 30.5 s. All were GET /api/me/tickets.
- The coordinator's notes say these restarts are the landing work and not findings. Nothing was lost across them: both read-backs match.
- Races: 0 timeouts, 0 missing answers.

## Findings

### P1 (performance, not proven a regression): check-in and GET /api/me/tickets are not within 25% of the earlier numbers as measured

What was measured: check-in p95 124 ms with 50 clients all checking in, and 137 ms (run 2) and 119 ms (run 3) when check-in is 5% of a 50-client mix, against 45 ms in `1259-1722961.md` (59 ms in `1240-c79d393.md`). GET /api/me/tickets first page p95 50 ms against 21 ms for the earlier ticket list.

Why this is not yet a regression verdict:

1. The same-run control (attendee list on a 100-ticket event, the earlier P5 route and data size) measured p95 29 ms in run 2 and 46 ms in run 3 against 21 ms earlier. The machine was 38% to 120% slower on an unchanged route.
2. The earlier check-in figure includes many 409 answers. That mix reused seeded codes: `1259-1722961.md` counts 8,749 non-2xx answers in a run with roughly 13,300 check-ins (5% of 266,849 requests), and `1240-c79d393.md` explains the non-2xx as repeat check-ins and repeat pays. The exact share is not recorded. A repeat costs less than a first check-in (run 3: 409 p50 31 ms, 200 p50 41 ms), and the new runs measure mostly first check-ins.
3. Relative to the attendee list inside the same mix, check-in was 2.0x at p50 and 2.1x at p95 earlier (28/14 and 45/21 ms), and 2.6x to 2.8x at p50 and 2.5x to 3.7x at p95 now (49/17, 137/37 ms in run 2; 60/23, 119/47 ms in run 3). So check-in may have become somewhat slower relative to reads, or point 2 explains it. The two mixes also differ: the earlier one had order creation and payment in it, this one has only reads beside the check-ins.
4. GET /api/me/tickets was as fast as GET ticket inside the mix (p95 23 ms) and faster than the attendee list there (37 ms). Its 50 ms comes from the phase where all 50 clients list the same holder's tickets, half of them with 100-item pages (40 KB answers).

What the data does show: a transferred ticket's new code checks in as fast as a never-transferred one (p50 45 against 53 ms, p95 104 against 124 ms in run 2), so the transfer feature adds no visible cost to check-in; and neither route depends on data size.

Reproduce:

```
node load/transfers-perf-seed.mjs /tmp/seed.json
docker run --rm -i --add-host=host.docker.internal:host-gateway -e SEED="$(cat /tmp/seed.json)" \
  -e BASE_URL=http://host.docker.internal:8190 grafana/k6 run --quiet - < load/transfers-perf-k6.mjs
```

Proposed next step: run `PHASES=mix,control` of the same script against the last build before transfers and against this build, back to back, on a machine with nothing else running and no restarts. If check-in is still more than 25% slower relative to the control, look at what the check-in transaction now does besides the status update (the lookup by code, the webhook event row, the second authorization pass).

### P2 (performance, outside the three routes): the attendee list slows with the size of the event

`GET /api/orgs/{orgId}/events/{eventId}/attendees` (first page, default limit) on an event with 80,000 tickets: one client p50 114 ms, p95 243 ms; 50 clients p50 558 to 605 ms, p95 976 to 981 ms, max 1,621 ms, over the 500 ms target. On events of 100 and 5,000 tickets the same request takes 3 to 5 ms with one client. The earlier runs only had 100-ticket events, so this was not visible before, and it may predate transfers.

Reproduce:

1. Register a user, create an org, create and publish an event with one free ticket type named `Door` (quantity 1,000,000).
2. `POST /api/orgs/{orgId}/events/{eventId}/attendees/import` 80 times, each a CSV of 1,000 rows `email,name,Door` (made-up emails). (`node load/transfers-perf-seed.mjs /tmp/seed.json` does this.)
3. `GET /api/orgs/{orgId}/events/{eventId}/attendees` as the owner, once: about 100 ms. With 50 clients at once: `-e PHASES=big` on the k6 command above, or `node load/transfers-scale-probe.mjs /tmp/seed.json`.

Proposed fix (black-box, so no file and line): the first page should cost the same whatever the event's size. The growth points at the query sorting or counting all of the event's tickets per request; an index that matches the list's filter and order (event, then the sort key and id used by the cursor) and no per-request total would make it a short range scan. Add a regression check that the first page of a large event stays near the small-event time.

### Notes, not findings

- The transfer's 200 answer does not include `code` for the caller (the previous holder). The new holder and the org owner read the new code; the old holder gets 404 on the ticket.
- After an event is cancelled, a transfer answers 409 `ticket_void` and check-in answers 409 `ticket_void`.
- Transfers that lose to a cancel are refused with 409 `ticket_void` or, for later links of the chain, 404 (the caller never became the holder).

## Files

- `load/transfers-env.mjs`: pins the scripts to http://localhost:8190 and refuses any other target.
- `load/scenarios/transfers-races.mjs`: scenarios T1 to T6.
- `load/transfers-perf-seed.mjs`, `load/transfers-perf-k6.mjs`, `load/transfers-perf-check.mjs`: performance seed, k6 phases, read-back.
- `load/transfers-scale-probe.mjs`: latency against data size.

Nothing was committed, pushed, rebuilt, restarted or stopped by this pass. The only containers started were short-lived `grafana/k6` runs. Test data (orgs, events, about 265,000 comp tickets) was left on the disposable stack.
