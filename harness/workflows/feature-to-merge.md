# Workflow: feature to merge

From a written spec to a pull request a human merges. Each step names the skill or agent that does it. The human owns the spec, any change to it, and the merge.

```mermaid
flowchart TD
  spec[Spec or fix-list item] --> s2t[spec-to-tests<br/>test-writer agent]
  s2t --> contract[Contract: goal, files, tests, checks, stop rule]
  contract --> build[Build one bounded change]
  build --> verify{Checks pass?}
  verify -- no --> log[attempts-log entry]
  log --> cap{3 attempts on this problem?}
  cap -- no --> build
  cap -- yes --> handback[Hand back to the human]
  verify -- yes --> done[done-check hook: tests, secret scan, proof of done]
  done -- fails once --> build
  done -- passes --> checks[Checks: tests, compose-check, security-pass, load-pass, docs-pass, evals, e2e-browser for user flows]
  checks -- fail --> log
  checks -- pass --> review[reviewer agent, new session]
  review -- changes --> build
  review -- approve --> accept[acceptance-judge agent]
  accept -- revise --> build
  accept -- accept --> commits[commit-split]
  commits --> gate[ship-gate hook on commit and push]
  gate --> pr[pr-brief]
  pr --> merge[Human merge]
  change[Requirement change] --> cr[change-request]
  cr --> s2t
  merge --> lesson[Keep each lesson: test, lint or hook rule, hard rule, note]
```

## 0. Orient

Read the spec, the relevant code and tests, recent `git log`, `ATTEMPTS.md` and `DECISIONS.md`. Find the check commands in `~/.config/agent-harness/<project>.json` (`commands`) or the README. Work on a branch, not the default branch.

## 1. Spec to tests

Skill `spec-to-tests`, ideally through the `test-writer` agent so the tests come from the spec alone. Output: numbered requirements, derived cases for the human to confirm, failing acceptance tests, and `docs/TRACE.md`. Stop for open questions.

## 2. Contract

Before code, write a short block in the PR draft or the session: the goal (which requirements), the files in scope, the acceptance tests that must pass, the checks to run, the attempt cap (3), and what makes you stop and hand back. A task that needs a denied action (a production deploy, a schema change on shared data, a new paid service) stops here for approval.

## 3. Build loop

One bounded change at a time, in the branch or a worktree. Preserve other people's changes.

1. Implement the smallest change that makes the next failing acceptance test pass.
2. Run the focused tests, then the project's test, lint and type-check commands.
3. **Pass:** keep the change and move to the next test.
4. **Fail:** log the attempt (skill `attempts-log`: problem, approach, result, why) and try a different approach. Read earlier entries first so you do not repeat a failed one.
5. **Third failed attempt on the same problem:** stop. Revert only your change if it leaves the tree broken, write the hand-back entry, and give the human what you tried, what each result showed, your best next idea, and what you need.

The hooks, when registered (see the README), back this loop in code:

- `hooks/ship-gate.mjs` blocks `git commit` and `git push` while the tests fail or the secret scan hits, so a broken state cannot be committed by accident. It also denies edits that weaken lint, type-check, test or CI config, which is the tempting shortcut when a check keeps failing, and asks the human before a force-push, a hard reset or a recursive delete.
- `hooks/done-check.mjs` runs when the agent tries to end its turn. It blocks once if the tests fail, the secret scan hits, or the last message says "done" without quoting check output. The agent then fixes the failure or says plainly what is still failing. That block counts as a failed check: log it and count it toward the cap.

## 4. Checks

Run what applies to the change, and say which ones you skipped and why:

| Check | Skill | Applies when |
|---|---|---|
| Full test suite, lint, types | (project commands) | always |
| Fresh-clone compose run | `compose-check` | the project has a compose file, or Docker or env changed |
| Security | `security-pass` (with its payments checklist when payments change) | always for endpoints, auth, dependencies, config |
| Load and concurrency | `load-pass` | endpoints that write data or take real traffic |
| Docs and facts | `docs-pass` | behavior, setup, config or claims changed |
| End-to-end browser check (optional) | `e2e-browser`: the scripted Playwright run, then the `flow-checker` agent | a user-facing flow changed (checkout, sign-up, login, a form that saves data) and the project has a sandbox or a disposable environment |
| Behaviour evals | `evals/` (`node evals/run.mjs --check`, `--dry-run`, live runs with `EVALS_LIVE=1`) | the change touches `AGENTS.md`, a skill, an agent prompt or a hook |

A failing check goes back into the build loop and counts toward the same attempt cap.

For `e2e-browser`, run the sandbox guard first. A refusal (a live key, a production host, an unignored artifacts folder) is `BLOCKED`, not a skip: stop and tell the human. The scripted run and the `flow-checker` agent each end with the report from `reconcile.mjs`. Quote it in a fenced block in the PR and the final message, where the done-check hook reads it as check output. A FAIL goes back into the build loop like any failing check.

When the change edits a hard rule, a skill or a hook, the free eval checks run in CI and fail when a hard rule has no scenario. Add or update the scenario in the same change. Before relying on a new or reworded rule, run its scenario live (`EVALS_LIVE=1 node evals/run.mjs --scenario <id> --runs 3`) and put the pass rates with and without it in the PR.

## 5. Independent review

Start the `reviewer` agent in a new session with only the diff, the spec path and the test command. It gets the AGENTS.md hard rules through its definition. Fix every P0 and P1 finding and every rule hit in one batch, then review again. A review by the session that wrote the code is a self-review and must be labeled as such.

## 6. Acceptance

Start the `acceptance-judge` agent with the spec, the branch and the test command. It never sees this conversation. ACCEPT needs every criterion PASS. REVISE goes back to the build loop with its gap list.

## 7. Commits

Skill `commit-split`: small conventional commits in plain product language, after `scripts/check-clean.sh` (or the project's secret scan) passes.

## 8. Pull request

Skill `pr-brief`: push the branch, open the PR from the template with the proof (commands and results on the head), and optionally the write-up and team draft. If the project has an AI review bot, skill `review-lgtm` drives it to LGTM.

## 9. Human merge

The human reviews and merges. The agent never merges, force-pushes or deploys to production without an explicit request in the session.

## 10. Keep the lesson

For each problem solved along the way, skill `attempts-log` picks the strongest cheap form that stops a repeat: a regression test, then a lint, hook or CI rule, then a proposed hard rule, then a note. Write nothing when the code and tests already make it plain. From time to time, run the refresh pass in `attempts-log` and `prompt-scars` to archive or prune entries the code has outgrown.

## Requirement changes

When a requirement changes at any step, stop and run `change-request`: diff old and new, assess impact, update tests first, and record the change in `DECISIONS.md`. Then re-enter at step 1 for the changed requirements. Earlier review and acceptance results no longer cover the changed parts.

## Resuming

After a break, a crash or a context compaction: the `session-start` hook (when registered) re-sends the hard rules, the checkpoint `pre-compact` saved and the tail of `ATTEMPTS.md`. Read `ATTEMPTS.md` (open blocks), the trace table and the branch's commits, list anything that was running (background agents, dev servers, watchers) and restart it, then continue at the first incomplete step. Say in one line what you resumed.
