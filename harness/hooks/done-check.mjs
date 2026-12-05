#!/usr/bin/env node
// Stop hook: a last check before the agent ends its turn. Works in Claude Code and in Codex: both send
// `stop_hook_active` and `last_assistant_message` on stdin, and both read {"decision":"block","reason":...}
// on stdout as "keep going, and here is why".
//
// It blocks the stop once when any of these holds:
//   - the project's test command fails (commands.test in the settings, after commands.test_setup when set; see
//     hooks/ship-gate.mjs);
//   - the secret scan hits (commands.secret_scan if set, plus a built-in scan of every change since HEAD);
//   - the final message claims the work is done, complete or fixed, but quotes no check output.
// The checks run when the final message claims completion, or when the working tree changed since the
// last run. An unchanged tree is not re-tested.
//
// It never blocks twice in a row: when the host says a stop hook already continued this turn
// (stop_hook_active), or when this hook left a marker for the session on its last block, it lets the
// turn end and clears the marker. It also lets the turn end during a merge, rebase or cherry-pick.
// It fails open: if the check itself errors, the turn ends and one line goes to stderr.
// Off switches: AGENT_HARNESS_DONE_CHECK=off in the agent's environment, or "done_check": false in the
// settings. AGENT_HARNESS_STATE_DIR moves the marker folder (used by the tests).
//
// Blocking once and failing open follow gstack's skill-contract Stop hook; skipping during a merge follows
// HumanLayer's stop-checks.sh. Both ideas are re-implemented here; see THIRD_PARTY_NOTICES.md.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  builtinSecretScan, git, isMain, loadSettings, projectOf, readChecks, readStdin, recordCheck, runShell, runTestCommand, tail, treeFingerprint,
} from './lib.mjs';

const CLAIM = /\b(done|complete[ds]?|finished|fixed|resolved|implemented|ready (to|for) (merge|review|ship)|all (tests|checks) (now )?pass(ed|es|ing)?|tests? (now )?pass(es|ing)?|works now|is working)\b/i;
const NEGATED = /\b(not|n't|never|no longer|isn't|aren't|wasn't|haven't|hasn't|without)\s+(\w+\s+){0,2}$/i;
const CHECKISH = /\b(test|tests|pytest|jest|vitest|mocha|tsc|lint|eslint|ruff|mypy|pyright|gitleaks|semgrep|check|cargo|go test|make|npm|pnpm|yarn|bun|node --test|shellcheck|playwright)\b/i;
const RESULTISH = /\b(pass(ed|es|ing)?|ok|fail(ed|s|ing)?|errors?|exit(ed)?( code| status)? ?\d+|\d+ (tests?|passed|failed|passing|failing)|0 (problems|issues|errors|warnings)|clean|no (issues|problems|errors|findings|leaks))\b|✓|✔/i;

// Does the message claim the work is finished? A claim right after "not", "haven't" and the like does not count.
export function claimsDone(text) {
  const s = String(text || '');
  const re = new RegExp(CLAIM.source, 'gi');
  let m;
  while ((m = re.exec(s))) {
    if (!NEGATED.test(s.slice(Math.max(0, m.index - 40), m.index))) return true;
  }
  return false;
}

// Does the message quote a check: a fenced block with a result in it, or a line naming a check command in
// backticks together with its result?
export function hasCheckEvidence(text) {
  const s = String(text || '');
  for (const block of s.match(/```[\s\S]*?```/g) || []) if (RESULTISH.test(block)) return true;
  for (const line of s.split('\n')) {
    const code = line.match(/`[^`]+`/g) || [];
    if (code.some(c => CHECKISH.test(c)) && RESULTISH.test(line)) return true;
  }
  return false;
}

const stateRoot = () => process.env.AGENT_HARNESS_STATE_DIR || path.join(os.tmpdir(), 'agent-harness');
const markerOf = sessionId => path.join(stateRoot(), 'done-check', `${String(sessionId || 'no-session').replace(/[^\w.-]/g, '_')}.blocked`);

function midOperation(project) {
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some(f => existsSync(path.join(project.gitDir, f)));
}

// Decide one stop. Returns { block: false, why } or { block: true, reason }.
export function doneCheck(input) {
  if (process.env.AGENT_HARNESS_DONE_CHECK === 'off') return { block: false, why: 'switched off' };
  const marker = markerOf(input.session_id);
  if (input.stop_hook_active === true || existsSync(marker)) {
    rmSync(marker, { force: true });
    return { block: false, why: 'already continued once' };
  }
  const project = projectOf(input.cwd || process.cwd());
  if (!project) return { block: false, why: 'not in a git repository' };
  if (midOperation(project)) return { block: false, why: 'merge, rebase or cherry-pick in progress' };
  const loaded = loadSettings(project);
  if (loaded?.settings?.done_check === false) return { block: false, why: 'switched off in settings' };
  const commands = loaded?.settings?.commands || {};
  const message = input.last_assistant_message || '';
  const claim = claimsDone(message);
  const dirty = Boolean(git(['status', '--porcelain'], project.top));
  const fingerprint = treeFingerprint(project.top);
  const last = readChecks(project);
  const changed = dirty && last.done_check?.fingerprint !== fingerprint;
  const problems = [];

  if (claim || changed) {
    if (commands.test) {
      const test = runTestCommand(commands, project.top);
      if (test.stage === 'setup') {
        recordCheck(project, 'test_setup', { ...test, command: commands.test_setup, fingerprint });
        problems.push(`${test.timedOut ? 'The test setup command hangs' : 'The test setup command fails'} (\`${commands.test_setup}\`), so the tests did not run:\n${tail(test.output, 25)}`);
      } else {
        recordCheck(project, 'tests', { ...test, command: commands.test, fingerprint });
        if (!test.ok) problems.push(`${test.timedOut ? 'The test command hangs' : 'The tests fail'} (\`${commands.test}\`):\n${tail(test.output, 25)}`);
      }
    }
    if (commands.secret_scan) {
      const scan = runShell(commands.secret_scan, project.top, 300);
      recordCheck(project, 'secret_scan', { ...scan, command: commands.secret_scan, fingerprint });
      if (!scan.ok) problems.push(`The secret scan fails (\`${commands.secret_scan}\`):\n${tail(scan.output, 15)}`);
    }
    if (dirty) {
      const hits = builtinSecretScan('worktree', project.top);
      if (hits.length) problems.push(`Likely secrets in uncommitted changes (values not shown):\n${hits.map(h => `  ${h}`).join('\n')}`);
    }
    recordCheck(project, 'done_check', { ok: !problems.length, command: 'done-check', fingerprint });
  }
  if (claim && !hasCheckEvidence(message)) {
    problems.push('The final message says the work is done but quotes no check output. Run the project\'s checks and quote each command with its result, or say plainly what is not verified.');
  }
  if (!problems.length) return { block: false, why: claim || changed ? 'checks passed' : 'nothing to check' };

  mkdirSync(path.dirname(marker), { recursive: true });
  writeFileSync(marker, new Date().toISOString() + '\n');
  return {
    block: true,
    reason: `done-check: not finished yet in ${project.name}.\n\n${problems.join('\n\n')}\n\n` +
      'Fix what failed, or tell the human what is still failing and why. This check blocks only once in a row. ' +
      'Each fix attempt counts toward the retry cap of 3; log it in ATTEMPTS.md.',
  };
}

export async function runHook() {
  try {
    const result = doneCheck(JSON.parse((await readStdin()) || '{}'));
    if (result.block) process.stdout.write(JSON.stringify({ decision: 'block', reason: result.reason }) + '\n');
  } catch (err) {
    process.stderr.write(`done-check: skipped (${err.message})\n`);
  }
  process.exitCode = 0;
}

if (isMain(import.meta.url)) await runHook();
