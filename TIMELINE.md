# Timeline

How the build was steered: the current status, then one line per steering moment. Times are EST on 2026-12-05.

## Status

- **Phase:** every module is on main (12:37). Now: review fixes, the second review of the money and stock code, acceptance, load and security runs.
- **Tests:** 101 of 102 test files green on main. The one red file holds a test that misread the spec (cancelling a free order, which the spec creates as paid); its writer is correcting it.
- **Open:** review fixes still to land for orders, events, door and the foundation; the landing script is being changed so landings queue (one builder was refused twice while main kept moving).
- **Running checks:** Fable 5.2 high-effort review of orders, refunds and the ledger; acceptance judge (spec and running API only); load and stress agent; security pass with Semgrep, Gitleaks, Trivy and Schemathesis; an independent contract tester.
- **Next:** land the review fixes, read the acceptance and security reports, then wait for the addendum.

## Log

| Time | Who | What happened |
|---|---|---|
| 10:45 | Organizer | Spec released. |
| 10:48 | Lead session | Empty repo created, harness vendored with `install.sh vendor <repo> event`, spec copied verbatim to `SPEC.md`, first commit pushed. |
| 10:50 | Operator | Decided to hand in a steering summary in place of raw chat logs (logs are optional), and to keep README and DECISIONS as plain technical docs. |
| 10:52 | Operator | Approved two edits to `.agent-harness.json` (agents may not edit it on their own): health URL to `/api/health`, compose file to `docker-compose.yml`, both from the spec's runtime contract. |
| 10:53 | Operator | Stopped the first two agents a minute after they started, before they wrote anything: plan first, then build. |
| 11:25 | Operator | Approved the build plan: one lead, a foundation builder, module builders in separate worktrees with their own Docker stacks, test writers on a different model from the builder of the same module, reviews by a second model family, and a landing script in place of the hooks. |
| 11:27 | Operator | Chose Node 24 and PostgreSQL 17 over the plan's Node 22 and PostgreSQL 16. |
| 11:30 | Lead session | Wrote `HARNESS.md` (rules, agents, commands) and seeded `DECISIONS.md` with 42 calls and the object shapes before any code, so tests and code share one reading of the spec. |
| 11:32 | Lead session | Started the foundation builder and four test writers. |
| 11:40 | Lead session | Ruled on four points the test writers raised and recorded them before any module code existed: the order's state is checked before the tickets on a refund (D31), local times are echoed as sent (D18), `event_cancelled` comes first on edits (D22, D23), cursors are bound to their list (D7). Sent two test writers back to match. |
| 11:45 | Operator | Asked for a forecast of the afternoon addendum. Four cheap preparations from it went into the builder briefs as constraints (one pricing function, the idempotency fingerprint over the whole body, one function for order state changes, roles declared per route). |
| 11:50 | Operator | Rule: every significant change is reviewed by a model that did not write it (Claude Fable 5.2 at high effort, or Codex `gpt-6.2-astra` at xhigh). Written as `harness/workflows/review-after-change.md`; `land.sh` now starts the review itself. |
| 11:53 | Lead session | Foundation step 1 accepted (stack up in 10 s, generated secrets, about 100 pipeline checks). Started the events, orders, door and webhooks builders in worktrees and sent the foundation builder on to auth, orgs and members. |
| 11:59 | Reviewer (Codex) | First automatic review, of the foundation: 14 findings from its own probes. |
| 12:03 | Lead session | Triage: 13 accepted, 1 rejected. One decision changed on the evidence of two independent readers (D28: any supplied value other than the two cards is `invalid_card`). Fixed a race in `land.sh` that the review found in the gate itself. |
| 12:00 | Gate | First full run of `land.sh`: baseline on main, 11 of 76 test files green (auth, orgs, members, platform). Door, events and webhooks landed their first slices by 12:07 (31 of 77). |
| 12:02 | Lead session | Fixed two faults in `land.sh` before they could bite: a run now uses a private copy of the script (a rebase could change it mid-run), and an all-green batch no longer ends the script early (found by the foundation builder reading it). |
| 12:03 | Operator | Asked that every stage name the harness piece it runs under. Added the stage table to HARNESS.md; briefs name the agent definition, skill or workflow they follow. |
| 12:04 | Operator | Asked for a written spec of the load, stress and security tests, run by different models and harnesses while features are built and again at the end. Wrote `docs/TEST-PLAN.md` (10 performance, 13 correctness-under-load and 12 security checks with pass criteria) and started the load agent on its own stack (port 8186). |
| 12:07 | Reviewer (Codex) | Review of the door landing: 9 findings, among them a check-in that could be ordered after the caller's removal from the org, and a cover upload that accepted a file with only a PNG signature. Sent to the builder as constraints with a regression test required for each. |
| 12:09 | Lead session | The independent tester's provider refused the attack half of its brief. Kept it on contract and concurrency testing and left attack runs to the Claude reviewer and the security pass; did not reword the brief to get around the refusal. |
| 12:10 | Operator | Asked whether a specialised open-source security agent or scanner should run against the API in place of home-made scripts. Research started; nothing is run until it reports. |
| 12:12 | Foundation builder | All 9 accepted review findings fixed, each with a regression test that failed before the fix; baseline 40 of 86 files green. One fix went further than the constraint, with the reason recorded: sales times are now stored to the millisecond, because whole-second storage rounds and could turn a valid window into an empty one. |
| 12:13 | Operator | Asked to retry the independent attack tester with the owner's authorization stated. Retried once with it stated plainly; the provider refused again. Stopped there; attack testing stays with Claude agents and the security tools under research. |
| 12:15 | Reviewer (Codex) | Reviews of the auth, events and webhooks landings: 2 P0s (two owners removing each other at once; a webhook registration finishing after its caller was removed), 11 P1s. A verifier is reproducing the P0s before any fix brief; the other findings went to their builders with a regression test required first. Three events findings were routed to the orders and refunds work instead, because they depend on seams those modules provide. |
| 12:20 | Reviewer (Fable 5.2, high effort) | Found what five Codex reviews had only seen module by module: the pipeline authorizes a request when its headers arrive, and the caller chooses when to send the body, so a request could complete after logout or removal. Shown live with a raw socket. One general fix in the pipeline replaces three per-module patches as the main defence; the per-module write-time checks stay. |
| 12:21 | Verifier | Reproduced both P0s before any fix: the webhook one in 30 of 30 rounds; the owners one refuted as first stated (two owners) and confirmed in its real form (three owners). The fix brief carries the verifier's ordering constraint so the two-owner rule already pinned by tests does not change. |
| 12:22 | Lead session | Chose the security tools from the research: Semgrep, Gitleaks and Trivy (pinned to the image already on the machine, after this year's compromised Trivy releases), Schemathesis with two tenants on a generated OpenAPI file, and our own two-tenant script for writes, which no open-source tool covers. All free and local. The paid LLM scanner is left for the operator to decide. |
| 12:26 | Webhooks builder | Webhooks finished with all 8 review fixes. Reported honestly that 4 of the 8 have no regression test that fails (they need a stopped process or a special resolver), and that three test files were red only because this network resolves a public example name to the local machine. The address rule was left strict; the tests were changed to use a name that never resolves. |
| 12:35 | Load agent | First load results on a seeded org (100 events, 10,000 tickets, 5,000 ledger entries): double payment, same-key orders, payment racing cancel and expiry, double check-in, lapsing holds and webhook delivery across restarts all pass 10 rounds. |
| 12:36 | Lead session | The gate starved a builder: with five builders landing and others committing docs and tests, main moved during every 4-minute test run, and one landing was refused twice. Decided: landings queue one at a time, and a move on main outside the app code no longer forces a retest. Handed the script change to a separate agent with tests in a scratch copy, because the gate is in use. |
| 12:37 | Refunds builder | Refunds, the ledger, the waitlist routes and event cancellation landed in one landing: 101 of 102 test files green. It disputed one test with the spec clause quoted and left it red; the lead agreed and sent the test back to its writer. It also reported a limit it did not fix (a client paging the ledger during concurrent payments can miss an entry until it pages again); kept as a documented limit, since the fix would serialise payments per organization. |
| 12:39 | Lead session | Started the second review of the money and stock code (Fable 5.2, high effort, live requests) and the acceptance judge, which reads only the spec and talks only to the running API. |

