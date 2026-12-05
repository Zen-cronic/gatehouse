---
name: spec-to-tests
description: Turn a written spec, issue or fix-list item into acceptance tests plus a trace table (requirement to test to code), before any implementation. Probes what hidden or reviewer tests usually check (validation, status codes, error shapes, edge cases, auth, idempotency). Use when starting a feature or fix, when the user gives a spec or acceptance criteria, at the spec-to-tests step of feature-to-merge, or when a requirement changes (through change-request).
---

# Spec to tests

Tests come before code. The tests are the executable form of the spec, and the trace table proves every requirement is covered. Use the `test-writer` agent when available: it sees only the spec, never the implementation, so the tests check what was asked rather than what was built.

## Rules that always hold

- **Write the tests from the spec, not from the code.** If code exists, do not read it while writing acceptance tests. Read only the public interface (routes, function signatures, CLI flags) the spec names.
- **Every requirement gets at least one test, and every test names its requirement.** Put the requirement id in the test name or a comment (`R3: rejects an empty email`).
- **New tests must fail first.** Run them before implementing and record that they fail for the right reason (not an import error or a typo).
- **Do not weaken a test to make it pass.** Changing an assertion needs a spec change (skill `change-request`).
- **Ambiguity goes back to the human.** List open questions instead of guessing. A guessed requirement is marked `ASSUMED` in the trace table.
- Use the project's existing test framework, layout and helpers. Do not add a new framework without asking.
- **The test command must always exit,** pass or fail, within a set time. A test that fails before it closes a server, socket, database pool or timer can keep the runner alive forever, and every hook that runs the tests (ship gate, done check) then waits until its timeout. Set the flags below in the project's test script the first time you write it.

## The test command must always exit

| Runner | Flags in the test script | Notes |
|---|---|---|
| node:test (Node 22+) | `node --test --test-force-exit --test-timeout=60000 "tests/**/*.test.mjs"` | Quote the glob so node expands it, not the shell. A bare folder (`node --test tests/`) is loaded as a module on Node 22 and later and fails. `--test-force-exit` ends the process once the tests finish, even with open handles. `--test-timeout` fails a single test that runs too long. |
| pytest | `pytest --timeout=60` | Needs `pytest-timeout` as a dev dependency. Add `-p no:cacheprovider` only if the cache folder is a problem. |
| jest | `jest --forceExit --testTimeout=60000` | Add `--detectOpenHandles` while finding the leak; it is slow, so not in the default script. |
| vitest | `vitest run --testTimeout=60000 --hookTimeout=60000 --teardownTimeout=10000` | `vitest run`, never watch mode, in any script a hook or CI calls. |
| go test | `go test -timeout 120s ./...` | |

Then close what each test opens in an `after`/`afterEach` (or a fixture's teardown) so the force-exit is a safety net, not the mechanism. Give the hooks a matching limit: `commands.test_timeout_seconds` in the settings (180 for a timed build) is the most a commit or a turn end waits. A run the hooks stop is reported as "the test command hung", which means a leak, not a failing assertion.

## Committing tests before the code

The ship gate blocks a commit while the test command fails. Two ways through, both honest:

- **A commit of test files only.** When the settings list `commands.test_paths` (the event profile sets `["tests/", "docs/TRACE.md"]`), a commit whose files all sit under those paths skips the test run; the secret scan still runs. Stage only your own paths (`git add tests/ docs/TRACE.md`, never `git add -A`), so the commit holds tests and the trace table and nothing else. This is what lets a test writer commit before the builder starts, so the history shows tests first.
- **Expected failures.** Mark each new failing test as expected to fail, and remove the marker in the commit that makes it pass: node:test `test('R3 ...', { todo: 'R3 not built yet' }, fn)`, pytest `@pytest.mark.xfail(strict=True, reason="R3 not built yet")`, jest `test.failing`, vitest `test.fails`. The marker names the requirement, and the trace table shows the row as `failing`. Never mark a test that used to pass. Use this when one session writes both tests and code, so later commits stay green.

**Black-box tests against a running stack** fail with "connection refused" whenever the stack is down, which blocks every commit. Set `commands.test_setup` (the event profile sets `docker compose up -d --wait --build`, skipped until a compose file exists): the hooks run it before the test command, and report a failed setup as such, not as failing tests.

## Before the first test: what will be checked

- **Read the criteria for what they literally name.** If the spec or the scoring notes say "correct status codes", "handles concurrent writes" or "documented setup", each named thing is a requirement with a test, a check or a doc behind it. Weight work by what the words name, not by what you guess the reader values from their job title.
- **Ask the person who decides.** Before building, ask whoever accepts or scores the work what a great result looks like, and ask again halfway. Record the answer in `DECISIONS.md` with the date and order the work by it. If nobody can be asked, write down your reading of the criteria as `ASSUMED` rows.
- **Map each scoring axis to a check** in the trace file: hidden or acceptance tests to this skill, security to `security-pass`, correctness under load to `load-pass`, a clean start to `compose-check`, docs to `docs-pass`. An axis with no check is the first gap to close.

## Steps

1. **Number the requirements.** Rewrite the spec as a list `R1`, `R2`, ... Each is one testable statement with a clear actor, input and observable result. Split compound sentences. Keep the original wording next to each one.
2. **Probe the hidden checks.** For each requirement, walk the checklist in `references/hidden-checks.md` and add the cases that apply: input validation, status codes, error response shape, boundaries and empty values, auth and permissions, duplicates and idempotency, concurrency, time zones, pagination, large inputs, and what must not happen (no side effect on failure). These are what reviewers and graders usually test and specs usually leave implicit. Add each as a derived requirement (`R3.a`) marked `DERIVED`, and list it for the human to confirm.
3. **Write the tests.** Given/When/Then structure, one behavior per test, realistic data, no sleeps (use fakes or polling with a timeout). Prefer the outermost interface the spec describes (HTTP, CLI, public function). Add unit tests only for logic the outer tests cannot reach cheaply.
4. **Run them** and confirm each fails for the expected reason. Record the command and the output summary.
5. **Write the trace table** to `docs/TRACE.md` (or where the project keeps it), using the template below. The Code column stays empty until implementation, then gets filled with `path:line` of the code that satisfies each row.
6. **Hand back** the requirement list, the derived cases to confirm, open questions, the failing test run, and the trace table path.

## Trace table template

```markdown
# Trace: <feature>
Spec: <link or path>, version <date or commit>

| Req | Statement | Origin | Test | Code | Status |
|---|---|---|---|---|---|
| R1 | Creating a user with a valid email returns 201 and the user id | SPEC | tests/api/users.test.ts: "R1 creates a user" | | failing |
| R1.a | An email over 254 characters returns 422 with field "email" | DERIVED | tests/api/users.test.ts: "R1.a rejects long email" | | failing |
| R2 | A second create with the same email returns 409 | ASSUMED | ... | | failing |
```

Origin is `SPEC` (written in the spec), `DERIVED` (from the hidden-checks list, confirm with the human) or `ASSUMED` (a guess, must be confirmed). Status is `failing`, `passing` or `skipped (reason)`. Update the table in the same commit as the code that changes it.
