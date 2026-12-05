// Shared helpers for the hooks in this folder: find the project and its settings, run a check command,
// scan text for secrets, and keep small state files (last check results, checkpoints) in the repo's
// git folder, where they are never committed. Plain Node, no dependencies.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SECRET_PATTERNS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['API key', /\b(?:sk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}/],
  ['Stripe secret key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
];

export const unquote = s => s.replace(/^(['"])(.*)\1$/, '$2');
export const expand = p => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
export const tail = (text, lines = 30) => String(text || '').trimEnd().split('\n').slice(-lines).join('\n');

// Strip quoted strings so `echo "git commit"` or a commit message mentioning `git push` does not match
export function withoutQuotes(command) {
  return command.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

export function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.trim() : '';
}

// The nearest folder that exists, so a path to a file that is about to be created still finds its repo
function existingDir(p) {
  let d = p;
  while (d && !existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  try {
    return statSync(d).isDirectory() ? d : path.dirname(d);
  } catch {
    return null;
  }
}

// The repository a folder belongs to: { top, name, gitDir }, or null outside git.
// `name` is the folder name of the main checkout, so every worktree of a repo shares its settings.
export function projectOf(dir) {
  const d = existingDir(dir);
  if (!d) return null;
  const top = git(['rev-parse', '--show-toplevel'], d);
  if (!top) return null;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], d);
  const gitDir = git(['rev-parse', '--absolute-git-dir'], d);
  const name = common.endsWith('/.git') ? path.basename(path.dirname(common)) : path.basename(top);
  return { top, name, gitDir };
}

export function configDir() {
  return process.env.AGENT_HARNESS_CONFIG_DIR || path.join(os.homedir(), '.config', 'agent-harness');
}

// The private settings file, else a repo-local .agent-harness.json. Throws on a file that does not parse.
export function loadSettings(project) {
  for (const file of [path.join(configDir(), `${project.name}.json`), path.join(project.top, '.agent-harness.json')]) {
    if (existsSync(file)) {
      try {
        return { file, settings: JSON.parse(readFileSync(file, 'utf8')) };
      } catch (err) {
        throw new Error(`cannot parse ${file}: ${err.message}`);
      }
    }
  }
  return null;
}

export function runShell(command, cwd, timeoutSeconds) {
  const r = spawnSync(process.env.SHELL || '/bin/sh', ['-c', command], {
    cwd, encoding: 'utf8', timeout: timeoutSeconds * 1000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: process.env.CI || '1' },
  });
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error?.code === 'ETIMEDOUT') {
    return {
      ok: false, timedOut: true,
      output: `${output}\nThe command hung: it had not exited after ${timeoutSeconds}s and was stopped. This is not a plain test failure. ` +
        'A test that fails before closing a server, socket, database pool or timer keeps the runner alive. Make the test command ' +
        'always exit (node:test --test-force-exit --test-timeout, pytest --timeout, vitest --teardownTimeout; see the ' +
        'spec-to-tests skill), and check for a process still holding the test port.',
    };
  }
  return { ok: r.status === 0, output };
}

// commands.test_setup (for example `docker compose up -d --wait --build`), then commands.test. A failed or hung
// setup is reported as such and the tests do not run. Returns { ok, timedOut, output, stage: 'setup' | 'tests' }.
export function runTestCommand(commands, cwd) {
  if (commands.test_setup) {
    const setup = runShell(commands.test_setup, cwd, Number(commands.test_setup_timeout_seconds) || 300);
    if (!setup.ok) return { ...setup, stage: 'setup' };
  }
  return { ...runShell(commands.test, cwd, Number(commands.test_timeout_seconds) || 600), stage: 'tests' };
}

// Secret hits in diff text: only added lines count. Returns "file: label" strings, never the value.
export function scanDiff(diff) {
  const hits = [];
  let file = '';
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
    else if (line.startsWith('+') && !line.startsWith('+++')) {
      for (const [label, re] of SECRET_PATTERNS) if (re.test(line)) hits.push(`${file}: ${label}`);
    }
  }
  return [...new Set(hits)];
}

// Untracked, non-ignored text files shown as added lines, so the scan sees new files too
function untrackedAsDiff(cwd) {
  const out = [];
  const list = spawnSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], { cwd, encoding: 'utf8' });
  if (list.status !== 0) return '';
  for (const rel of list.stdout.split('\0').filter(Boolean)) {
    const full = path.join(cwd, rel);
    try {
      const st = statSync(full);
      if (!st.isFile() || st.size > 1024 * 1024) continue;
      const buf = readFileSync(full);
      if (buf.includes(0)) continue; // binary
      out.push(`+++ b/${rel}`, ...buf.toString('utf8').split('\n').map(l => `+${l}`));
    } catch { /* unreadable: skip */ }
  }
  return out.join('\n');
}

// Built-in scan. commit: the staged diff. push: commits not on the remote. worktree: every change since HEAD,
// staged or not, plus untracked files.
export function builtinSecretScan(action, cwd) {
  let diff;
  if (action === 'commit') {
    diff = git(['diff', '--cached', '--unified=0', '--no-color'], cwd);
  } else if (action === 'push') {
    const upstream = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], cwd);
    diff = upstream
      ? git(['log', '-p', '--unified=0', '--no-color', `${upstream}..HEAD`], cwd)
      : git(['log', '-p', '--unified=0', '--no-color', 'HEAD', '--not', '--remotes'], cwd);
  } else {
    const hasHead = Boolean(git(['rev-parse', '--verify', '-q', 'HEAD'], cwd));
    diff = (hasHead ? git(['diff', 'HEAD', '--unified=0', '--no-color'], cwd) : git(['diff', '--cached', '--unified=0', '--no-color'], cwd)) +
      '\n' + untrackedAsDiff(cwd);
  }
  return scanDiff(diff);
}

// A short hash of the working tree's changes, used to tell whether anything changed since the last check
export function treeFingerprint(cwd) {
  const hash = createHash('sha256');
  hash.update(git(['status', '--porcelain=v1', '--untracked-files=all'], cwd)).update('\0');
  hash.update(git(['diff', 'HEAD', '--no-color'], cwd)).update('\0');
  hash.update(untrackedAsDiff(cwd)); // untracked files show in status by name only, so add their text
  return hash.digest('hex').slice(0, 16);
}

// State lives in <git dir>/agent-harness/: per worktree, never committed, gone with the clone.
export function stateDir(project) {
  const dir = path.join(project.gitDir, 'agent-harness');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// Remember the last result of a check so a checkpoint can report it after a compaction
export function recordCheck(project, name, result) {
  try {
    const file = path.join(stateDir(project), 'last-checks.json');
    const all = readJson(file, {});
    all[name] = { ok: result.ok, command: result.command || '', at: new Date().toISOString(), fingerprint: result.fingerprint || '', tail: tail(result.output || '', 12) };
    writeFileSync(file, JSON.stringify(all, null, 2) + '\n');
  } catch { /* state is a convenience; never fail a check over it */ }
}

export function readChecks(project) {
  return readJson(path.join(project.gitDir, 'agent-harness', 'last-checks.json'), {});
}

// The block between the hard-rules markers of an AGENTS.md, else its "## Hard rules" section, else ''
export function hardRulesOf(text) {
  const start = text.match(/<!-- hard-rules:start[^>]*-->/);
  const end = text.indexOf('<!-- hard-rules:end -->');
  if (start && end > start.index) return text.slice(start.index + start[0].length, end).trim();
  const m = text.match(/^## Hard rules[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m);
  return m ? m[1].trim() : '';
}

export async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

// True when the module at `url` is the script node was started with (also through a symlink)
export function isMain(url) {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
