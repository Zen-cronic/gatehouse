# P7 with and without a backlog of lapsed holds, commit 3ef2bfd

The perf worktree's stack, fresh volumes, base seed, default hold. The backlog is one P7 run of unpaid orders whose holds were then moved into the past in the stack's own database (the state ten minutes after the run). The two P7 runs have their own reports, named in the timeline; each records the lapsed count before it ran.

## Timeline

- 15:26:01 fresh stack at 3ef2bfd with the default 600 s hold
- 15:27:37 order creation run done, pending orders: 69630
- 15:27:38 holds moved into the past; lapsed pending orders: 69630
- 15:27:38 P7 with the backlog
- 15:28:49 pass 1, fail 0 , skipped 0 report: reports/load/1527-3ef2bfd.md 
- 15:28:50 lapsed pending orders reached 0 after 1 s of waiting (from the end of the backlog P7 run)
- 15:28:50 P7 without the backlog
- 15:30:02 pass 1, fail 0 , skipped 0 report: reports/load/1528-3ef2bfd.md 

## Numbers (measured and inferred kept apart)

The same script on `71425cb`, before the fix, is `1513-71425cb-backlog.md`.

| Run | Commit | Lapsed pending orders before | P7 p50 | P7 p95 | P7 p99 | Requests in the run | Database CPU at 40 s | Machine load average |
|---|---|---|---|---|---|---|---|---|
| With the backlog (1515-71425cb.md) | 71425cb, before | 59,482 | 56 ms | 152 ms | 499 ms | 42,038 orders created | 696% | 20.1 |
| Without it (1516-71425cb.md) | 71425cb, before | 0 | 43 ms | 109 ms | 317 ms | 56,842 orders created | 158% | 17.4 |
| With the backlog (1527-3ef2bfd.md) | 3ef2bfd, after | 68,749 | 34 ms | 74 ms | 208 ms | 74,619 requests | 251% | 15.2 |
| Without it (1528-3ef2bfd.md) | 3ef2bfd, after | 0 | 32 ms | 84 ms | 224 ms | 76,545 requests | 303% | 18.1 |

- Measured: with the fix a backlog of 68,749 lapsed holds no longer shows in P7: p95 74 ms with it and 84 ms without, 74,619 and 76,545 requests, and the database's CPU is no higher with the backlog than without.
- Measured: the count of lapsed orders read 0 at the first check after the run, as before the fix. This script does not time the clearing itself. Timed separately (H16 in `docs/decisions/orders.md`): 100,000 lapsed holds written at once on ticket types nobody was ordering clear in 3.3 s and 5.6 s with the fix; before it the sweeper alone expired 134 a second there, because it took one transaction for each order.
- Why the two "before" figures differ (at least 800 a second in this script, 134 a second in the timed run): in this script the P7 buyers order on the same ticket types that carry the backlog, so their own requests expire most of it; the timed run put the backlog where no request touches it, which leaves the sweeper alone.
- During both runs of this report a second stack on the same machine was running race scenarios.

