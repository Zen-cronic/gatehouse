#!/usr/bin/env node
// PreCompact hook: before the host compacts the conversation, write a short checkpoint so the work can
// carry on afterwards. hooks/session-start.mjs reads it back after the compaction.
//
// The checkpoint holds the goal (the first and the latest request the human typed, read from the
// transcript), the open items (uncommitted files, open ATTEMPTS.md problems) and the last result of each
// check that ship-gate or done-check ran. It goes to <git dir>/agent-harness/checkpoint.md, which is
// never committed. Outside a git repository it goes to the temp folder under agent-harness/<session id>/.
//
// In Claude Code, the hook's stdout becomes extra instructions for the compaction summary, so it also
// asks the summary to keep the goal, the open items and the check results. Codex ignores PreCompact
// stdout, so there the checkpoint file and the SessionStart hook do the work.
// It never blocks compaction: on any error it writes one line to stderr and exits 0.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { git, isMain, projectOf, readChecks, readStdin, stateDir } from './lib.mjs';

const CUT = 600;
const clip = (s, n = CUT) => (s.length > n ? s.slice(0, n).trimEnd() + ' [...]' : s);

// Text a person typed, from one transcript line. Handles the Claude Code and Codex shapes; skips tool
// results and wrapped context blocks (text that starts with "<").
function userText(obj) {
  const msg = obj?.message?.role === 'user' ? obj.message : obj?.payload?.role === 'user' ? obj.payload : obj?.role === 'user' ? obj : null;
  if (!msg || obj.isMeta) return '';
  const content = msg.content;
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.filter(c => c && (c.type === 'text' || c.type === 'input_text')).map(c => c.text || '') : [];
  const text = parts.join('\n').trim();
  return !text || text.startsWith('<') ? '' : text;
}

// First and latest human request in a transcript (reads at most the first and last 4 MB)
export function goalFromTranscript(file) {
  if (!file || !existsSync(file)) return { first: '', latest: '' };
  const size = statSync(file).size;
  const chunk = 4 * 1024 * 1024;
  const read = (start, len) => {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, start);
      return buf.toString('utf8');
    } finally { closeSync(fd); }
  };
  const head = size <= chunk * 2 ? readFileSync(file, 'utf8') : read(0, chunk);
  const end = size <= chunk * 2 ? head : read(size - chunk, chunk);
  const texts = s => s.split('\n').map(l => { try { return userText(JSON.parse(l)); } catch { return ''; } }).filter(Boolean);
  const firsts = texts(head);
  const lasts = texts(end);
  return { first: firsts[0] || '', latest: lasts[lasts.length - 1] || '' };
}

// Problem blocks in ATTEMPTS.md that have no Status line yet
export function openAttempts(text) {
  const blocks = String(text).split(/^(?=## )/m).filter(b => b.startsWith('## '));
  return blocks.filter(b => !/^Status:/m.test(b)).map(b => {
    const title = b.split('\n')[0].replace(/^## /, '');
    const tries = (b.match(/^### Attempt/gm) || []).length;
    return `${title} (${tries} attempt${tries === 1 ? '' : 's'} so far)`;
  });
}

export function buildCheckpoint(input, project) {
  const lines = ['# Checkpoint before compaction', '', `Written ${new Date().toISOString()} (trigger: ${input.trigger || 'unknown'}).`];
  if (project) {
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], project.top) || '(no branch)';
    const head = git(['log', '-1', '--format=%h %s'], project.top) || '(no commits)';
    lines.push(`Repository ${project.name}, branch ${branch}, last commit ${head}.`);
  }
  const goal = goalFromTranscript(input.transcript_path);
  lines.push('', '## Goal', '');
  if (goal.first) lines.push(`First request: ${clip(goal.first)}`);
  if (goal.latest && goal.latest !== goal.first) lines.push('', `Latest request: ${clip(goal.latest)}`);
  if (!goal.first) lines.push('Not found in the transcript. Restate it from the summary.');

  lines.push('', '## Open items', '');
  const top = project?.top || input.cwd || process.cwd();
  if (project) {
    const status = git(['status', '--short'], project.top).split('\n').filter(Boolean);
    lines.push(status.length ? `Uncommitted files (${status.length}):` : 'No uncommitted files.');
    status.slice(0, 30).forEach(s => lines.push(`    ${s}`));
    if (status.length > 30) lines.push(`    ... and ${status.length - 30} more`);
  }
  const attemptsFile = path.join(top, 'ATTEMPTS.md');
  if (existsSync(attemptsFile)) {
    const open = openAttempts(readFileSync(attemptsFile, 'utf8'));
    lines.push('', open.length ? 'Open problems in ATTEMPTS.md:' : 'No open problems in ATTEMPTS.md.');
    open.forEach(o => lines.push(`- ${o}`));
  }

  lines.push('', '## Last check results', '');
  const checks = project ? readChecks(project) : {};
  const names = Object.keys(checks).filter(n => n !== 'done_check');
  if (!names.length) lines.push('No check results recorded by the hooks in this repository.');
  for (const n of names) {
    const c = checks[n];
    lines.push(`- ${n}: ${c.ok ? 'passed' : 'FAILED'} at ${c.at}${c.command ? ` (\`${c.command}\`)` : ''}`);
    if (!c.ok && c.tail) lines.push(...c.tail.split('\n').slice(-6).map(l => `    ${l}`));
  }
  return lines.join('\n') + '\n';
}

export function checkpointPath(input, project) {
  if (project) return path.join(stateDir(project), 'checkpoint.md');
  const dir = path.join(process.env.AGENT_HARNESS_STATE_DIR || path.join(os.tmpdir(), 'agent-harness'), String(input.session_id || 'no-session').replace(/[^\w.-]/g, '_'));
  mkdirSync(dir, { recursive: true });
  return path.join(dir, 'checkpoint.md');
}

export function preCompact(input) {
  const project = projectOf(input.cwd || process.cwd());
  const file = checkpointPath(input, project);
  writeFileSync(file, buildCheckpoint(input, project));
  const summaryNote = [
    'When you write the summary, keep these so the work can continue:',
    '- the current goal and its acceptance criteria, in the human\'s words;',
    '- the files in scope and every open item;',
    '- the last result of each check, with its command;',
    '- for each open problem, how many of the 3 allowed attempts are used and what each one tried.',
    `A checkpoint with the same facts was saved to ${file}.`,
  ].join('\n');
  return { file, stdout: summaryNote + '\n' };
}

export async function runHook() {
  try {
    const { stdout } = preCompact(JSON.parse((await readStdin()) || '{}'));
    process.stdout.write(stdout);
  } catch (err) {
    process.stderr.write(`pre-compact: skipped (${err.message})\n`);
  }
  process.exitCode = 0;
}

if (isMain(import.meta.url)) await runHook();
