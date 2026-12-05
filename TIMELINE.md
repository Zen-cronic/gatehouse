# Timeline

How the build was steered: the current status, then one line per steering moment. Times are EST on 2026-12-05.

## Status

- **Phase:** module builds. On main: auth, orgs, members, events and ticket types, the first slices of door and webhooks. Still building: orders (then refunds), the rest of door and webhooks.
- **Tests:** 31 of 77 test files green on main at 12:07 (the rest wait on modules not built yet).
- **Open findings:** 13 from the review of the foundation and 7 from the review of the door module, all with their builders. None is a cross-tenant hole.
- **Running checks:** second reviewer on the auth and pipeline code, load and stress agent on its own stack, an independent contract tester, reviews of the events and webhooks landings.
- **Next:** orders lands, then refunds starts; first attack run once orders is in.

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
