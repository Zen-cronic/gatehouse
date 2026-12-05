#!/usr/bin/env node
// SessionStart hook for the `compact` and `resume` sources: puts the rules and the recent history back in
// front of the agent after a compaction or when a session is resumed.
//
// It sends, as extra context:
//   - the hard-rules block of the project's AGENTS.md (between the hard-rules markers, else its
//     "## Hard rules" section, else the block from this harness's own AGENTS.md);
//   - the last lines of ATTEMPTS.md, so the retry count and the failed approaches survive;
//   - the checkpoint hooks/pre-compact.mjs wrote, when it is less than a day old.
// The text is capped below the 10,000-character limit both hosts apply to hook context.
// Output is {"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":...}}, which Claude
// Code and Codex both read. It never fails the session: on any error it writes one line to stderr and exits 0.
//
// Re-injecting context at SessionStart with a compact matcher follows superpowers' hooks.json; the text
// here is plain statements, not its tone. See THIRD_PARTY_NOTICES.md.

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { HARNESS_ROOT, hardRulesOf, isMain, projectOf, readStdin } from './lib.mjs';
import { checkpointPath } from './pre-compact.mjs';

const LIMIT = 9500;
const ATTEMPT_LINES = 40;
const DAY = 24 * 60 * 60 * 1000;

const readIf = f => (f && existsSync(f) ? readFileSync(f, 'utf8') : '');

export function sessionContext(input) {
  const project = projectOf(input.cwd || process.cwd());
  const top = project?.top || input.cwd || process.cwd();
  const source = input.source || 'unknown';

  let rules = hardRulesOf(readIf(path.join(top, 'AGENTS.md')));
  let rulesFrom = 'AGENTS.md';
  if (!rules) { rules = hardRulesOf(readIf(path.join(HARNESS_ROOT, 'AGENTS.md'))); rulesFrom = 'the agent-harness AGENTS.md'; }

  const parts = [`This session restarted from a ${source}. The facts below were re-sent by the agent-harness session-start hook.`];
  if (rules) parts.push(`Hard rules from ${rulesFrom}. They still apply:\n${rules}`);

  let checkpoint = '';
  try {
    const file = checkpointPath(input, project);
    if (existsSync(file) && Date.now() - statSync(file).mtimeMs < DAY) checkpoint = readFileSync(file, 'utf8').trim();
  } catch { /* no checkpoint */ }
  if (checkpoint) parts.push(`Checkpoint saved before the last compaction:\n${checkpoint}`);

  const attempts = readIf(path.join(top, 'ATTEMPTS.md'));
  let attemptsTail = '';
  if (attempts.trim()) {
    const lines = attempts.trimEnd().split('\n');
    attemptsTail = `Last ${Math.min(lines.length, ATTEMPT_LINES)} lines of ATTEMPTS.md (read the whole file before similar work):\n${lines.slice(-ATTEMPT_LINES).join('\n')}`;
  }

  let text = parts.join('\n\n');
  if (attemptsTail) {
    const room = LIMIT - text.length - 2;
    if (room > 200) text += '\n\n' + (attemptsTail.length > room ? '[...]\n' + attemptsTail.slice(-(room - 6)) : attemptsTail);
  }
  if (text.length > LIMIT) text = text.slice(0, LIMIT - 6) + '\n[...]';
  return text;
}

export async function runHook() {
  try {
    const input = JSON.parse((await readStdin()) || '{}');
    const additionalContext = sessionContext(input);
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }) + '\n');
  } catch (err) {
    process.stderr.write(`session-start: skipped (${err.message})\n`);
  }
  process.exitCode = 0;
}

if (isMain(import.meta.url)) await runHook();
