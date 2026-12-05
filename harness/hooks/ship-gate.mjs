#!/usr/bin/env node
// PreToolUse hook on shell commands and file edits. Works as a Claude Code hook and as a Codex hook (same
// stdin JSON; exit code 2 blocks with the reason on stderr).
//
// It does three things:
//   1. Ship gate: blocks `git commit` and `git push` while the project's test command fails or the secret
//      scan finds something. Only in a project that opted in with a settings file (below).
//   2. Config protection: denies edits and shell commands that weaken lint, type-check, test or CI config,
//      or change a file that enforces the checks. See hooks/guards.mjs.
//   3. Destructive-command guard: asks the human before force-pushes, hard resets, forced cleans, forced
//      branch deletes, recursive deletes outside temp folders and dropped tables. See hooks/guards.mjs.
//      Codex does not support "ask" from a hook yet, so there the command is denied with the same reason.
//
// The project's settings file is ~/.config/agent-harness/<project>.json, where <project> is the
// repository name of the main checkout:
//   { "commands": { "test": "npm test", "test_timeout_seconds": 600,
//                   "secret_scan": "gitleaks git --staged --redact --no-banner" },
//     "guards": { "allow": [ { "guard": "destructive", "command": "^git reset --hard$", "reason": "..." } ] } }
// A repo-local .agent-harness.json with the same shape is read when the private file is missing.
// AGENT_HARNESS_CONFIG_DIR overrides the settings folder (used by the tests).
//
// Without settings the ship gate allows every commit and push; the two guards still run with no allow list.
// With settings:
//   - commands.test_setup runs first when set (for example `docker compose up -d --wait --build`, so black-box
//     tests against a compose stack do not fail with "connection refused" while the stack is down); a non-zero
//     exit blocks, and the tests do not run.
//   - commands.test runs in the repo root; a non-zero exit blocks.
//   - commands.test_paths (a list such as ["tests/", "docs/TRACE.md"]): a commit whose files all sit under
//     these paths (folders end in "/") skips the test run, so tests written before the code can be committed
//     while they still fail. The secret scan still runs. A commit that may take in other files (`-a`, a
//     pathspec, `git add -A` or `.` in the same command, or nothing staged) runs the tests as usual. Pushes
//     always run the tests.
//   - commands.secret_scan runs if set; a non-zero exit blocks. Without it, a built-in scan of the staged
//     diff (commit) or the unpushed commits (push) looks for private keys and common token shapes.
// Set AGENT_HARNESS_SHIP_GATE=off in the agent's environment to skip the hook (the human decides; agents
// must not set it).

import { realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  builtinSecretScan, expand, git, isMain, loadSettings, projectOf, readStdin, recordCheck, runShell, runTestCommand, tail, unquote,
  withoutQuotes,
} from './lib.mjs';
import { configGuardEdit, configGuardShell, destructiveGuard } from './guards.mjs';

export { builtinSecretScan, loadSettings, projectOf } from './lib.mjs';

export function actionOf(command) {
  const c = withoutQuotes(command);
  const git = String.raw`(?:^|[;&|(]\s*|\s)git(?:\s+-C\s+\S+|\s+-c\s+\S+|\s+--no-pager)*\s+`;
  if (new RegExp(git + 'commit\\b').test(c)) return 'commit';
  if (new RegExp(git + 'push\\b').test(c)) return 'push';
  return null;
}

export function targetDir(command, cwd) {
  const c = withoutQuotes(command);
  const pick = re => command.match(re)?.[1];
  let dir;
  if (/(?:^|&&|;)\s*cd\s+/.test(c)) dir = pick(/(?:^|&&|;)\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/);
  dir = dir || pick(/\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/);
  return dir ? path.resolve(cwd, expand(unquote(dir))) : cwd;
}

// Does a path (relative to the repo root) sit under one of the test paths? "tests/" is a folder, "docs/TRACE.md" a file.
export function underTestPaths(rel, testPaths) {
  const f = String(rel).replace(/^\.\//, '');
  return testPaths.some(p => {
    const t = String(p).replace(/^\.\//, '');
    if (!t) return false;
    if (t.endsWith('/')) return f.startsWith(t) || f === t.slice(0, -1);
    return f === t || f.startsWith(t + '/');
  });
}

const VALUE_FLAGS = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--template', '--reuse-message',
  '--reedit-message', '--author', '--date', '--cleanup', '--fixup', '--squash', '--trailer']);

// The files a commit command will record when only test files are involved, or null when it may take in more
// (or cannot be read safely). Follows `git add <paths>` earlier in the same command; quoted text is ignored.
export function commitFiles(command, project, cwd) {
  // A message passed as a heredoc (`-m "$(cat <<'EOF' ... EOF)"` or `-F - <<'EOF'`) is text, not arguments
  const noHeredoc = String(command).replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g, '');
  const c = withoutQuotes(noHeredoc);
  let base = cwd;
  try { base = realpathSync(cwd); } catch { /* keep cwd */ } // git reports real paths (/private/var on macOS)
  const extra = [];
  for (const seg of c.split(/&&|\|\||;|\n/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    const g = words.indexOf('git');
    if (g < 0) continue;
    let i = g + 1;
    while (['-C', '-c'].includes(words[i])) i += 2;
    while (words[i] === '--no-pager') i += 1;
    const sub = words[i];
    const args = words.slice(i + 1);
    if (sub === 'add') {
      for (const a of args) {
        if (a === '--') continue;
        if (a.startsWith('-')) return null; // -A, -u, --all, -p and friends: cannot tell what is staged
        if (/[*?[\]]/.test(a) || a === '.' || a === '""' || a === "''") return null;
        extra.push(path.relative(project.top, path.resolve(base, a)));
      }
    } else if (sub === 'commit') {
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a === '--') return null;
        if (VALUE_FLAGS.has(a)) { k += 1; continue; }
        if (a.startsWith('--')) {
          if (['--all', '--include', '--only', '--interactive', '--patch'].includes(a.split('=')[0])) return null;
          continue;
        }
        if (a.startsWith('-')) {
          if (/[aiop]/.test(a.slice(1).replace(/[mFCct].*$/, ''))) return null;
          if (/[mFCct]$/.test(a)) k += 1;
          continue;
        }
        return null; // a pathspec
      }
    }
  }
  const staged = git(['diff', '--cached', '--name-only'], project.top).split('\n').filter(Boolean);
  const files = [...new Set([...staged, ...extra])];
  return files.length ? files : null;
}

function testOnlyCommit(raw, project, cwd, commands) {
  const testPaths = Array.isArray(commands.test_paths) ? commands.test_paths : [];
  if (!testPaths.length) return false;
  const files = commitFiles(raw, project, cwd);
  return Boolean(files) && files.every(f => underTestPaths(f, testPaths));
}

// The ship gate proper: tests and secret scan before a commit or push
function shipGate(action, project, loaded, raw, cwd) {
  const commands = loaded.settings.commands || {};
  const problems = [];
  if (commands.secret_scan) {
    const scan = runShell(commands.secret_scan, project.top, 300);
    recordCheck(project, 'secret_scan', { ...scan, command: commands.secret_scan });
    if (!scan.ok) problems.push(`Secret scan failed (\`${commands.secret_scan}\`):\n${tail(scan.output, 20)}`);
  } else {
    const hits = builtinSecretScan(action, project.top);
    if (hits.length) problems.push(`Built-in secret scan found likely secrets (values not shown):\n${hits.map(h => `  ${h}`).join('\n')}`);
  }
  if (commands.test && !(action === 'commit' && testOnlyCommit(raw, project, cwd, commands))) {
    const test = runTestCommand(commands, project.top);
    if (test.stage === 'setup') {
      recordCheck(project, 'test_setup', { ...test, command: commands.test_setup });
      problems.push(`${test.timedOut ? 'The test setup command hung' : 'The test setup command failed'} (\`${commands.test_setup}\`), so the tests did not run:\n${tail(test.output)}`);
    } else {
      recordCheck(project, 'tests', { ...test, command: commands.test });
      if (!test.ok) problems.push(`${test.timedOut ? 'The test command hung' : 'Tests failed'} (\`${commands.test}\`):\n${tail(test.output)}`);
    }
  }
  if (!problems.length) return null;
  return `ship-gate blocked this ${action} in ${project.name}.\n\n${problems.join('\n\n')}\n\n` +
    `Fix the failure and try again. Each fix attempt counts toward the retry cap of 3 in AGENTS.md; ` +
    `log it in ATTEMPTS.md. Settings: ${loaded.file}\n`;
}

const isCodex = (input, opts) => opts.host === 'codex' || (opts.host !== 'claude' && input.turn_id !== undefined);

// Decide one hook call. Returns { code, message, stdout }: code 0 lets it run (stdout may carry an "ask"
// decision for Claude Code), code 2 blocks it with message as the reason.
export function gate(input, opts = {}) {
  if (process.env.AGENT_HARNESS_SHIP_GATE === 'off') return { code: 0 };
  const cwd = input.cwd || process.cwd();
  const t = input.tool_input || {};
  // A command can arrive as an argument list; ["bash", "-lc", "<script>"] carries the real command last
  const list = Array.isArray(t.command) ? t.command.map(String) : null;
  const raw = list ? (list.length >= 3 && /sh$/.test(path.basename(list[0])) && /^-\w*c$/.test(list[1]) ? list.slice(2).join(' ') : list.join(' ')) : String(t.command || '');
  const isEdit = !raw || input.tool_name === 'apply_patch' || raw.includes('*** Begin Patch');

  if (isEdit) {
    const file = t.file_path || t.edits?.[0]?.file_path;
    const project = projectOf(file ? path.resolve(cwd, file) : cwd);
    const loaded = project ? loadSettings(project) : null;
    const verdict = configGuardEdit(input, project, loaded?.settings);
    return verdict ? { code: 2, message: verdict.deny + '\n' } : { code: 0 };
  }

  const dir = targetDir(raw, cwd);
  const project = projectOf(dir) || projectOf(cwd);
  const loaded = project ? loadSettings(project) : null;
  const settings = loaded?.settings;

  const config = configGuardShell(raw, cwd, project, settings);
  if (config) return { code: 2, message: config.deny + '\n' };

  const action = actionOf(raw);
  if (action && project && loaded) {
    const blocked = shipGate(action, project, loaded, raw, dir);
    if (blocked) return { code: 2, message: blocked };
  }

  const destructive = destructiveGuard(raw, cwd, project, settings, input);
  if (destructive?.deny) return { code: 2, message: destructive.deny + '\n' };
  if (destructive?.ask) {
    if (isCodex(input, opts)) {
      return { code: 2, message: `${destructive.ask} This host cannot ask the human from a hook, so it is blocked. Ask the human to run it, or to add an allow entry with a reason under "guards.allow".\n` };
    }
    return {
      code: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: destructive.ask } }) + '\n',
    };
  }
  return { code: 0 };
}

function hostArg() {
  const i = process.argv.findIndex(a => a === '--host' || a.startsWith('--host='));
  if (i < 0) return undefined;
  return process.argv[i].includes('=') ? process.argv[i].split('=')[1] : process.argv[i + 1];
}

export async function runHook() {
  try {
    const { code, message, stdout } = gate(JSON.parse((await readStdin()) || '{}'), { host: hostArg() });
    // exitCode rather than exit(): pipes are asynchronous on macOS, and exit() can cut the output short
    if (stdout) process.stdout.write(stdout);
    if (message) process.stderr.write(message);
    process.exitCode = code;
  } catch (err) {
    // A broken gate must not block unrelated work; say so and let the command run
    process.stderr.write(`ship-gate: skipped (${err.message})\n`);
    process.exitCode = 0;
  }
}

if (isMain(import.meta.url)) await runHook();
