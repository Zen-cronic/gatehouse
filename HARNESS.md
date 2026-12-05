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
| `harness/scripts/` | `compose-check.sh` (fresh-clone start), `check-clean.sh` (secret and private-word scan), `land.sh` (the landing gate), `new-worktree.sh` (a builder's worktree and stack) and `review.sh` (the second-model review), all three written during the event |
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
| 12:14 | `c621635..eb7d348` (events docs) | Codex `gpt-6.2-astra`, xhigh | 3 | 1 closed by the refunds landing (the cancel handler is now registered); 1 already open (stock shown on reads must not count lapsed holds: the orders builder wrote the function, the events builder calls it); 1 low (time zone alias casing), with the events builder | pending |
| 12:20 | `eb7d348..e7e1b2f` (orders, payments, idempotency, expiry) | Codex `gpt-6.2-astra`, xhigh | 9 | Read by the orders builder itself, which drafted fixes with regression tests while its landing waited in the gate | pending |
| 12:25 | `da0628f..6eb027c` (door fixes) | Codex `gpt-6.2-astra`, xhigh | 7 and 2 questions | 2 P0 and 1 P1 sent to the verifier (an upload finishing after the member was removed; a stalled export holding a database connection). Lead ruling: 3 to fix, 2 not to do with the reason recorded (deeper image parsing, cursors across an upgrade), 1 covered by the stock-on-reads fix, 1 spec question for the builder to settle | pending |
| 12:30 | `9b1c091..8e399b5` (webhooks fixes) | Codex `gpt-6.2-astra`, xhigh | 6 | 3 to fix now (deleted webhooks still queued deliveries, a wrong architecture table, a test that inferred order from timing); 1 with the verifier (history cursor); 2 not to do, recorded as decisions (IPv6 fallback inside one attempt, the per-webhook limit across several processes) | pending |
| 12:40 | `40b1549` on its own stack (all routes built by 12:15) | Claude Opus 5.5, skill `security-pass`, with Semgrep, Gitleaks, Trivy and Schemathesis | 1 low | Shown twice by the pass itself: the runtime image keeps the npm CLI, whose bundled packages have known issues. Sent to the foundation builder | pending |

## What enforced what

The harness hooks in `harness/hooks/` fire only in a coding session started inside this repo, and the ship gate assumes a single stack on port 8080. Today's build was coordinated from a lead session with parallel builders, each with its own stack, so the hooks did not run. `harness/scripts/land.sh` took the ship gate's place: no change reached `main` without a rebuild and a full test run. The other checks (fresh-clone start, scans, load) were run as scripts at the end of each phase.

## Steering summary

To be written at the docs pass, from `TIMELINE.md`.

## Checkpoint history

To be filled from the landing log.
