# Harness

How coding agents build this repo: where the harness files are, which agents and models do what, the rules they follow, and the commands that gate the work. This file was written before the first line of app code and is used during the build. The steering summary and the checkpoint history at the end are filled in as the day goes.

## Where the harness lives

| Path | What it is |
|---|---|
| `AGENTS.md`, `CLAUDE.md` | The always-loaded rules for every agent |
| `.claude/agents/` | Agent definitions: `test-writer`, `reviewer`, `acceptance-judge` |
| `.claude/skills/` | Task skills: `spec-to-tests`, `change-request`, `security-pass`, `load-pass`, `compose-check`, `docs-pass`, `attempts-log`, `commit-split`, `log-scrub` |
| `harness/workflows/timed-spec-build.md` | The workflow for a one-day build to a written spec |
| `harness/workflows/review-after-change.md` | The rule that every significant change is reviewed by a model that did not write it, and what happens to a finding (written during the event) |
| `harness/review-focus.md` | This project's risk list, given to every reviewer |
| `harness/hooks/` | Ship gate, done check and compaction hooks (see "What enforced what") |
| `harness/scripts/` | `compose-check.sh` (fresh-clone start), `check-clean.sh` (secret and private-word scan), `land.sh` (the landing gate), `new-worktree.sh` (a builder's worktree and stack), `review.sh` (the second-model review) and `check-doc-links.mjs` (the doc pointer check), the last four written during the event |
| `.agent-harness.json` | The check commands the hooks and scripts read |
| `TIMELINE.md` | The lead's steering log and current status |
| `DECISIONS.md`, `docs/decisions/` | Judgment calls where the spec is silent |
| `docs/trace/` | Requirements mapped to tests |
| `docs/TEST-PLAN.md` | The load, stress and security scenarios with pass criteria, and which model or harness runs each and when |

The harness was copied in from https://github.com/Zen-cronic/agent-harness with `install.sh vendor <repo> event`, before the first project file. Its version is in `harness/HARNESS_VERSION`.

## Which harness piece runs each stage

Every brief names the piece it runs under. All of them are in this repo.

| Stage | Harness piece |
|---|---|
| Rules for all work | `AGENTS.md` hard rules, and the rules in this file |
| The day's shape | workflow `harness/workflows/timed-spec-build.md` |
| Tests from the spec | agent `test-writer`, skill `spec-to-tests` |
| Landing a change | `harness/scripts/land.sh`, `harness/scripts/new-worktree.sh` |
| Review of every landing | agent `reviewer`, workflow `harness/workflows/review-after-change.md`, `harness/scripts/review.sh` |
| A failed attempt, three times | skill `attempts-log`, `ATTEMPTS.md` |
| A change to the spec (addendum) | skill `change-request` |
| Acceptance against the running API | agent `acceptance-judge` |
| Attack runs, as modules land and at the end | skill `security-pass`, `docs/TEST-PLAN.md` |
| Load and stress runs, as modules land and at the end | skill `load-pass`, `docs/TEST-PLAN.md` |
| Fresh-clone start | skill `compose-check`, `harness/scripts/compose-check.sh` |
| Docs | skill `docs-pass` |
| Before the repo goes public | `harness/scripts/check-clean.sh`, skill `log-scrub` |
| Splitting a mixed working tree into commits | skill `commit-split` |

## How the work is organised

- One lead session coordinates. It writes briefs, starts agents, rules on findings and keeps `TIMELINE.md` current. It writes no app code.
- Workers are sub-agents. Each gets a written brief with the paths it owns, its limits and what it must report.
- Test writers work from `SPEC.md` and `DECISIONS.md` only and never open the app code. Builders never edit tests.
- Reviewers and the acceptance judge never see the conversation that produced the code.
- A separate verifier reproduces every review finding (a curl or a failing test) before a builder is asked to fix it.
- A mistake made twice becomes a rule in this file.

## Agents and models

| Agent | Model | Owns |
|---|---|---|
| Lead | Claude Fable 5.2 | `TIMELINE.md`, `HARNESS.md`, `DECISIONS.md`, `ATTEMPTS.md`, `SPEC.md`, `harness/scripts/land.sh`, briefs, rulings on findings |
| Builder: foundation | Claude Fable 5.2 | Skeleton, Docker files, config, request pipeline, pagination, the full schema, auth, orgs, members, a stub for every module |
| Builder: events | Claude Opus 5.5 | Events, ticket types, time zones, public routes |
| Builder: orders | Claude Fable 5.2 | Orders, idempotency, payments, cancel, expiry, stock release and waitlist promotion, ledger writes |
| Builder: refunds | Claude Fable 5.2 | Refunds, ledger route, waitlist routes, event-cancel effects |
| Builder: door | Claude Opus 5.5 | Check-in, attendees, CSV import and export, cover images |
| Builder: webhooks | Claude Opus 5.5 | Webhook routes, URL rules, delivery worker |
| Test writers, one per spec area | Opus 5.5 where the builder is Fable; Fable 5.2 where the builder is Opus | `tests/`, `docs/trace/` |
| Reviewer | Claude Fable 5.2 at high effort, no conversation context | Reports only |
| Second reviewer | Codex CLI, `gpt-6.2-astra` at `xhigh` effort, read-only sandbox; started by `land.sh` after every landing | Reports only |
| Verifier | Claude Opus 5.5 | Reproduces each finding |
| Trace auditor | Codex CLI | Compares the spec with the tests |
| Acceptance judge | Claude Fable 5.2 | Sees the spec and the running API only |
| Load agent | Claude Opus 5.5 | `load/`, the seed script, `reports/` |
| Docs agent | Claude Opus 5.5 | README, ARCHITECTURE, SECURITY |

Why the models differ:

- The strongest model builds where a bug costs most: the foundation, and the money and stock code.
- A test writer never shares a model with the builder of the same module, so the two readings of the spec are independent.
- Security-relevant code gets two independent reviews, one of them from a second model family.

## Rules for every agent

1. Read `SPEC.md`, `DECISIONS.md` and `AGENTS.md` before writing anything. `SPEC.md` is the scored contract. Section A of `DECISIONS.md` is binding: follow it even where you would have chosen otherwise, and say so in your report.
2. Write only inside the paths your brief gives you. Read nothing outside this repo.
3. Git: stage explicit paths only, never `git add -A` or `git add .`. If `.git/index.lock` exists, wait a few seconds and retry; never delete it. Never pull, rebase, stash, reset, amend or force-push unless your brief or `land.sh` does it for you.
4. Commits are small and conventional: `type(scope): subject`, in plain language. End each message with one trailer line, `Co-Authored-By: Claude <model> <noreply@anthropic.com>`, and no session links.
5. A new judgment call goes in your own decisions file (`docs/decisions/<module>.md` for builders, your trace file for test writers) and in your report.
6. Three failed attempts at the same problem: stop, take the simplest version that passes, and report what you tried.
7. Sample names in tests, seeds and docs are plain made-up full names and organisations, not the usual placeholders.
8. No secrets, tokens, passwords or card numbers in code, tests, logs, commits or docs.
9. Report what ran, what passed, what failed and what you skipped, with the commands. A partial result is called partial.

## Rules for test writers

Adopt `.claude/agents/test-writer.md` and follow `.claude/skills/spec-to-tests/SKILL.md`.

- **Sources:** `SPEC.md` and `DECISIONS.md` only. Never open `src/`, `migrations/`, `Dockerfile`, `docker-compose.yml` or `package.json`.
- **Framework:** `node:test` with the global `fetch`, `FormData` and `Blob`. No npm dependencies. Files end in `.test.mjs` and run with `node --test --test-force-exit --test-timeout=60000 "tests/**/*.test.mjs"`. Each file must also pass when run alone.
- **Base URL:** from the environment variable `BASE_URL`, default `http://localhost:8080`.
- **Isolation:** no file relies on a clean database or on another file. Each creates its own users, orgs and events with unique emails and slugs.
- **Assertions:** the status, the exact error code, and the shapes the spec or `DECISIONS.md` define. Where both are silent, assert nothing and add an `ASSUMED` row to the trace file.
- **Decision ids:** a test that pins a call from `DECISIONS.md` names it in its title, for example `D3: timestamps have no milliseconds`.
- **Size:** one topic per file, about 300 lines at most. The landing gate tracks pass and fail per file.
- **No sleeps,** except in the two gated kinds below. Close every server and handle you open.
- **Tests that wait for a hold to expire** go in files named `*.expiry.test.mjs`. They skip unless `ORDER_HOLD_SECONDS` in the environment is between 1 and 5; the stack is then started with the same value.
- **Tests that need a webhook delivered** go in files named `*.delivery.test.mjs`. They skip unless `WEBHOOK_TEST_HOST` is set. They start an HTTP server on the host (port 0, all interfaces) and register `http://${WEBHOOK_TEST_HOST}:<port>/...`. The stack then has `WEBHOOK_ALLOWED_HOSTS` set to that host. Read `WEBHOOK_RETRY_BASE_SECONDS` from the environment (default 2).
- **Commits:** tests and your trace file only, in small commits, straight to `main` in the main checkout. After each commit run `git push origin main`; if it is rejected, carry on.
- **Running:** you never start, stop or rebuild Docker. When `curl -s http://localhost:8080/api/health` answers and the routes you test exist, run your files to debug your tests. Where you believe the app is wrong, leave the test as the spec reads and report it. Until then, check that each file loads with `node --check`.

Shared helpers live in `tests/helpers/`. Import them, do not copy them, and rely only on these exports:

- `api.mjs`
  - `BASE_URL`
  - `api(method, path, { token, body, headers, form } = {})` returns `{ status, headers, body, text }`. It sends JSON when `body` is given and multipart when `form` is a `FormData`. The returned `body` is the parsed JSON, or `null`.
  - `uniq(prefix)` returns a short unique lower-case string that is safe in emails and slugs.
  - `expectError(res, status, code)` asserts the status and `body.error.code`.
- `fixtures.mjs`
  - `registerUser(overrides)` returns `{ user, token, email, password, name }`.
  - `createOrg(token, overrides)` returns the org.
  - `addMember(ownerToken, orgId, email, role)` returns the response.
  - `createEvent(token, orgId, overrides)` returns a draft event. Defaults: zone `America/Toronto`, starting about 30 days ahead, 2 hours long.
  - `createTicketType(token, orgId, eventId, overrides)` returns the ticket type. Defaults: `price_cents` 2500, `quantity` 10.
  - `publishEvent(token, orgId, eventId)` returns the event.
  - `setupPublishedEvent({ quantity, price_cents, max_per_order } = {})` returns `{ owner, org, event, ticketType }`.
  - `createOrder(token, eventId, items, { key } = {})` returns the response. It sends a fresh `Idempotency-Key` unless `key` is given.
  - `payOrder(token, orderId, card = '4242424242424242')` returns the response.
  - `buyTickets(token, eventId, ticketTypeId, quantity = 1)` creates and pays an order and returns `{ order, tickets }`.
  - `localTime(daysFromNow, hour = 10)` returns a wall-clock string `YYYY-MM-DDTHH:mm`. Negative days give the past.

A helper that is not listed goes in your own `tests/helpers/<area>.mjs`.

## Rules for builders

- **Module boundaries:** the foundation creates every table and an empty, registered stub for every module. After that a builder edits only its own module folders, its own migration number range and `docs/decisions/<module>.md`.
- **Migration ranges:** foundation 0001 to 0099, events 0100 to 0199, orders 0200 to 0299, refunds 0300 to 0399, door 0400 to 0499, webhooks 0500 to 0599.
- **Tests:** never edit an existing test. Report a test you think misreads the spec. A regression test for a confirmed finding may be added as a new file under `tests/regression/`.
- **Worktrees:** after the foundation, each builder works in its own git worktree on branch `build/<module>`, with its own Docker stack on its own port. The worktree's git-ignored `.env` sets the compose project name and the port.
- **Landing:** the only way onto `main` is `harness/scripts/land.sh`, run from the worktree. It rebases on `main`, rebuilds the stack, runs every test file, refuses if a file that was green on `main` is now red, fast-forwards `main` and pushes. A landing may wait in the queue for many minutes, so run it in the background and read its output, never under a short timeout.

## Commands

| What | Command |
|---|---|
| All tests | `node --test --test-force-exit --test-timeout=60000 "tests/**/*.test.mjs"` |
| Land a branch (landings queue on one lock; app code committed straight to `main` runs under the same lock with `--hold`) | `harness/scripts/land.sh`, or `harness/scripts/land.sh --hold <command...>` from the main checkout |
| Fresh-clone start | `harness/scripts/compose-check.sh --no-env` |
| Secret and private-word scan | `harness/scripts/check-clean.sh --history` |
| Doc pointers: paths, headings, ids, scripts and commits named in every Markdown file exist | `node harness/scripts/check-doc-links.mjs` |
| Create a builder worktree | `harness/scripts/new-worktree.sh <name> <port>` |
| Second-model review of a range | `harness/scripts/review.sh <base> [<head>]` |
| Second-model review of the whole tree | `harness/scripts/review.sh --full` |

## Reviews

Every significant change is reviewed by a model that did not write it: see `harness/workflows/review-after-change.md`. `land.sh` starts the Codex review of each landing by itself. Changes to authentication, tenancy, money, stock, uploads or outbound requests also get the Claude reviewer. A separate verifier reproduces each finding before a fix is asked for.

### Review log

| Time | Range | Reviewer | Findings | Confirmed | Fixed in |
|---|---|---|---|---|---|
| 11:59 | `fb249c2..ed52a2f` (foundation: pipeline, schema, seams, gate scripts) | Codex `gpt-6.2-astra`, xhigh | 14 | 13 accepted (9 code, 2 tests, 1 decision changed: D28, 1 gate script); 1 rejected (D31 kept, reason in DECISIONS.md) | `a16750c` to `c8a28da`, 9 fixes each with a regression test; the 2 test findings in `fa972db`; the gate script in `deb235f` |
| 12:07 | `d8f29a0..22efc1f` (door: check-in, attendees, CSV, covers) | Codex `gpt-6.2-astra`, xhigh | 9 and 2 questions | 7 sent to the door builder with constraints; 2 were already open against shared code | `057f834`, `88ece2a`, `21a08ad`, `bad2452`, `4e016be`, `15bf966` (landed in `6eb027c` at 12:20) |
| 12:08 | `ed52a2f..d8f29a0` (auth, orgs, members) | Codex `gpt-6.2-astra`, xhigh | 9 | Its P0 (owners removing each other) was sent to a verifier: refuted for two owners, confirmed for three (a removed owner's write still went through). 2 were already fixed; 6 sent to the foundation builder | `4b73989` (caller re-checked inside the owner lock), `636dacb`, `bc6f3dc`, `fabfbcb` |
| 12:09 | `2ac6fc2..0b933b1` (events, ticket types) | Codex `gpt-6.2-astra`, xhigh | 9 | 6 sent to the events builder; 3 depend on the orders and refunds seams and were routed there | pending |
| 12:11 | `e333000..3ff323a`, `a16750c..f685216` (webhooks) | Codex `gpt-6.2-astra`, xhigh | 10 | Its P0 (a registration finishing after the caller's removal) confirmed by the verifier in 30 of 30 rounds; all sent to the webhooks builder | `b96bd2e`, `a3459dc` and tests, landed in `8e399b5` at 12:26: 8 fixes, 4 with a test that fails without the fix; the builder reported that 3 cannot be shown from outside the process and 1 needed no change |
| 12:20 | `fb249c2..d8f29a0` (pipeline, auth, orgs, schema, Docker) | Claude Fable 5.2, high effort, with live requests | 3 and 13 questions | All 3 shown live by the reviewer: a request authorized before its body arrives still runs after logout or removal; a cursor usable by another caller; the API connecting as a database superuser. Sent to the foundation builder; 3 questions about the stock seam sent to the orders builder | `880bf62` (caller checked again after a held-back body), `9b1c091` (cursor bound to its caller), `5357830` (limited database role; migrations run as the owner in a one-shot service) |
| 12:14 | `c621635..eb7d348` (events docs) | Codex `gpt-6.2-astra`, xhigh | 3 | 1 closed by the refunds landing (the cancel handler is now registered); 1 already open (stock shown on reads must not count lapsed holds: the orders builder wrote the function, the events builder calls it); 1 low (time zone alias casing), with the events builder | `efb5288` (lapsed holds left out of stock on reads and released before a quantity check), `625b508` (zone names) |
| 12:20 | `eb7d348..e7e1b2f` (orders, payments, idempotency, expiry) | Codex `gpt-6.2-astra`, xhigh | 9 | Read by the orders builder itself, which drafted fixes with regression tests while its landing waited in the gate | `badc1ac`, `a3f5e84`, `4f4beec`, `f68d650` (landed 12:54) |
| 12:25 | `da0628f..6eb027c` (door fixes) | Codex `gpt-6.2-astra`, xhigh | 7 and 2 questions | 2 P0 and 1 P1 sent to the verifier (an upload finishing after the member was removed; a stalled export holding a database connection). Lead ruling: 3 to fix, 2 not to do with the reason recorded (deeper image parsing, cursors across an upgrade), 1 covered by the stock-on-reads fix, 1 spec question for the builder to settle | `248203f` (uploads re-check the caller in their transaction), `758f791` then `1533044` (the export holds no connection while a client reads, capped and dropped when stalled), `7852bb2` |
| 12:30 | `9b1c091..8e399b5` (webhooks fixes) | Codex `gpt-6.2-astra`, xhigh | 6 | 3 to fix now (deleted webhooks still queued deliveries, a wrong architecture table, a test that inferred order from timing); 1 with the verifier (history cursor); 2 not to do, recorded as decisions (IPv6 fallback inside one attempt, the per-webhook limit across several processes) | `e025b09`, `cf16d5a` (a cursor can no longer skip a late attempt; confirmed first by the verifier), landed in `5f21d23` |
| 12:40 | `40b1549` on its own stack (all routes built by 12:15) | Claude Opus 5.5, skill `security-pass`, with Semgrep, Gitleaks, Trivy and Schemathesis | 1 low | Shown twice by the pass itself: the runtime image keeps the npm CLI, whose bundled packages have known issues. Sent to the foundation builder | `4a4a383`; the pinned scanner reports nothing on the image since |
| 12:43 | `40b1549..049a697` (refunds, ledger, waitlist, event cancellation) | Codex `gpt-6.2-astra`, xhigh | 7 and 1 question | Lead ruling: 2 fixed (the ledger read and its entry time), 1 routed to the events module (cancel re-checks the caller), 1 to the orders module (waitlist before checkout), 3 recorded with reasons. Its objection to the refund check order was upheld in part later, after two more readers agreed (D31 narrowed) | `901ef1f`, `f380b34`, `efb5288`, `ca19372` |
| 12:50 | Five findings from the two reviews above | Verifier (Claude Opus 5.5) on a spare stack | 5 checked | 2 confirmed (a stalled export restarted the API; the delivery cursor skipped a late attempt), 2 refuted, 1 not reproducible in 128 rounds | see the rows above |
| 12:52 | `ac0feba..ad65291` (events fixes) | Codex `gpt-6.2-astra`, xhigh | 7 | 6 to fix, 1 not done with its reason (old zone names on stored events) | `efb5288`, `ee7094b` |
| 12:58 | `091c2a2..f68d650` (orders fixes) and `10bd96c..091c2a2` (door fixes) | Codex `gpt-6.2-astra`, xhigh | 10 and 5 | Orders: 5 to fix (a bound on one order, 404 on a cancelled event for non-replays, membership in the ticket snapshot, test messages, a huge quantity), 4 recorded. Door: 2 folded into the export fix, 1 already assigned, 2 recorded | orders: in the landing queue; door: `1533044` |
| 13:00 | Orders, refunds and the ledger as a whole, at `90c888c` | Claude Fable 5.2, high effort, with live requests | 3 and 5 questions | 1 shown live twice: cancelling an event answered 500 after 20 s while 40 buyers kept ordering on it (a stream of shared locks never lets the exclusive lock in). About 60 contract cases and six races matched the spec | `0891b10`, `68071fd` (a per-event queue in arrival order), in the landing queue |
| 13:00 | Load agent, restart scenario | Claude Opus 5.5, skill `load-pass` | 1 | Restarting the database under load ended the API process, 3 of 3 tries; same cause as the stalled export (a connection error with no listener) | `bd8ab8c`, `1ff1bcc`; rerun 5 of 5 without a restart, and 10 rounds of the restart scenario with no paid order lost |
| 13:15 | The whole base spec on the running API | Acceptance judge (Claude Fable 5.2; reads only the spec) | 2 failures in 739 checks, 15 open readings | Acted on 2 open readings (covers detected from the first bytes only; an empty refund list is a 400 before the state) and changed the login limit after weighing the tests a reader could write from the sentence (D12). Kept 2 with reasons (D1 order for lookups named in a body; unknown fields are a 400) | `50aead4`, `ca19372`, login limit `0ba2314` (D12; test `7825cff`) |
| 13:27 | Base spec, round 2, at `a721e52` | Claude Opus 5.5, skill `security-pass` | 0 new | 650 of 650 two-tenant checks, two more fuzzing runs, secrets, webhook addresses, uploads, CSV, login and cost of bad input all pass. Not run: DNS rebinding (needs a DNS server the test controls) | none needed |
| 13:01 | `a721e52..5f21d23` (webhooks: deliveries listed in the order they finished) | Codex `gpt-6.2-astra`, xhigh | 6 and 2 questions | 2 to fix if cheap (attempt time taken before the lock; recovery scans the whole history); 4 recorded | pending |
| 13:04 | `1722961..90c888c` (lapsed-hold release from the quantity edit and the waitlist join) | Codex `gpt-6.2-astra`, xhigh | 3 | 1 already fixed; 1 upheld: the reviewer said D34 contradicts the spec, and the decision was changed (promotion until the event starts); 1 recorded | `efb5288`; D34 change `75112ff` |
| 13:15 | `d900115..e53caa1` (refunds: ledger owner check, ledger entry time) | Codex `gpt-6.2-astra`, xhigh | 6 | 1 is the addendum work in progress (leads read their events' ledger); 4 already ruled; 1 recorded | pending |
| 13:17 | `9a9fcc4..ee60dc7` (door: export slots, idle drop, disconnect signal) | Codex `gpt-6.2-astra`, xhigh | 3 and 1 question | 1 to fix if cheap (a disconnect before the handler starts never aborts the export); 1 ruled; 1 recorded | pending |
| 13:25 | `29900f1..efb5288` (events: role re-check per write, detail snapshot, lapsed units; empty body) | Codex `gpt-6.2-astra`, xhigh | 5 | 1 is the addendum work in progress (`team_id` on create and update); 1 to fix if cheap (a body of only a byte-order mark passes); 2 ruled; 1 recorded | pending |
| 13:27 | `cbd0a21..7912321` (door: cover type from the first bytes only) | Codex `gpt-6.2-astra`, xhigh | 1 | Our own upload security script still expected the old refusal; with the security pass | pending |
| 13:30 | `20a4e46..ca19372` (refunds: empty or repeating ticket list before the order's state) | Codex `gpt-6.2-astra`, xhigh | 3 | 2 already ruled; 1 recorded | none needed |
| 13:35 | Seven reports at once | Triage agent (Claude Opus 5.5), read-only | 27 findings sorted | 1 fixed, 4 ruled, 6 duplicates, 9 recorded, 5 to fix if cheap, 2 that are the addendum work itself. Used because reports arrived faster than the lead could read them | see the rows above |
| 13:18 | `9a49c18..2f87a6b` (the demo attendee site in `web/`) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 6 P1, 6 lower | None applies to `main`: `cbd0a21` (13:24) moved the demo site out of this repository before any ruling, and no file under `web/` is on `main`. Refuted on that ground, including the P0 (a token cookie shared with other local ports) | not tracked here |
| 13:28 | `6efa193..d2193d0` (the demo host site in `web/`) | Codex `gpt-6.2-astra`, xhigh | 11 P1, 2 lower | Same as the row above: refuted, the code left with `cbd0a21`. The API side of the webhook address exception is ruled by D40 | not tracked here |
| 13:36 | `6ea397d..0ba2314` (login limit, D12) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 2 lower | Open: the committed S5 script still expects all 11 wrong logins to answer 401 (`security/s5-auth.mjs:53`); its fix exists only as an uncommitted change. Routed to security round 3 | in progress (security round 3) |
| 13:40 | `f1f4359..4c7a0fc` (events: `team_id`, routes limited to covered events) | Codex `gpt-6.2-astra`, xhigh | 2 P0, 1 P1, 1 lower | Both P0 fixed: the door routes answer 404 for a hidden event, and order detail and the org order list leave out hidden events' orders. The P1 (a body 400 before the team 404) ruled by A20 | `d789408` (tests `tests/team-access/door-hidden.test.mjs`, `door-covered.test.mjs`), `12ccb07` (tests `tests/team-access/order-detail.test.mjs`, `org-orders.test.mjs`) |
| 13:45 | `0a73ea3..c11b037` (lead webhooks through the access seam) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 1 P1, 1 lower | P0 (a webhook list or delivery read that started before a removal returns rows made after it) ruled by E10: lists use the rights read at arrival. P1 (no team routes, so nobody could lead) fixed | `19c86d6` (tests `tests/teams/create.test.mjs`, `tests/team-access/lead-webhooks.delivery.test.mjs`) |
| 13:51 | `6c129da..0781be1` (door: lapsed-hold import test) | Codex `gpt-6.2-astra`, xhigh | 1 P1 | Open: the test still passes if the importer relies on the sweeper alone (`tests/regression/door-import-lapsed-hold.expiry.test.mjs:28-37`). Routed to the upload fixer, in one landing with the other test gaps | in progress (upload fixer) |
| 13:57 | `b46d695..e616f4f` (lead refunds and the lead ledger) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 3 P1, 1 lower | P0 (role and teams read apart, so a staff member removed in between is treated as unrestricted and a 403 shows an order exists) is the same cause as the 15:00 P0 below (`src/http/route.ts:365-368`): open, fix in progress on `build/seam`, checked by the independent script `security/combined-h-rights-during-change.mjs`. 2 P1 fixed (ledger `fees_cents` and `tax_cents`; `refunded_cents` on a void ticket); 1 ruled by D31 and R1 | `bde414a` (test `tests/pricing/refunds-ledger.test.mjs`); P0 in progress on `build/seam` |
| 14:01 | `4676cbc..12ccb07` (orders on the team code, D34) | Codex `gpt-6.2-astra`, xhigh | 2 P1, 4 lower | Both ruled: the order-wide ticket limit (H28); a malformed body with a stored key on a cancelled event (H2) | none needed |
| 14:03 | `c825e19..2d8f530` (door team gate) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 1 P1 | P0 (an attendee page started before the event moved returns an attendee imported after it) ruled by E10: attendee pages use the rights read at arrival. P1 (membership and teams read apart) is the same cause as the 15:00 P0: open, fix in progress on `build/seam` (script `security/combined-h-rights-during-change.mjs`) | in progress on `build/seam` |
| 14:16 | `d1d8e52..2bc8281` (byte-order-mark body, client-gone signal, D31 test) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 1 lower | Open: a logout whose body is only a byte-order mark still ends the session, Lead ruling: no code change. Logout deliberately ignores any body, so a client that always sends a JSON content type is never refused when signing out. To be recorded as an exception under F57 in the docs pass | none needed |
| 14:23 | `3a28711..1fdac72` (fees and tax) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 3 lower and 1 question | Fixed: the fees migration broke the load seed (`subtotal_cents`). No regression test; running the seed is the check | `bc08a24` |
| 14:31 | `1b68b2e..042186f` (ticket transfers, who sees ticket codes) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 5 P1, 5 lower | P0 (a buyer removed from the org mid-request saw the current holder's code) fixed: role and teams now come from one repeatable-read transaction (`src/modules/orders/index.ts:113-119`, `read.ts:174`); no test pins the race. 2 P1 fixed (an invalid recipient used up a transfer; the previous holder's name on the door list); 1 fixed in code without a test (the buyer list in one snapshot); 2 ruled in `docs/decisions/transfers.md` (page size kept as a known limit; `seat` left to the seats part) | `e903cd7` (test `tests/regression/transfers-recipient.test.mjs`) |
| 14:37 | `042186f..2d1aa28` (fees and tax security scripts, contract cases) | Codex `gpt-6.2-astra`, xhigh | 5 P1, 8 lower | 1 ruled (sums past 2^53: M14, R28). 4 open in test scripts: a failed setup step copies a response that can hold a token into the log (`security/ft-lib.mjs:58`); the removed-lead ledger check passes on an empty 200 (`security/ft-s4-lead-ledger.mjs:126`); the price race check accepts any version seen in the run (`reports/contract/codex-fees-tax/fees-cases.mjs:255`); the refund race check accepts either amount (`security/ft-s5-race.mjs:50`). All 4 routed to security round 3 | in progress (security round 3) |
| 14:41 | `eadac6f..9e646ff` (oversized body read and discarded) | Codex `gpt-6.2-astra`, xhigh | 3 P1, 1 lower | All open: with `Connection: close` the socket closes before the client reads the 413 (`src/http/app.ts:94`); each drain leaves a close listener on a kept-alive socket (`src/http/app.ts:111`); the test sends the owner token over plain TCP when `BASE_URL` is HTTPS (`tests/regression/oversized-body-answered.test.mjs:29`). All 3 routed to the upload fixer, one landing | in progress (upload fixer) |
| 14:47 | `42bb3b7..393aae3` (lock order for team writes, door in the event queue) | Codex `gpt-6.2-astra`, xhigh | 3 lower | No P0 or P1 | none needed |
| 14:54 | `1b4f7b1..e903cd7` (transfer fixes, transfer load scripts) | Codex `gpt-6.2-astra`, xhigh | 7 P1, 4 lower | 1 ruled (the sender sees the recipient's account name: transfers T2 row); 2 duplicates of 14:31 rows. Open: malformed dotted recipients still use up a transfer (`src/modules/transfers/index.ts:44`); order detail reads tickets and the code right at two moments (`src/modules/orders/index.ts:109` and `:114`); the load seed prints three live tokens (`load/transfers-perf-seed.mjs:73-84`); the k6 target check accepts any host on port 8190 (`load/transfers-perf-k6.mjs:31`). Routing: dotted recipients to the transfers owner, with the constraint that a recipient is valid exactly when registration accepts the same address; the two reads in order detail to the seam fixer, as a second landing after reserved seats lands; the two load script items to the load agent. Updated 15:35: the two reads in order detail did not reproduce, ruled no change. The ticket row carries its own holder and transfer count and the rights are read later, so the difference can only hide a code: 0 of 2,400 reads by a buyer passing the ticket on showed the new holder's code, and 0 of 600 reads sent after a staff member's removal answered 200 (150 rounds each; E10 in `DECISIONS.md`) | in progress (transfers owner, load agent); order detail: none needed |
| 14:59 | `0b83aa1..4135b0b` (promo codes) | Codex `gpt-6.2-astra`, xhigh | 1 P0, 2 P1, 6 lower | The report is not empty (written 14:59); `docs/COVERAGE.md` gap 3 is out of date on that point. P0 open: see the 15:00 row. Both P1 open: a payment crossing hold expiry can leave `max_redemptions` below the paid count (`src/modules/promo/index.ts:154-160`, no promo lock on payment); a slot freed at `ends_at` can be taken at that instant (`src/modules/promo/redeem.ts:51` and `:81`). Both P1 with the promo owner: fix if small, otherwise decision rows | P0 in progress on `build/seam`; P1 in progress (promo owner) |
| 15:03 | `add3d04..0f318fd` (team tree writes queued in the API) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 3 lower | Open: the in-memory line of tree writes has no length limit or timeout (`src/modules/teams/index.ts:85-108`). Lead ruling: no cap and no 5xx timeout (the line is bounded by open connections), but an abandoned entry must leave the line; decision row in `docs/decisions/teams.md`. With the lock fixer | in progress (lock fixer) |
| 15:06 | `71425cb..cb05c86` (cursor test) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 1 lower | Open (test gap): the cursor test passes for a cursor that ends in a readable row number (`tests/regression/cursor-caller.test.mjs:63-69`). Routed to the upload fixer, in one landing with the other test gaps | in progress (upload fixer) |
| 15:15 | The 19 reports from 13:18 to 15:06 | Triage agent (Claude Opus 5.5), read-only | 61 P0 and P1, 52 lower | 10 fixed, 13 ruled, 18 refuted (all in `web/`, no longer here), 4 duplicates, 16 open (1 P0, 15 P1). Every open one sent to the lead; the lead then ruled 2 (the logout body; the tree write line) and gave each of the others an owner | see the rows above |
| 15:20 | `ca19372..1bb39f6` (the access seam and team tables, committed to `main` directly at 13:29) | Codex `gpt-6.2-astra`, xhigh | 2 P0, 5 P1 | Written after the fact, against code since reworked. Fixed: both P0 (staff reading and changing events outside their teams; order detail showing other teams' codes, and pay or cancel answering 403 for a hidden order), `team_id` refused on events, leads unable to refund or read their ledger, leads unable to manage webhooks. Duplicates: the role and teams read apart (the 15:00 P0, in progress), the missing team routes (13:45 P1, fixed) | `4c7a0fc` and `d789408` (tests `tests/team-access/event-routes-hidden.test.mjs`, `door-hidden.test.mjs`, `create-team-id.test.mjs`, `update-team-id.test.mjs`), `12ccb07` (test `tests/team-access/order-detail.test.mjs`), `0674bda` and `f034246` (tests `tests/team-access/refunds.test.mjs`, `ledger.test.mjs`), `f0cf9bb` (test `tests/team-access/lead-webhooks.delivery.test.mjs`); the read race in progress: `8c4e33a` on `build/seam` reads membership, role and teams in one statement, not yet on `main` |
| 15:20 | `f83f519..19c86d6` (the team routes, committed to `main` directly at 13:45) | Codex `gpt-6.2-astra`, xhigh | 2 P0, 4 P1, 2 lower | Both P0 are duplicates of the 13:40 P0 (orders and door routes open to a sibling team), fixed since. The lead refund and lead ledger P1 duplicate the row above. Fixed: adding a team member answered 400 or 403 before the 404 for a user outside the org. Ruled: both DELETE routes ignore a body (F5) | `12ccb07`, `d789408`, `0674bda`, `f034246`; `90e2ee2` (test `tests/regression/add-member-unknown-user.test.mjs`) |
| 15:20 | `90c888c..1ff1bcc` (keeping a lost database connection or an escaped error from ending the API) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 4 lower | Open: an escaped error is logged with up to 300 characters of its message, so a secret inside a non-database error's message reaches the log; redaction matches field names only, and F11 covers only database messages (`src/server.ts:69-70`, `src/shared/safe-error.ts:72`; the same on `build/seam`). Sent to the lead | pending |
| 15:20 | `2bc8281..90e2ee2` (the member lookup order, D1a) | Codex `gpt-6.2-astra`, xhigh | 1 P1, 2 lower | Ruled: the new test expects 403 for staff adding an unknown email, because the caller's role comes first (D15, F59) | none needed |
| about 13:55 | The access seam and the teams module | Claude Fable 5.2, high effort | approved, 2 lower | Both on latency: two leads adding each other waited a second; an event edit stalled behind check-in | `393aae3`, `0f318fd` |
| about 14:00 | Addendum A on the running API, run 2 | Acceptance judge (Claude Fable 5.2; reads only the spec) | 459 of 459 checks | none | none needed |
| about 14:10 | Tests against the spec, on money and on teams | Codex (the second tool), two audits | not counted | Both acted on by the test writers | recorded in the test commits |
| 14:19 to 14:26 | Each Addendum B owner's own verification before landing | The owner's verifier, the second tool and the skill `security-pass` | 1 confirmed, 1 ruled | Fees and tax: security 331 checks, second-tool contract run 1,568 checks (`reports/security/ft-fees-tax.md`, `reports/contract/`). Transfers: staff outside an event's teams could still read the new code of a ticket they had bought and passed on (`reports/security/transfers-1406.md`). Promo codes: security 229 checks, four race scenarios 10 of 10, one second-tool finding ruled and pinned by a test | transfers: `042186f`, before landing |
| 14:20 | Addendum A at `0a6c509` | Claude Opus 5.5, skill `security-pass` | 0 | Scenarios S13 to S18, 1,732 matrix checks; `reports/security/1420-0a6c509.md` | none needed |
| 14:40 to 14:57 | Spec conformance rounds 1 to 3, sentence by sentence against the running API | Claude | 2 | Round 1: the refund answer order and a `null` body. Round 2 (198 checks): the previous holder's name shown after a transfer. The promo walk (97 checks): no difference | `5e0c3a5` (D31), `0583434` (test `42ffaf0`), `e903cd7` |
| 14:42 | Order creation profiled | Claude | 1 measurement | The commit's disk flush is about 75 percent of the time under the stock lock; no change made to statements | none made |
| 14:55 | A builder's finding outside its own part | The seats builder | 1 | Lapsed holds pile up faster than the sweeper releases them and slow every order | in progress |
| 15:00 | The automatic review of the promo landing (`0b83aa1..4135b0b`), its P0 | Promo owner, then security round 3 | 1 P0 confirmed | Shared code: a caller's teams are read in a second statement after the membership (`src/http/route.ts:365-368`), so a member being removed is treated as unrestricted for one request. Independent script `security/combined-h-rights-during-change.mjs`. Reproduced by the promo owner (77 of 150 and 50 of 60 rounds) and independently by security round 3 (12 and 11 of 300 reads; eight other routes and four other kinds of change clean) | in progress on `build/seam` |

## What enforced what

The harness hooks in `harness/hooks/` fire only in a coding session started inside this repo, and the ship gate assumes a single stack on port 8080. Today's build was coordinated from a lead session with parallel builders, each with its own stack, so the hooks did not run. `harness/scripts/land.sh` took the ship gate's place: no change reached `main` without a rebuild and a full test run. The other checks (fresh-clone start, scans, load) were run as scripts at the end of each phase.

### Continuous integration

`.github/workflows/ci.yml` runs on every push to `main` and `ci/**`, on Linux: job `fresh-clone` starts a fresh clone with plain `docker compose up` (no `.env`), waits for `/api/health`, runs `harness/scripts/ci-smoke.sh` (the walkthrough from register to a paid order) and tears the stack down.
The full test suite is not in CI: it runs in the landing gate on every landing, with the green count recorded per landing in the gate's log. The hosted runner is too slow for one timing assertion, and the full run takes seven minutes there.

## Operator's note

I set the direction and made the calls; agents built and checked the work. The decisions that shaped the result:

- Every part of both addenda had to ship before hand-in. Each part of Addendum B had its own owner agent, which ran its own tests, security checks and load checks, and asked a different model or tool to test it again.
- Every test, report, review verdict and decision had to be committed here, so a reader can check each claim against a file.
- I made the repository public once the secret scan was clean, and approved a CI job that proves a fresh clone starts on Linux.
- When I questioned three recorded limits, I asked for a plan before any fix. The plan showed each fix would cost more than it gained, so they stay recorded with their reasons.
- I moved the freeze by thirty minutes so the last review fixes could land with their tests.
- I asked for the README to be a short index, with the detail and the known limits under `docs/`.

## Steering summary

Written from `TIMELINE.md`. Times are EST on 2026-12-05.

- One lead session coordinated: it wrote the briefs, ruled on findings and kept `TIMELINE.md`. The operator approved this plan at 11:25.
- A foundation builder went first. Then one builder per part (events, orders, refunds, door, webhooks) worked in its own worktree with its own Docker stack.
- Test writers worked from the spec and `DECISIONS.md` only, each on a different model from the builder of the same part. `DECISIONS.md` held 42 calls before any code was written (11:30).
- From 11:50, by the operator's rule, a model that did not write a change reviewed it (Claude Fable 5.2 at high effort, or Codex at xhigh). `land.sh` started the Codex review after every landing, and a verifier reproduced serious findings before a fix was asked for.
- A landing script took the place of the hooks: no branch reached `main` without a rebuild and a run of every test file. When it starved a builder at 12:36, landings were queued one at a time.
- Addendum A (teams) came at 13:00. The lead put every team rule in one shared file that every module uses, and recorded 19 readings of the addendum before any brief went out. All 128 team-route tests passed at 13:47, minutes after the teams module landed.
- Addendum B came at 13:50. Its four parts each had an owner agent, and reserved seats, the last of them, landed at 15:48.
- At 15:00 the promo owner, reading the automatic review of its own landing, found an access fault in shared code: a caller's membership and teams were read in two statements, so a staff member being removed was treated as unrestricted for one request.
- A new fixer read membership, role and teams in one statement (15:31), and security round 3 confirmed the fix in 14,250 reads.
- The order path was measured before it was changed. The profiler found that most of the time under the stock lock was the commit's disk flush (14:42); the seats builder found a backlog of lapsed holds that three agents and the lead had put down to a busy machine (14:55).
- Both were fixed. Order creation on one ticket type at 50 clients went from 1,319 ms that morning to 231 ms in the load pass of record.
- The lead recorded its own mistakes too: plan mode paused every builder for about ten minutes (13:02), and checks run in a scratch folder were not committed until the coverage audit found them (15:08).

What the operator decided, as the timeline records it:

- 10:50: a steering summary in place of raw chat logs; 10:53: plan first, then build; 11:27: Node 24 and PostgreSQL 17.
- 13:35: move the demo web site out of this repository.
- 13:55: each distinct part of a change gets its own owner agent, which hands verification to another model and another tool.
- 14:00: all four parts of Addendum B must ship, and speed counts.
- 15:03: a CI job, which must be green twice by 15:45 or be removed; 15:24: make the repository public at once, as it is.
- 15:50: keep three recorded limits, each with its reason, after a planning agent read the code and the spec.
- 15:52: move the freeze from 16:15 to 16:45, with the final commit by 17:15, so the last fixes and verification fit.

## Checkpoint history

From the landing gate's log (`.git/gate/landings.tsv`). Each row is a landing or a baseline run of every test file on `main`; "Green" is test files passing of those run. The commit is the branch head that landed. Rows that group several landings list them in order.

| Phase | Time | Branch | Commit | Green |
|---|---|---|---|---|
| Base spec | 12:00 | baseline on `main` (foundation) | `d8f29a0` | 11/76 |
| Base spec | 12:01 to 13:49 | `build/door` (6 landings) | `22efc1f`, `6eb027c`, `091c2a2`, `ee60dc7`, `7912321`, `0781be1` | 11/76 to 149/158 |
| Base spec | 12:04 to 13:21 | `build/events` (4 landings) | `0b933b1`, `eb7d348`, `ad65291`, `efb5288` | 28/76 to 125/149 |
| Base spec | 12:05 to 13:33 | `build/webhooks` (5 landings; the last carries the login limit, D12) | `3ff323a`, `f685216`, `8e399b5`, `5f21d23`, `0ba2314` | 30/76 to 128/157 |
| Base spec | 12:15 to 13:00 | `build/orders` (3 landings) | `e7e1b2f`, `f68d650`, `90c888c` | 60/86 to 119/119 |
| Base spec | 12:37 to 13:28 | `build/refunds` (3 landings) | `049a697`, `e53caa1`, `ca19372` | 101/102 to 125/155 |
| Base spec | 12:12, 12:44, 12:48 | baselines on `main` | `eb7d348`, `78b8f33`, `ac0feba` | 40/86, 73/100, 102/102 |
| Addendum A | 13:37 | `build/events` (`team_id`, routes limited to covered events) | `4c7a0fc` | 128/157 |
| Addendum A | 13:40 | `build/webhooks` (leads manage webhooks) | `c11b037` | 128/157 |
| Addendum A | 13:53 | `build/refunds` (lead refunds and ledger) | `e616f4f` | 151/158 |
| Addendum A | 13:56 | `build/orders` (orders limited to events a caller may see) | `12ccb07` | 157/161 |
| Addendum A | 14:00 | `build/door` (door routes follow the team rules) | `2d8f530` | 161/170 |
| Addendum A | 14:03 | baseline on `main` | `c856d67` | 138/158 |
| Addendum B | 14:19, 14:32 | `build/b-pricing` (fees and tax) | `1fdac72`, `2d1aa28` | 176/204, 190/209 |
| Addendum B | 14:26 | `build/b-transfers` (ticket transfers) | `042186f` | 190/207 |
| Addendum B | 14:54 | `build/b-promo` (promo codes) | `4135b0b` | 205/216 |
| Addendum B | 15:48 | `build/b-seats` (reserved seats) | `b441b33` | 231/231 |
| Review fixes | 14:13 to 16:05 | `build/a-fixes` (4 landings: refund check order test, refused bodies drained, cursor test, bounded drain) | `2bc8281`, `9e646ff`, `cb05c86`, `c15d923` | 166/197 to 246/246 |
| Review fixes | 14:42 to 16:16 | `build/a-locks` (5 landings: lock order and limits for team writes) | `393aae3`, `0f318fd`, `cedf9e1`, `800f0b2`, `9864daf` | 193/212 to 248/248 |
| Review fixes | 14:48 | `build/b-transfers` (post-landing review) | `e903cd7` | 194/213 |
| Review fixes | 15:10 | `build/spec-fixes` | `9aa95d2` | 209/218 |
| Review fixes | 15:21 | `build/perf` (lapsed-hold backlog) | `3ef2bfd` | 210/219 |
| Review fixes | 15:31 | `build/seam` (access read in one statement) | `7c64334` | 215/224 |
| Review fixes | 15:37 | `build/b-promo` | `76379ca` | 217/226 |
| Review fixes | 15:42 | `build/perf-commit` (lock released before the disk flush) | `5911911` | 218/227 |
| Review fixes | 16:00, 16:26 | `build/b-transfers` (recipient rule, empty holder name) | `df5446f`, `420efb1` | 245/245, 250/250 |
| Review fixes | 16:11, 16:31 | `build/b-seats` (two seats reviews) | `93ae708`, `39de516` | 247/247, 250/250 |
| Review fixes | 16:21 | `build/perf` (order path review fixes) | `e8ff94f` | 249/249 |
| Review fixes | 16:36 | `build/perf` (after a repeated disk wait, answer 201 only if the order and its key are still there) | `98d2a6f` | 250/250 |
