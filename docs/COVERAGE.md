# Coverage: each part of the spec against the harness stages

This file maps every part of `SPEC.md` (base spec, Addendum A, Addendum B and the changes made across modules during the build) to the stage of this repository's harness that tested or documented it, grouped by the five scoring categories of `SPEC.md`. Each cell holds the shortest path, id or commit that is the evidence, or GAP when no file records that stage for that part.

How to read the cells:

- A path is a file in this checkout; `.git/gate/` holds the landing gate's local records (`.git/gate/landings.tsv`, `.git/gate/reviews/`), which are not pushed.
- A landing is cited as its row in `.git/gate/landings.tsv`: time, head commit, test files green of all files at that landing. "Baseline" means the code was committed straight to `main` and first appears in a baseline row.
- "Row 12:20" means the row with that time in the review log of `HARNESS.md` ("Reviews", "Review log") or in the log of `TIMELINE.md`, as named. Where `HARNESS.md` has two rows at one time, the row meant is the Claude Fable 5.2 review (12:20 on `fb249c2..d8f29a0`, 13:00 on orders, refunds and the ledger) or the acceptance run (13:15).
- "—" means the stage does not apply to that part (for example a load run for a docs-only change). It is counted neither as evidence nor as GAP.
- Rows marked "on branch" were read from branch build/b-seats with `git show`; reserved seats are not on `main`. Promo codes are on `main` (landing 14:54 `4135b0b`).
- Audited at `main` `7882441`, 2026-12-05, from files and git history only. No service was called and no test was run.

## Summary by scoring category

The category, points and "how it's measured" columns are quoted from the table "Scoring (out of 100)" in `SPEC.md`.

| Category | Points | How it's measured (spec) | Harness stages that answer it | Where the evidence is | Parts with evidence | GAP cells |
|---|---|---|---|---|---|---|
| Hidden test suite | 40 | Percentage of functional tests passed, including the addenda | `.claude/skills/spec-to-tests/SKILL.md`, `.claude/agents/test-writer.md`, `.claude/agents/acceptance-judge.md`, `harness/scripts/land.sh`, `harness/workflows/timed-spec-build.md`; the conformance loop is not installed | `docs/trace/`, `tests/`, `DECISIONS.md`, `docs/decisions/`, `.git/gate/landings.tsv`, `tests/regression/`, rows 13:15 (`HARNESS.md`) and 14:16 (`TIMELINE.md`) | 36 of 36 rows | 51 |
| Security | 25 | Starts at 25. Each distinct vulnerability found by automated attacks and agent-driven review deducts points by severity: critical 8, high 4, medium 2, low 1. The score can't go below 0. | `.claude/skills/security-pass/SKILL.md`, `.claude/agents/reviewer.md`, `harness/scripts/review.sh`, `harness/workflows/review-after-change.md`, `harness/scripts/check-clean.sh`, `harness/scripts/compose-check.sh`, `.claude/skills/log-scrub/SKILL.md` | `reports/security/`, `security/`, `.git/gate/reviews/`, review log in `HARNESS.md` | 34 of 35 rows | 23 |
| Correctness under load | 15 | Concurrency tests: overselling, double payment, double check-in, ledger balance | `.claude/skills/load-pass/SKILL.md`, `docs/TEST-PLAN.md`, `load/run.sh`, `load/scenarios/` | `reports/load/`, `reports/contract/` | 27 of 29 rows | 32 |
| Architecture and documentation | 10 | "[...] review structure, readability, your own tests, README, HARNESS.md and DECISIONS.md" (the first word, the people who score, is left out of this file) | `.claude/skills/docs-pass/SKILL.md`, `harness/scripts/check-doc-links.mjs` | `README.md`, `HARNESS.md`, `DECISIONS.md`, `docs/ARCHITECTURE.md`, `docs/openapi.yaml`, `docs/WALKTHROUGH.md`, `docs/OBSERVABILITY.md` | 23 of 23 rows (some rows group parts) | 23 |
| Speed | 10 | Earlier final commits score higher. Only awarded if you pass at least 80% of the hidden tests. | `harness/workflows/timed-spec-build.md` | `TIMELINE.md` | — | 0 |

The parts (rows) are the sections of `SPEC.md`: 21 for the base spec (its API sections, the runtime contract and the non-functional requirements), 2 for Addendum A, 4 for Addendum B, and 9 changes made across modules today from `TIMELINE.md` and `git log`. Counts in the last two columns cover the per-part tables of each section, whose rows differ where a stage does not apply; a row counts as "with evidence" when at least one of its cells holds evidence. In all, the per-part tables hold 427 cells with evidence and 129 GAP cells.

## 1. Hidden test suite (40 points)

Columns: the trace file and how many of its rows quote the spec ("SPEC" in the origin column) and how many it marks as not tested; the test files, with the model that wrote them and the model that built the code (from the `Co-Authored-By` lines in `git log`; `HARNESS.md` "Agents and models" requires them to differ); the decisions; the first landing row; the acceptance run; the conformance round; the regression tests.

### Base spec

| Part | Trace (SPEC rows; not tested) | Tests (files; writer / builder) | Decisions | Gate landing | Acceptance | Conformance | Regression |
|---|---|---|---|---|---|---|---|
| Auth and sessions | `docs/trace/identity.md` rows A1 to A14: 14, 10 SPEC; N1 to N3 not tested | `tests/identity/` 3 (register, session, login-limit); Opus 5.5 / Fable 5.2 | `D4`, `D11`, `D12`; `docs/decisions/foundation.md` | baseline 12:00 `d8f29a0` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/login-limit-race.test.mjs`, `tests/regression/email-identity.test.mjs` |
| Orgs and members | `docs/trace/identity.md` rows O, M, T: 18, 17 SPEC | `tests/identity/` 4 (orgs, members, last-owner, tenancy); Opus 5.5 / Fable 5.2 | `D1a`, `D14`, `D15`, `D43` | baseline 12:00 `d8f29a0` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/mutual-removal.test.mjs`, `tests/regression/add-member-unknown-user.test.mjs` |
| Events (and public routes) | `docs/trace/events.md` 66, 36 SPEC; 8 not tested | `tests/events/` 11; Fable 5.2 / Opus 5.5 | `D16` to `D19`, `D22`, `D23`; `docs/decisions/events.md` | 12:04 `0b933b1` 28/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/events-detail-snapshot.test.mjs` and 7 more `events-*` |
| Ticket types | `docs/trace/events.md` "Ticket types" 17, 10 SPEC | `tests/events/` 4 (`ticket-types-*`); Fable 5.2 / Opus 5.5 | `D20`, `D21`; `docs/decisions/events.md` | 12:04 `0b933b1` 28/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/sales-window-fractions.test.mjs` |
| Orders and holds | `docs/trace/orders.md` 35, 28 SPEC | `tests/orders/` 6; Opus 5.5 / Fable 5.2 | `D24`, `D25`, `D27`; `docs/decisions/orders.md` | 12:15 `e7e1b2f` 60/86 | `HARNESS.md` row 13:15 | GAP | `tests/regression/orders-ticket-bound.test.mjs` and 9 more `orders-*` |
| Payment | `docs/trace/orders.md` "Payment" 10, 8 SPEC | `tests/orders/` 2 (pay, concurrency-pay); Opus 5.5 / Fable 5.2 | `D28` | 12:15 `e7e1b2f` 60/86 | `HARNESS.md` row 13:15 | GAP | `tests/regression/orders-cancelled-event.test.mjs` |
| Cancellation and expiry | `docs/trace/orders.md` "Cancel", "Expiry" 8, 7 SPEC | `tests/orders/` 2 (cancel, hold.expiry); Opus 5.5 / Fable 5.2 | `D29` | 12:15 `e7e1b2f` 60/86 | `HARNESS.md` row 13:15 | GAP | `tests/regression/orders-hold-length.expiry.test.mjs` |
| Waitlist | `docs/trace/refunds.md` "Waitlist" 32, 25 SPEC | `tests/waitlist/` 6; Opus 5.5 / Fable 5.2 | `D34`; `docs/decisions/refunds.md` | 12:37 `049a697` 101/102 | `HARNESS.md` row 13:15 | GAP | `tests/regression/orders-waitlist-before-checkout.test.mjs` |
| Refunds (and event cancellation) | `docs/trace/refunds.md` "Refunds", "Event cancellation" 62, 43 SPEC | `tests/refunds/` 7; Opus 5.5 / Fable 5.2 | `D31`, `D32`, `D33`; `docs/decisions/refunds.md` | 12:37 `049a697` 101/102 | `HARNESS.md` row 13:15 | GAP | `tests/regression/refunds-check-order.test.mjs` and 6 more `refund*` |
| Ledger | `docs/trace/refunds.md` "Ledger" 19, 16 SPEC | `tests/ledger/` 5; Opus 5.5 / Fable 5.2 | `D32`; `docs/decisions/refunds.md` (`R15`) | 12:37 `049a697` 101/102 | `HARNESS.md` row 13:15 | GAP | `tests/regression/refunds-ledger-time-order.test.mjs` |
| Check-in | `docs/trace/door-webhooks.md` "Check-in" 15, 9 SPEC | `tests/door/` 2 (check-in, concurrency-check-in); Fable 5.2 / Opus 5.5 | `D30`; `docs/decisions/door.md` | 12:01 `22efc1f` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/door-check-in-removed-member.test.mjs` |
| Attendees, CSV import and export | `docs/trace/door-webhooks.md` "Attendees", "CSV import", "CSV export" 44, 21 SPEC | `tests/door/` 5; Fable 5.2 / Opus 5.5 | `D35`, `D36`, `D37`; `docs/decisions/door.md` | 12:01 `22efc1f` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/door-csv-unclosed-quote.test.mjs` and 6 more `door-*` |
| Cover images | `docs/trace/door-webhooks.md` "Cover images" 14, 8 SPEC | `tests/door/` 2 (cover-fetch, cover-upload); Fable 5.2 / Opus 5.5 | `D38`; `docs/decisions/door.md` | 12:01 `22efc1f` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/door-cover-signature.test.mjs` |
| Webhooks | `docs/trace/door-webhooks.md` webhook sections 44, 29 SPEC | `tests/webhooks/` 10; Fable 5.2 / Opus 5.5 | `D39` to `D42`; `docs/decisions/webhooks.md` | 12:05 `3ff323a` 30/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/webhook-owner-removed-mid-registration.test.mjs` |
| Runtime contract | `docs/trace/identity.md` rows P1 to P17: 17, 9 SPEC | `tests/platform/` 2 (runtime, format); Opus 5.5 / Fable 5.2 | `D3`, `D5`, `D10` | baseline 12:00 `d8f29a0` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/timestamp-fractions.test.mjs` |
| NFR: no secrets in logs | GAP | GAP | `D30`; `docs/decisions/foundation.md` | baseline 12:00 `d8f29a0` 11/76 | GAP | GAP | `tests/regression/log-leak.test.mjs`, `tests/regression/password-hashing.test.mjs` |
| NFR: malformed input | `docs/trace/identity.md` P rows (shared) | `tests/platform/body.test.mjs`, `tests/door/malformed.test.mjs` | `D2`, `D6` | baseline 12:00 `d8f29a0` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/empty-body-bom.test.mjs` and 7 more |
| NFR: idempotency | `docs/trace/orders.md` "Idempotency" 9, 8 SPEC | `tests/orders/` 2, `tests/refunds/idempotency.test.mjs`; Opus 5.5 / Fable 5.2 | `D26` | 12:15 `e7e1b2f` 60/86 | `HARNESS.md` row 13:15 | GAP | `tests/regression/orders-replay-bytes.test.mjs` |
| NFR: pagination | `docs/trace/identity.md` P rows (shared) | `tests/platform/pagination.test.mjs` and 3 more | `D7`, `D8` | baseline 12:00 `d8f29a0` 11/76 | `HARNESS.md` row 13:15 | GAP | `tests/regression/cursor-caller.test.mjs` and 3 more |
| NFR: performance at 50 clients | `docs/trace/events.md` "Not tested here, and why" (left to the load pass) | — | `D9` | — | — | — | — |
| NFR: fresh-clone start | `docs/trace/identity.md` N4 not tested | GAP | `E7`, `E9` | — | GAP | GAP | GAP |

### Addendum A

| Part | Trace (SPEC rows; not tested) | Tests (files; writer / builder) | Decisions | Gate landing | Acceptance | Conformance | Regression |
|---|---|---|---|---|---|---|---|
| Team routes | `docs/trace/teams.md` 46, 34 SPEC; 7 not tested | `tests/teams/` 8; Opus 5.5 / Fable 5.2 | `A1` to `A5`, `A15` to `A19`; `docs/decisions/teams.md` | 13:49 `0781be1` 149/158 (`19c86d6` was committed to `main` directly) | `TIMELINE.md` row 14:16 | GAP | `tests/regression/teams-races.test.mjs` |
| Team rules on every existing route | `docs/trace/team-access-events-door.md` and `docs/trace/team-access-money-webhooks.md` 108, 71 SPEC; 13 not tested | `tests/team-access/` 23; Fable 5.2 and Opus 5.5 / Opus 5.5 and Fable 5.2 | `A6` to `A14`, `A20` | 13:37 `4c7a0fc` 128/157 to 14:00 `2d8f530` 161/170 | `TIMELINE.md` row 14:16 | GAP | `tests/regression/team-access-rules.test.mjs` |

### Addendum B

| Part | Trace (SPEC rows; not tested) | Tests (files; writer / builder) | Decisions | Gate landing | Acceptance | Conformance | Regression |
|---|---|---|---|---|---|---|---|
| Fees and tax | `docs/trace/pricing-promo.md` fees sections 25, 20 SPEC | `tests/pricing/` 5; Opus 5.5 / Fable 5.2 | `B1` to `B3`, `B9`, `B14`; `docs/decisions/pricing.md` | 14:19 `1fdac72` 176/204 | GAP | GAP | `tests/regression/pricing-function.test.mjs` |
| Ticket transfers | `docs/trace/transfers.md` 44, 37 SPEC; 5 not tested | `tests/transfers/` 11; Fable 5.2 / Opus 5.5 | `B6`, `B12`, `B13`; `docs/decisions/transfers.md` | 14:26 `042186f` 190/207 | GAP | GAP | `tests/regression/transfers-visibility.test.mjs` and 3 more |
| Promo codes | `docs/trace/pricing-promo.md` promo sections 35, 28 SPEC; 7 not tested | `tests/promo/` 8; Opus 5.5 / Fable 5.2 | `B4`, `B5`, `B10`, `B11`; `docs/decisions/promo.md` | 14:54 `4135b0b` 205/216 | GAP | GAP | `tests/regression/promo-release-races.test.mjs` and 2 more |
| Reserved seats (on branch) | `docs/trace/seats.md` 66, 55 SPEC; 7 not tested | `tests/seats/` 9 on `main`; Opus 5.5 / Fable 5.2 (branch build/b-seats) | `B8`, `B11`; `build/b-seats:docs/decisions/seats.md` | GAP (not landed) | GAP | GAP | `build/b-seats:tests/regression/seats-races.test.mjs` and 3 more |

### Changes across modules

For each fix, "Regression" names the test and says whether git shows it before the fix. A test added in the same commit as its fix cannot show from history that it failed first.

| Part | Commit | Decisions | Gate landing | Acceptance | Conformance | Regression (failed first?) |
|---|---|---|---|---|---|---|
| Access seam | `1bb39f6` | `E10`; `docs/decisions/foundation.md` (`F53`) | 13:33 `0ba2314` 128/157 (committed to `main` directly) | `TIMELINE.md` row 14:16 | GAP | `tests/regression/team-access-rules.test.mjs` (same commit) |
| Per-event queue, cancel starvation | `1ac1a60` | `docs/decisions/orders.md` (`H20`) | 13:56 `12ccb07` 157/161 | GAP | GAP | `tests/regression/orders-event-cancel-under-load.test.mjs` (same commit) |
| Login limit | `0ba2314` | `D12`; `docs/decisions/foundation.md` (`F34`) | 13:33 `0ba2314` 128/157 | GAP | GAP | `tests/regression/login-limit-race.test.mjs` (`7825cff`, before the fix) |
| Database connection loss | `bd8ab8c`, `1ff1bcc` | `docs/decisions/foundation.md` (`F50`) | 13:10 `e53caa1` 123/123 (committed to `main` directly) | `HARNESS.md` row 13:15 | GAP | `tests/regression/db-connection-loss.test.mjs` (same commit) |
| Lock-order fixes | `037c5da`, `2feb0df` | `docs/decisions/teams.md` (`T17`), `docs/decisions/door.md` (`G27`) | 14:42 `393aae3` 193/212 | GAP | GAP | `tests/regression/teams-lock-order.test.mjs`, `tests/regression/door-check-in-event-queue.test.mjs` (`68ff8cd`, before the fix) |
| Oversized upload | `9e646ff` | `docs/decisions/foundation.md` (`F60`) | 14:37 `9e646ff` 191/210 | GAP | GAP | `tests/regression/oversized-body-answered.test.mjs` (`4a70e76`, before the fix) |
| Refund answer order (D31) | `4e2cda4` | `D31` | 14:13 `2bc8281` 166/197 | GAP | GAP | `tests/regression/refunds-check-order.test.mjs` (same commit) |
| Holder name after transfer | `e903cd7` | `docs/decisions/transfers.md` | 14:48 `e903cd7` 194/213 | GAP | GAP | `tests/regression/transfers-recipient.test.mjs` (same commit) |
| Observability notes | `1b4f7b1`, `0b83aa1` | — | 14:54 `4135b0b` 205/216 | — | — | — |

## 2. Security (25 points)

Columns: the second review by the Claude `reviewer` agent, which `HARNESS.md` ("Reviews") requires for changes to authentication, tenancy, money, stock, uploads or outbound requests ("—" where none of these applies); the Codex review file started by `harness/scripts/land.sh` (in `.git/gate/reviews/`); the security pass report that names the part, with the scenarios it ran.

### Base spec

| Part | Second review (Claude) | Codex review | Security pass |
|---|---|---|---|
| Auth and sessions | `HARNESS.md` row 12:20 | `.git/gate/reviews/ed52a2f-d8f29a0.md` | `reports/security/1300-a721e52.md` `S5` (letter case, tokens, timing) |
| Orgs and members | `HARNESS.md` row 12:20 | `.git/gate/reviews/ed52a2f-d8f29a0.md` | `reports/security/1240-40b1549.md` `S1` to `S3` (141, 54, 90 checks) |
| Events (and public routes) | GAP | `.git/gate/reviews/2ac6fc2-0b933b1.md`, `.git/gate/reviews/ac0feba-ad65291.md`, `.git/gate/reviews/29900f1-efb5288.md` | `reports/security/1240-40b1549.md` `S1` to `S4` |
| Ticket types | GAP | `.git/gate/reviews/2ac6fc2-0b933b1.md` | `reports/security/1240-40b1549.md` `S1` to `S4` |
| Orders and holds | `HARNESS.md` row 13:00 | `.git/gate/reviews/eb7d348-e7e1b2f.md`, `.git/gate/reviews/091c2a2-f68d650.md` | `reports/security/1240-40b1549.md` `S1` to `S4` |
| Payment | `HARNESS.md` row 13:00 | `.git/gate/reviews/eb7d348-e7e1b2f.md` | `reports/security/1300-a721e52.md` `S9` (card numbers) |
| Cancellation and expiry | `HARNESS.md` row 13:00 | `.git/gate/reviews/1722961-90c888c.md` | `reports/security/1300-a721e52.md` (event cancellation in `S1` to `S4`) |
| Waitlist | `HARNESS.md` row 13:00 (refunds module) | `.git/gate/reviews/40b1549-049a697.md` | `reports/security/1300-a721e52.md` `S1` to `S4` |
| Refunds (and event cancellation) | `HARNESS.md` row 13:00 | `.git/gate/reviews/40b1549-049a697.md`, `.git/gate/reviews/20a4e46-ca19372.md` | `reports/security/1300-a721e52.md` `S1` to `S4` (650 checks) |
| Ledger | `HARNESS.md` row 13:00 | `.git/gate/reviews/d900115-e53caa1.md` | `reports/security/1300-a721e52.md` `S1` to `S4` |
| Check-in | GAP | `.git/gate/reviews/d8f29a0-22efc1f.md` | `reports/security/1240-40b1549.md` `S1` to `S4` |
| Attendees, CSV import and export | GAP | `.git/gate/reviews/da0628f-6eb027c.md`, `.git/gate/reviews/10bd96c-091c2a2.md`, `.git/gate/reviews/9a9fcc4-ee60dc7.md` | `reports/security/1300-a721e52.md` `S8` |
| Cover images | GAP | `.git/gate/reviews/da0628f-6eb027c.md`, `.git/gate/reviews/cbd0a21-7912321.md` | `reports/security/1300-a721e52.md` `S7` |
| Webhooks | GAP | `.git/gate/reviews/e333000-3ff323a.md`, `.git/gate/reviews/a16750c-f685216.md`, `.git/gate/reviews/9b1c091-8e399b5.md`, `.git/gate/reviews/a721e52-5f21d23.md` | `reports/security/1300-a721e52.md` `S6`, `S10`; DNS rebinding not run |
| Runtime contract | — | `.git/gate/reviews/fb249c2-ed52a2f.md` | `reports/security/1240-40b1549.md` `S4` (error body) |
| NFR: no secrets in logs | `HARNESS.md` row 12:20 | `.git/gate/reviews/fb249c2-ed52a2f.md` | `reports/security/1300-a721e52.md` `S9` (planted markers searched in responses, api, db and migrate logs, `pg_dump`) |
| NFR: malformed input | `HARNESS.md` row 12:20 | `.git/gate/reviews/fb249c2-ed52a2f.md` | `reports/security/1240-40b1549.md` `S4` (314 checks, about 100,000 Schemathesis cases), `reports/security/1300-a721e52.md` `S12` |
| NFR: idempotency | `HARNESS.md` row 13:00 | `.git/gate/reviews/eb7d348-e7e1b2f.md` | — |
| NFR: pagination | `HARNESS.md` row 12:20 (cursor bound to caller) | `.git/gate/reviews/fb249c2-ed52a2f.md` | — |
| NFR: fresh-clone start | `HARNESS.md` row 12:20 (database role) | `.git/gate/reviews/fb249c2-ed52a2f.md` | `reports/security/1240-40b1549.md` `S11` (Gitleaks on 91 commits at `40b1549`) |

### Addendum A, Addendum B and changes across modules

| Part | Second review (Claude) | Codex review | Security pass |
|---|---|---|---|
| Team routes | `TIMELINE.md` Status "second review approved" (no record file) | GAP (`19c86d6` is in no review range) | `reports/security/1420-0a6c509.md` `S14` to `S17` |
| Team rules on every existing route | `TIMELINE.md` Status (no record file) | `.git/gate/reviews/f1f4359-4c7a0fc.md`, `.git/gate/reviews/0a73ea3-c11b037.md`, `.git/gate/reviews/b46d695-e616f4f.md`, `.git/gate/reviews/4676cbc-12ccb07.md`, `.git/gate/reviews/c825e19-2d8f530.md` | `reports/security/1420-0a6c509.md` `S13`, `S18` (1,732 checks with the base matrix) |
| Fees and tax | GAP | `.git/gate/reviews/3a28711-1fdac72.md`, `.git/gate/reviews/042186f-2d1aa28.md` | `reports/security/ft-fees-tax.md` `FT-S1` to `FT-S5` (331 checks) |
| Ticket transfers | GAP | `.git/gate/reviews/1b68b2e-042186f.md`, `.git/gate/reviews/1b4f7b1-e903cd7.md` | `reports/security/transfers-1406.md` (6 scenarios, plan ids `TS1` to `TS6` not used) |
| Promo codes | GAP | `.git/gate/reviews/0b83aa1-4135b0b.md` (1 P0, 2 P1, 6 lower), ruled in `HARNESS.md` review log rows 14:59 and 15:00; the P0 and both P1 open, fix in progress | `reports/security/promo-codes.md` (plan ids `S19` to `S24` not used) |
| Reserved seats (on branch) | GAP | GAP (not landed) | `build/b-seats:reports/security/seats-1410.md` (220 checks) |
| Access seam | `TIMELINE.md` Status (no record file) | GAP (`1bb39f6` is in no review range) | `reports/security/1420-0a6c509.md` `S13` |
| Per-event queue, cancel starvation | GAP | `.git/gate/reviews/4676cbc-12ccb07.md` | — |
| Login limit | GAP | `.git/gate/reviews/6ea397d-0ba2314.md` | GAP (`S5` last ran at `a721e52`, before `0ba2314`) |
| Database connection loss | — | GAP (`bd8ab8c` is in no review range) | — |
| Lock-order fixes | GAP | `.git/gate/reviews/42bb3b7-393aae3.md` | — |
| Oversized upload | GAP | `.git/gate/reviews/eadac6f-9e646ff.md` | GAP (`S7` last ran at `a721e52`, before `9e646ff`) |
| Refund answer order (D31) | GAP | `.git/gate/reviews/d1d8e52-2bc8281.md` | — |
| Holder name after transfer | — | `.git/gate/reviews/1b4f7b1-e903cd7.md` | GAP (`reports/security/transfers-1406.md` found it as T2; no run after `e903cd7`) |
| Observability notes | — | GAP (`1b4f7b1` and `0b83aa1` are in no review range) | `reports/security/1300-a721e52.md` `S9` |

### Repository-wide checks

| Check | Evidence | Note |
|---|---|---|
| No hardcoded credentials (spec: "Config comes from environment variables in `docker-compose.yml`") | `reports/security/1240-40b1549.md` (Gitleaks, 0 leaks in 91 commits); `DECISIONS.md` `E7` | GAP for the history after `40b1549`: the later passes say the whole-repo scanners were out of scope |
| Static scanners (Semgrep, Trivy, `npm audit`) | `reports/security/1240-40b1549.md`, `reports/security/1300-a721e52.md` | Last run at `a721e52`; GAP for Addenda A and B |
| Fresh-clone start (`harness/scripts/compose-check.sh --no-env`) | GAP | `docs/TEST-PLAN.md` puts it at the freeze; no run is recorded in any file |
| Planted-secret log search | `reports/security/1300-a721e52.md` `S9` | Base routes only; the Addendum B passes searched responses, not logs |
| Review log | `HARNESS.md` "Review log" (`2fa4f12`, `10dc0f2`) | Rows up to 15:15, with a ruling or status on every Codex review to 15:06; the 15:15 triage row counts 16 open (1 P0, 15 P1), each given an owner: in progress, not closed |

### Findings and the spec's severity weights

The weights are the spec's: critical 8, high 4, medium 2, low 1. P0 to P2 are the Codex reviewer's own levels, not the spec's.

| Finding | Severity (as reported) | Spec weight | Status in files |
|---|---|---|---|
| `reports/security/1240-40b1549.md` L1, npm CLI in the image | low | 1 | Fixed, `4a4a383`; confirmed in `reports/security/1300-a721e52.md` |
| `reports/security/transfers-1406.md` T1, a passed-on code shown to staff outside the team | medium | 2 | Fixed, `81b3644` |
| `reports/security/transfers-1406.md` T2, `holder_name` kept after a transfer | low | 1 | Fixed, `e903cd7`; `README.md` "Known limitations" still says it stays |
| `reports/security/transfers-1406.md` T3, odd `to_email` forms | low | 1 | Fixed, recorded in `docs/decisions/transfers.md` |
| `reports/security/1420-0a6c509.md` N1, `user.created_at` on team members | note | not estimable | Decision changed, `6659764` |
| `reports/security/1300-a721e52.md` "Trivy on postgres", vulnerabilities in `postgres:17-alpine` | not rated ("Not ours") | not estimable | Open; listed in `README.md` "Known limitations" |
| P0 findings in `.git/gate/reviews/f1f4359-4c7a0fc.md`, `.git/gate/reviews/0a73ea3-c11b037.md`, `.git/gate/reviews/b46d695-e616f4f.md`, `.git/gate/reviews/c825e19-2d8f530.md`, `.git/gate/reviews/1b68b2e-042186f.md` | P0 (Codex) | not estimable | Ruled in `HARNESS.md` review log: 13:40 both fixed; 13:45 and 14:03 ruled by `E10`; 14:31 fixed in code with no test that pins the race; 13:57 open, the same cause as the 15:00 P0, fix in progress on `build/seam` |

## 3. Correctness under load (15 points)

Columns: the scenarios of `docs/TEST-PLAN.md` for the part; the load report that ran them, with its result; the contract and concurrency run by a second tool (`reports/contract/`); the known limits and where they are recorded.

### Base spec

| Part | Plan scenarios | Load report (result) | Second tool | Known limit |
|---|---|---|---|---|
| Auth and sessions | `P10` | `reports/load/1321-6efa193.md` `P10` pass | GAP | — |
| Orgs and members | `C11` | `reports/load/1235-40b1549.md` `C11` pass | GAP | — |
| Events (and public routes) | `P1`, `P2` | `reports/load/1421-2ec47d9.md` `P1`, `P2` pass | GAP | `docs/decisions/events.md` (`V6`), `README.md` |
| Ticket types | `C1`, `C2` | `reports/load/1235-40b1549.md` `C1`, `C2` pass, 10 rounds | GAP | — |
| Orders and holds (overselling) | `P7`, `C1`, `C2` | `reports/load/1235-40b1549.md` pass; `reports/load/1433-2ec47d9.md` `P7` p95 160 ms | GAP | One ticket type at 50 clients over 500 ms: `TIMELINE.md` row 14:42 only |
| Payment (double payment) | `C3`, `C5` | `reports/load/1250-10bd96c.md` `C3`, `C5` pass | GAP | — |
| Cancellation and expiry | `C5`, `C10` | `reports/load/1228-590fdb1.md` `C5`, `C10` pass | GAP | — |
| Waitlist | `C9` | `reports/load/1250-10bd96c.md` `C9` pass | GAP | `docs/decisions/events.md` (`V6`) |
| Refunds (and event cancellation) | `C7` | `reports/load/1250-10bd96c.md` `C7` pass | GAP | — |
| Ledger (ledger balance) | `P6`, `C8`, `C12` | `reports/load/1321-6efa193.md` `C8` pass, 10 rounds; `reports/load/1304-c135190.md` `C12` | GAP | `docs/decisions/refunds.md` (`R15`), `README.md` |
| Check-in (double check-in) | `C6` | `reports/load/1235-40b1549.md` `C6` pass | GAP | — |
| Attendees, CSV import and export | `P5` | `reports/load/1421-2ec47d9.md` `P5` pass | GAP | `docs/decisions/door.md` (`G19`); 80,000-ticket list p95 about 980 ms in `docs/decisions/transfers.md`, not in `README.md` |
| Cover images | GAP | GAP | GAP | — |
| Webhooks | `C13` | `reports/load/1228-590fdb1.md` `C13` pass, 3 rounds | GAP | `docs/decisions/webhooks.md` (`W15`) |
| NFR: idempotency | `C4` | `reports/load/1235-40b1549.md` `C4` pass | GAP | — |
| NFR: pagination | `P4`, `P5`, `P6` | `reports/load/1421-2ec47d9.md` pass | GAP | — |
| NFR: performance at 50 clients | `P1` to `P10` | `reports/load/1421-2ec47d9.md` `P1` to `P8`; `reports/load/1321-6efa193.md` `P9`, `P10` | GAP | `README.md` "Known limitations" |
| NFR: fresh-clone start | `C12` | `reports/load/1304-c135190.md` `C12` (plan criteria met; marked fail by its own no-5xx check) | — | `docs/decisions/foundation.md` (`F50`), `README.md` |

### Addendum A and Addendum B

| Part | Plan scenarios | Load report (result) | Second tool | Known limit |
|---|---|---|---|---|
| Team routes | `P14`, `C14`, `C15`, `C20` | `reports/load/1402-2ec47d9.md` `C14`, `C15`, `C20` pass; `reports/load/1421-2ec47d9.md` `P14` fail, p95 984 ms | GAP | `README.md` "Known limitations" |
| Team rules on every existing route | `P11` to `P13`, `C16` to `C19` | `reports/load/1402-2ec47d9.md` pass; `reports/load/1434-2ec47d9.md` `C19` pass | GAP | — |
| Fees and tax | `FT-P1`, `FT-P2`, `FT-C1`, `FT-C2` | GAP | `reports/contract/1420-1fdac72-fees-tax-codex.md` (11 scenarios, 0 findings) | — |
| Ticket transfers | `TC1` to `TC4`, `TP1` | `reports/load/transfers-1428.md` (120 rounds, 0 bad; plan ids not used) | GAP | `docs/decisions/transfers.md` |
| Promo codes | `P15`, `C21` to `C24` | `reports/load/promo-codes.md` (4 races pass 10 of 10; latency fail, p95 1,590 to 2,015 ms; plan ids not used) | GAP | `reports/load/promo-codes.md` ruling only; not in `README.md` |
| Reserved seats (on branch) | `build/b-seats:docs/TEST-PLAN.md` (`B3-C1` to `B3-C7`, `B3-P1` to `B3-P4`) | GAP | GAP | p95 1.2 s on one ticket type: `TIMELINE.md` row 14:30 only |

### Changes across modules

| Part | Plan scenarios | Load report (result) | Second tool | Known limit |
|---|---|---|---|---|
| Access seam | `P11` | `reports/load/1402-2ec47d9.md` `P11` pass | GAP | — |
| Per-event queue, cancel starvation | GAP (`load/scenarios/cancel-timing.mjs` has no plan id) | GAP (no cancel-under-traffic run after `1ac1a60`) | GAP | — |
| Login limit | `P10` | GAP (`P10` last ran at `6efa193`, before `0ba2314`) | — | — |
| Database connection loss | `C12` | `reports/load/1304-c135190.md` (5 database restarts, API never restarted) | — | `README.md` "Known limitations" |
| Lock-order fixes | GAP (`load/scenarios/r1-leads-add-each-other.mjs`, `load/scenarios/r2-edit-under-checkin.mjs` have no plan id) | `reports/load/1446-48fd37b.md` (`P7`, `P1` only); no report of the two lock scenarios | — | — |

The other four changes (oversized upload, refund answer order, holder name, observability notes) are not load items.

## 4. Architecture and documentation (10 points)

The spec names structure, readability, the repository's own tests, `README.md`, `HARNESS.md` and `DECISIONS.md`. Its "Submission" list adds what each file must hold. This audit checks presence only; readability and structure are not scored here.

| Item named by the spec | Required (spec "Submission") | Evidence | Gap |
|---|---|---|---|
| `README.md` | covers the architecture, how to run your tests, and known limitations | `README.md` "Architecture", "Run the tests", "Known limitations" | Two stale lines in "Known limitations": promo codes said not on `main`; `holder_name` said to stay the buyer's |
| `HARNESS.md` | describes your agent setup and where your harness files live in the repo. Include those files | `HARNESS.md` "Where the harness lives", "Agents and models"; `harness/`, `.claude/` | "Steering summary" and "Checkpoint history" still say "To be written" / "To be filled" |
| `DECISIONS.md` | lists the judgment calls you made where the spec was silent | `DECISIONS.md` sections A to D, 88 ids | Reserved seats calls are on the branch only |
| Your own tests | (scored by the spec, no form given) | `tests/` 217 test files, `docs/trace/` 11 files, `README.md` "Where the tests are" | — |
| Structure | (scored by the spec, no form given) | `docs/ARCHITECTURE.md` "Layout", `docs/README.md` "Repository layout" | — |

Per part: the docs each part appears in. Diagrams are the numbered sections of `docs/ARCHITECTURE.md` "The system in diagrams".

| Part | README | Architecture text | Diagram | OpenAPI | Walkthrough | Module decisions |
|---|---|---|---|---|---|---|
| Auth and sessions | `README.md` "Architecture" | "Identity (auth and orgs modules)" | 9 (`login_attempts`) | `/api/auth/login` | step 1 | `docs/decisions/foundation.md` |
| Orgs and members | `README.md` "Architecture" | "Identity (auth and orgs modules)" | 9 | `/api/orgs/{orgId}/members` | step 2 | `docs/decisions/foundation.md` |
| Events | `README.md` "Architecture" | "Events module" | 9 | `/api/orgs/{orgId}/events` | step 3 | `docs/decisions/events.md` |
| Ticket types | `README.md` "Architecture" | "Events module" | 6 | `/api/orgs/{orgId}/events/{eventId}/ticket-types` | step 3 | `docs/decisions/events.md` |
| Orders and holds | `README.md` "Architecture" | "Orders module" | 4, 5 | `/api/events/{eventId}/orders` | step 4 | `docs/decisions/orders.md` |
| Payment | `README.md` "Architecture" | "Orders module" | 4 | `/api/orders/{orderId}/pay` | step 5 | `docs/decisions/orders.md` |
| Cancellation and expiry | `README.md` "Architecture" | "Holds and expiry" | 5, 6 | `/api/orders/{orderId}/cancel` | GAP | `docs/decisions/orders.md` |
| Waitlist | `README.md` "Architecture" | "The waitlist routes" | 6 | `/api/events/{eventId}/ticket-types/{ttId}/waitlist` | GAP | `docs/decisions/refunds.md` |
| Refunds | `README.md` "Architecture" | "Refunds module" | 5, 9 | `/api/orgs/{orgId}/orders/{orderId}/refunds` | GAP | `docs/decisions/refunds.md` |
| Ledger | `README.md` "Architecture" | "The ledger route" | 4, 9 | `/api/orgs/{orgId}/ledger` | GAP | `docs/decisions/refunds.md` |
| Check-in | `README.md` "Architecture" | "Door module" | GAP | `/api/orgs/{orgId}/events/{eventId}/check-in` | GAP | `docs/decisions/door.md` |
| Attendees, CSV import and export | `README.md` "Architecture" | "Door module" | 6 (import only) | `/api/orgs/{orgId}/events/{eventId}/attendees.csv` | GAP | `docs/decisions/door.md` |
| Cover images | `README.md` "Architecture" | "Door module" | 9 (`event_covers`) | `/api/events/{eventId}/cover` | GAP | `docs/decisions/door.md` |
| Webhooks | `README.md` "Architecture" | "Webhooks module" | 7 | `/api/orgs/{orgId}/webhooks` | GAP | `docs/decisions/webhooks.md` |
| Runtime contract and NFRs (one row) | `README.md` "Run it" | "The request pipeline" | 1, 3 | `/api/health` | — | `docs/decisions/foundation.md` |
| Team routes | `README.md` "Architecture" | "Teams module" | 8, 9 | `/api/orgs/{orgId}/teams` | GAP | `docs/decisions/teams.md` |
| Team rules on every existing route | `README.md` "Architecture" | "Team access (`src/shared/access.ts`)" | 8 | `team_id` on event objects | GAP | `docs/decisions/teams.md` |
| Fees and tax | `README.md` "Architecture" | "Fees and tax" | GAP | `fee_cents`, `tax_rate_bps` | GAP | `docs/decisions/pricing.md` |
| Ticket transfers | `README.md` "Architecture" | "Transfers module" | GAP | GAP (no `/api/tickets/{ticketId}` or transfer route in `docs/openapi.yaml`) | GAP | `docs/decisions/transfers.md` |
| Promo codes | GAP (`README.md` still says not on `main`) | "Promo module" | GAP | `/api/orgs/{orgId}/events/{eventId}/promo-codes` | GAP | `docs/decisions/promo.md` |
| Reserved seats (on branch) | `build/b-seats:README.md` | `build/b-seats:docs/ARCHITECTURE.md` | GAP | `build/b-seats:docs/openapi.yaml` | GAP | `build/b-seats:docs/decisions/seats.md` |
| Changes across modules (the seven fixes) | `README.md` "Known limitations" (database, lock order) | "Lock order", "The lapsed-hold seam", "Team access" | 3, 8 | — | — | see section 1 |
| Observability notes | GAP | GAP | — | — | — | `docs/OBSERVABILITY.md` (named in neither `README.md` nor `docs/README.md`) |

## 5. Speed (10 points)

The spec: "Earlier final commits score higher. Only awarded if you pass at least 80% of the hidden tests." The plan for the final commit is in `TIMELINE.md`: the "Next" line of "Status" (freeze 16:15, one final commit by 16:45) and row 14:00 (one final commit set as the goal). Whether the 80 percent condition holds cannot be read from files: the hidden tests are not in this repository.

## Gaps

Order: security gaps first, because the spec gives a weight per finding (up to 8 for a critical one); within them, money, permissions and stock come first. Then hidden-test gaps (category 40, and the 10 speed points depend on passing 80 percent), load gaps (category 15) and documentation gaps (category 10). For these three the spec gives no per-item weight, so the cost of one gap is not estimable; the category ceiling is shown instead.

| # | Part | Category | Stage | What is missing | Smallest work that closes it | Most points at risk |
|---|---|---|---|---|---|---|
| 1 | Team rules on every existing route | Security | Codex review rulings | Of four P0 findings, three are ruled or fixed (`HARNESS.md` review log rows 13:40, 13:45, 14:03); the 13:57 one is open, the same cause as the 15:00 P0, fix in progress on `build/seam` | Land the fix with `security/combined-h-rights-during-change.mjs` as its check; record it in the 13:57 and 15:00 rows | 8 per critical vulnerability |
| 2 | Ticket transfers | Security | Regression test | P0 in `.git/gate/reviews/1b68b2e-042186f.md` (a removed buyer and a live code) is fixed in code (`HARNESS.md` review log row 14:31), but no test pins the race | Regression test under `tests/regression/` | 8 per critical vulnerability |
| 3 | Promo codes | Security | Codex review, Claude second review | The Codex report in `.git/gate/reviews/0b83aa1-4135b0b.md` is ruled in `HARNESS.md` review log rows 14:59 and 15:00, but its P0 and both P1 are open (fix in progress); no `reviewer` run on money code | Land the fixes; agent `reviewer` on `0b83aa1..4135b0b` | 8 per critical vulnerability |
| 4 | Fees and tax | Security | Claude second review | Money code reviewed by Codex only | Agent `reviewer` on `ae126c2..1fdac72` | 8 per critical vulnerability |
| 5 | Access seam, team routes | Security | Codex review | `1bb39f6` and `19c86d6` were committed to `main` directly and are in no review range; the Claude review is a `TIMELINE.md` line with no record | `harness/scripts/review.sh` on both commits; record the agent `reviewer` result in `HARNESS.md` | 8 per critical vulnerability |
| 6 | Login limit | Security | Security pass, Claude review | `S5` not rerun after `0ba2314` | Skill `security-pass`, `security/s5-auth.mjs` | 8 per critical vulnerability |
| 7 | Per-event queue, lock-order fixes, D31 | Security | Claude second review | Stock and money paths changed after the 13:00 review | Agent `reviewer` on `1ac1a60`, `037c5da`, `2feb0df`, `4e2cda4` | 8 per critical vulnerability |
| 8 | Ticket transfers | Security | Claude second review | Ticket-code visibility reviewed by Codex and the pass only | Agent `reviewer` on the transfers module | 8 per critical vulnerability |
| 9 | Reserved seats (on branch) | Security | Gate, Codex and Claude review | Not landed; stock code never reviewed | `harness/scripts/land.sh` (starts Codex); agent `reviewer` | 8 per critical vulnerability |
| 10 | Events, ticket types, check-in | Security | Claude second review | Tenancy and stock code reviewed by Codex only | Agent `reviewer` | 8 per critical vulnerability |
| 11 | Cover images, CSV import, oversized upload | Security | Claude second review, security pass | Uploads reviewed by Codex only; `S7` not rerun after `9e646ff` | Agent `reviewer`; skill `security-pass` with `security/s7-s8-files.mjs` | 8 per critical vulnerability |
| 12 | Webhooks | Security | Claude second review | Outbound requests reviewed by Codex only; DNS rebinding not run | Agent `reviewer`; skill `security-pass` with a controlled resolver | 8 per critical vulnerability |
| 13 | Whole repository | Security | Static scanners and secret scan | Gitleaks, Semgrep, Trivy last ran at `a721e52` or earlier | Skill `security-pass` (`S11`); `harness/scripts/check-clean.sh --history` | 8 per critical vulnerability |
| 14 | Holder name after transfer | Security | Security pass | T2 not rerun after `e903cd7` | `security/transfers-access.mjs` via skill `security-pass` | 1 (the finding was low) |
| 15 | Database connection loss, observability notes | Security | Codex review | `bd8ab8c`, `1b4f7b1` and `0b83aa1` in no review range | `harness/scripts/review.sh` | 8 per critical vulnerability |
| 16 | `postgres:17-alpine` image | Security | Finding | Open, not rated | Skill `security-pass` rates it or records it as accepted | not estimable |
| 17 | Reserved seats (on branch) | Hidden tests, Speed | Gate | Code not on `main`, so its 9 test files there have no code to run against | `harness/scripts/land.sh` from branch build/b-seats | not estimable (category 40; speed 10 if under 80 percent) |
| 18 | All 36 parts | Hidden tests | Conformance loop | No round recorded in any file; `TIMELINE.md` names the loop only | Install upstream workflows/spec-conformance-loop.md and record each round | not estimable (category 40) |
| 19 | Addendum B (fees, transfers, promo, seats) | Hidden tests | Acceptance | No run of `.claude/agents/acceptance-judge.md` on Addendum B | Agent `.claude/agents/acceptance-judge.md` on Addendum B; record results in a file | not estimable (category 40) |
| 20 | Changes landed after 13:15 (queue, login, lock order, oversized, D31, holder name) | Hidden tests | Acceptance | No base acceptance run after they landed | Agent `.claude/agents/acceptance-judge.md`, base spec | not estimable (category 40) |
| 21 | All parts | Hidden tests | Acceptance records | Results only in `HARNESS.md` row 13:15 and `TIMELINE.md` row 14:16 | Agent `.claude/agents/acceptance-judge.md` writes a results file | not estimable (category 40) |
| 22 | NFR: no secrets in logs | Hidden tests | Trace, functional tests | No trace row; only regression tests | Skill `spec-to-tests`, agent `test-writer` | not estimable (category 40) |
| 23 | NFR: fresh-clone start | Hidden tests, Security | Trace (N4), compose check | No test and no recorded `harness/scripts/compose-check.sh --no-env` run | Skill `compose-check`; record its output | not estimable (unscored if it fails to start) |
| 24 | Fees and tax | Load | Load pass | `FT-P1`, `FT-P2`, `FT-C1`, `FT-C2` have no load report | Skill `load-pass` | not estimable (category 15) |
| 25 | Reserved seats (on branch) | Load | Load pass, known limit | No load report; the 1.2 s p95 is only in `TIMELINE.md` | Skill `load-pass`; add the limit to `README.md` | not estimable (category 15) |
| 26 | Per-event queue, cancel starvation | Load | Plan id, load report | No plan id; no cancel-under-traffic run after `1ac1a60` | Skill `load-pass`: add the scenario to `docs/TEST-PLAN.md` and run it | not estimable (category 15) |
| 27 | Lock-order fixes | Load | Plan id, load report | The two lock scenarios have no plan id and no report | Skill `load-pass` | not estimable (category 15) |
| 28 | Login limit | Load | Load report | `P10` not rerun after `0ba2314` | Skill `load-pass` | not estimable (category 15) |
| 29 | Cover images | Load | Plan, report | No load or concurrency scenario | Skill `load-pass` | not estimable (category 15) |
| 30 | Every part but fees and tax | Load | Second tool | Only fees and tax has a contract and concurrency run by another tool | Codex contract run per part into `reports/contract/` | not estimable (category 15) |
| 31 | Orders (one ticket type), promo latency | Load | Known limit | Over 500 ms at 50 clients on one ticket type; recorded in `TIMELINE.md` and `reports/load/promo-codes.md`, not in `README.md` | Skill `docs-pass` | not estimable (category 15) |
| 32 | `README.md` | Docs | Known limitations | Stale lines on promo codes and `holder_name`; no line for the 80,000-ticket attendee list | Skill `docs-pass` | not estimable (category 10) |
| 33 | `HARNESS.md` | Docs | Steering summary, checkpoint history, review log | Two sections unwritten | Skill `docs-pass` | not estimable (category 10) |
| 34 | Ticket transfers | Docs | OpenAPI | Both transfer routes missing from `docs/openapi.yaml` | Skill `docs-pass` | not estimable (category 10) |
| 35 | Fees, transfers, promo, seats, check-in | Docs | Diagrams | No diagram in `docs/ARCHITECTURE.md` | Skill `docs-pass` | not estimable (category 10) |
| 36 | Promo codes | Docs | README | Not in the "Architecture" table; said not on `main` | Skill `docs-pass` | not estimable (category 10) |
| 37 | Parts not in steps 1 to 6 | Docs | Walkthrough | `docs/WALKTHROUGH.md` stops at reading tickets | Skill `docs-pass` | not estimable (category 10) |
| 38 | Observability notes | Docs | Pointers | `docs/OBSERVABILITY.md` is not named in `README.md` | Skill `docs-pass` | not estimable (category 10) |
| 39 | Addendum B reports | Docs, Load, Security | Plan ids | Transfers and promo reports use their own scenario names, not `TC1`, `TS1`, `C21`, `S19` | Skill `load-pass` / `security-pass`: map names to plan ids | not estimable |

## Harness pieces used but not installed in this repository

Compared with the upstream harness repository named in `HARNESS.md` (its `git ls-files`), and with what `TIMELINE.md` and `HARNESS.md` say was done today. Upstream paths are relative to that repository.

| Piece | Used here (where recorded) | Upstream path | Installed here |
|---|---|---|---|
| Spec conformance loop | `TIMELINE.md` Status ("Loops on timers") and row 14:10 | workflows/spec-conformance-loop.md, templates/conformance-agent-brief.md | No |
| One owner per sub-feature | `TIMELINE.md` row 13:55; the rule is in `harness/workflows/feature-to-merge.md` "One owner per sub-feature" | templates/sub-feature-owner-brief.md (named by that section) | Workflow section yes; brief template no |
| Ordered landing queue | `TIMELINE.md` row 14:40 ("An ordered queue went upstream") | scripts/land.sh (numbered tickets in the queue) | No: `harness/scripts/land.sh` has no numbered queue |
| Baseline inside the landing lock | `TIMELINE.md` row 14:08 ("Rule carried upstream") | scripts/land.sh | Not determinable: `harness/scripts/land.sh` differs from upstream |
| Signal to change | `docs/OBSERVABILITY.md` "How a finding becomes a change" describes the path | workflows/signal-to-change.md, templates/signal-reader-brief.md, skills/product-signals/ | No |
| Coverage audit (this file) | This file | none upstream | No upstream piece exists |
| Workflows and agent named in `AGENTS.md` | `AGENTS.md` "Workflows", "Agents" | workflows/analytics-to-decision.md, workflows/team-update.md, agents/flow-checker.md, scripts/sync-agents.mjs | No |

Every other installed piece is present upstream but differs from it: `harness/scripts/land.sh`, `harness/scripts/review.sh`, `harness/scripts/new-worktree.sh`, `harness/scripts/check-doc-links.mjs`, the three workflows, all nine skills and the three agents. Only `harness/scripts/compose-check.sh` and `harness/scripts/check-clean.sh` are the same. `harness/HARNESS_VERSION` records the copy time (15:47 UTC); which side holds the newer text is not determinable from a file comparison.
