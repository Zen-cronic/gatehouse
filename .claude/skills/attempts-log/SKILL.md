---
name: attempts-log
description: Keep ATTEMPTS.md, a short log of each approach tried on a problem (problem, approach, result, why), and read it before similar work so failed approaches are not repeated. Enforces the retry cap of 3 attempts per failing check before handing back to the human, moves each solved problem's lesson into the strongest cheap form (test, lint or hook rule, hard rule, note), and refreshes stale entries against the current code. Use whenever a check fails and you try a fix, when resuming work after a break or compaction, before starting work that resembles an earlier problem, after a fix lands, when the log has grown stale, or when the user asks what has been tried.
---

# Attempts log

`ATTEMPTS.md` at the repo root (or where the project's settings say) is the memory of what has been tried. It is short, factual and append-only.

## Rules that always hold

- **Read it first.** Before working on a failing check, a bug, or anything that looks like an earlier problem, search `ATTEMPTS.md` for the error text, file, feature or key. Do not repeat an approach logged as failed for the same reason unless something material changed, and say what changed.
- **Log every attempt**, including the one that worked, right after the check result is known. Not later.
- **Retry cap: 3 attempts per problem.** An attempt is one change followed by the check that should pass. After the third failed attempt on the same problem, stop, write the hand-back entry, and give the human: what was tried, what each result showed, your best next idea, and what you need from them.
- **Facts, not stories.** Quote the command and the key error line. No secrets, tokens, personal data or full logs.
- Never rewrite or delete the text of an earlier entry. Mark a wrong conclusion as corrected in a new entry. The refresh pass below may move closed blocks to an archive file, unchanged.

## Entry format

One block per problem, newest attempt at the bottom of its block. The `Key` is a short, stable name for the kind of problem (lowercase words joined by hyphens). Search by it. When two blocks share a key, the newest one holds the current state.

```markdown
## P-2026-11-29-a: login test times out in CI only

Key: ci-login-timeout
Check: `npm test -- auth/login.test.ts` (passes locally, fails in CI)

### Attempt 1: raise the test timeout to 10s
- Result: failed. Same timeout at 10s (`Timeout - Async callback was not invoked within 10000 ms`).
- Why: not a slow machine; the request never completes.

### Attempt 2: mock the email service in the test setup
- Result: passed locally and in CI (run 4821).
- Why: CI has no SMTP host; the real client hung on connect.

Status: solved by attempt 2 (commit a1b2c3d)
Lesson kept as: test `auth/login.test.ts` "never reaches the network" (fails if a real client is built)
```

A hand-back after three failures ends the block with:

```markdown
Status: handed back after 3 attempts. Next idea: <one line>. Needed from the human: <decision, access or information>.
```

## When to start a new problem id

A new id when the failing check, error or root cause is different. The same id when a fix moves the failure but the check and goal are the same. That still counts toward the cap.

## Keep the lesson in its cheapest durable form

When a problem is solved, ask what would stop it coming back, and pick the first rung that works:

1. **A test.** A regression test that fails without the fix. Best: it runs on every change and needs no one to remember anything.
2. **A lint, hook or CI rule.** When the mistake is a pattern a tool can spot (a banned import, a config change, a command shape), add the rule to the project's linter, `.design-lint.json`, a hook, or CI.
3. **A hard rule.** When no tool can catch it and it applies to most work in the repo, propose one short line for the hard rules in `AGENTS.md`. Always-loaded text costs context on every turn, so this rung needs the human's approval.
4. **A note.** Otherwise the lesson stays in this log (and, for a prompt fix, in the `prompt-scars` library).

Write nothing extra when the code, its tests or its docs already make the lesson plain to the next reader. Record the rung you chose on a `Lesson kept as:` line under the `Status:` line, naming the test, rule or line.

When the same kind of mistake shows up twice across problems (the same key twice), that is the signal to climb a rung.

## Refresh

Run a refresh when the log is long, when the session-start hook's tail of `ATTEMPTS.md` is mostly old news, or when the user asks to clean it up. For each closed block (one with a `Status:` line):

1. **Check it against the code as it is now.** Do the files, tests, commands and error text it names still exist? Is the lesson now enforced by a test or rule? Search for them. Do not guess.
2. **Decide.** Keep it when it still explains something the code does not. Archive it when it is solved and its lesson is held by a test, rule or hard rule, or when the code it describes is gone. Correct it, with a new dated entry in the same block, when it has become misleading.
3. **Archive by moving, not deleting.** Move archived blocks, unchanged, to `ATTEMPTS-archive.md` next to the log, under a `## Archived YYYY-MM-DD` heading with one line per block saying why.
4. **Leave open blocks alone.** A block without a `Status:` line is current work.
5. **Report** what you kept, archived and corrected, in a few lines.

## Using the log

- At session start, after a compaction or on resume, read the open blocks (no `Status:` line) and continue from there. The `session-start` hook re-sends the tail of this file and the last checkpoint. Read the whole file before similar work anyway.
- Propose changes to `AGENTS.md` or to the `prompt-scars` library. Do not edit them without the human's approval.
