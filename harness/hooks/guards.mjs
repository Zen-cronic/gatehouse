// Two guards that hooks/ship-gate.mjs runs on every tool call it sees.
//
// Config protection (deny): an Edit, Write, apply_patch or shell command that weakens the checks. That
// means deleting or loosening lint, type-check, test or CI config (rules turned off, strict flags set to
// false, tests ignored, CI steps removed or allowed to fail), adding lines to a lint ignore file, editing
// a guard file such as this hook or scripts/check-clean.sh, or `git commit --no-verify`. A new config
// file is fine: there is nothing to weaken yet.
//
// Destructive commands (ask): `git push --force`, `git reset --hard`, `git clean -f`, `git branch -D`,
// a recursive `rm` outside temp folders, and dropping database tables. A recursive delete of `/`, the
// home folder or a top-level system folder is denied outright.
//
// Both read an allow list from the project's settings. Every entry needs a reason:
//   "guards": { "allow": [ { "guard": "config", "path": "hooks/**", "reason": "maintaining the hooks" },
//                          { "guard": "destructive", "command": "^git reset --hard origin/main$", "reason": "..." } ],
//               "protected_paths": ["config/strict.json"], "temp_dirs": ["scratch"],
//               "config_protection": true, "destructive": true }
//
// This is best-effort text matching, not a security boundary. CI stays the real gate.
// The idea of protecting lint config (and its ignore files) from edits while allowing first-time creation
// comes from ECC's config-protection hook. Asking before destructive commands, with exceptions for scratch
// folders, comes from gstack's careful check. Both are MIT; see THIRD_PARTY_NOTICES.md.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HARNESS_ROOT, configDir, expand } from './lib.mjs';

// File kinds

const LINT = [
  /^\.eslintrc(\.[\w-]+)*(\.(js|cjs|mjs|ts|json|jsonc|ya?ml))?$/i, /^eslint\.config(\.[\w-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.?biome\.jsonc?$/i, /^\.?ruff\.toml$/i, /^\.flake8$/i, /^\.?pylintrc$/i, /^\.shellcheckrc$/i,
  /^\.stylelintrc(\.[\w-]+)*$/i, /^stylelint\.config(\.[\w-]+)*\.(js|mjs|cjs|ts)$/i, /^\.markdownlint(-cli2)?(\.[\w-]+)*$/i,
  /^\.golangci\.ya?ml$/i, /^\.rubocop\.yml$/i, /^clippy\.toml$/i, /^\.design-lint\.json$/i,
];
const IGNORE = [/^\.(eslint|prettier|stylelint|markdownlint)ignore$/i];
const TYPECHECK = [/^tsconfig(\.[\w-]+)*\.json$/i, /^jsconfig\.json$/i, /^\.?mypy\.ini$/i, /^pyrightconfig\.json$/i];
const TEST = [
  /^pytest\.ini$/i, /^conftest\.py$/i, /^\.mocharc(\.[\w-]+)*$/i,
  /^(jest|vitest|playwright|karma|ava)\.config(\.[\w-]+)*\.(js|mjs|cjs|ts|mts|cts|json)$/i,
];
const MIXED = [/^package\.json$/i, /^pyproject\.toml$/i, /^setup\.cfg$/i, /^tox\.ini$/i];
const CI = [/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i, /(^|\/)\.gitlab-ci\.ya?ml$/i, /(^|\/)\.circleci\/config\.ya?ml$/i,
  /(^|\/)\.pre-commit-config\.ya?ml$/i, /(^|\/)lefthook\.ya?ml$/i, /(^|\/)\.husky\/[^/]+$/i];
// Files that enforce the checks themselves: any change to an existing one needs an allow entry
const GUARD_SUFFIXES = ['hooks/ship-gate.mjs', 'hooks/guards.mjs', 'hooks/done-check.mjs', 'hooks/lib.mjs',
  'scripts/check-clean.sh', 'skills/designer/scripts/design-gate.mjs', 'skills/designer/scripts/design-lint.mjs', '.agent-harness.json'];
// Folders whose recursive delete removes CI config
const CI_DIRS = ['.github', '.github/workflows', '.circleci', '.husky'];

const real = p => { try { return realpathSync(p); } catch { return path.resolve(p); } };

export function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}${glob.endsWith('/') ? '.*' : ''}$`);
}

// Where a path sits: its path relative to the repo (or absolute when outside one)
function relOf(file, project) {
  const abs = path.resolve(file);
  if (project) {
    const rel = path.relative(real(project.top), real(abs));
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return abs;
}

// The kind of a file: lint, ignore, typecheck, test, mixed, ci, guard, or null
export function kindOf(file, project, settings) {
  const abs = path.resolve(file);
  const rel = relOf(abs, project);
  const base = path.basename(abs);
  const guards = settings?.guards || {};
  const harness = real(HARNESS_ROOT) + path.sep;
  const realAbs = real(abs);
  if (realAbs.startsWith(harness) && GUARD_SUFFIXES.some(s => realAbs.endsWith(path.sep + s.split('/').join(path.sep)))) return 'guard';
  if (GUARD_SUFFIXES.some(s => rel === s || rel.endsWith('/' + s))) return 'guard';
  const cfg = real(configDir()) + path.sep;
  if (realAbs.startsWith(cfg) && /\.(json|txt)$/.test(base)) return 'guard';
  for (const glob of guards.protected_paths || []) if (globToRe(glob).test(rel)) return 'guard';
  if (rel.split('/').includes('node_modules')) return null;
  if (CI.some(re => re.test(rel))) return 'ci';
  if (IGNORE.some(re => re.test(base))) return 'ignore';
  if (LINT.some(re => re.test(base))) return 'lint';
  if (TYPECHECK.some(re => re.test(base))) return 'typecheck';
  if (TEST.some(re => re.test(base))) return 'test';
  if (MIXED.some(re => re.test(base))) return 'mixed';
  return null;
}

// Markers. "loosen" markers appearing, or "strict" markers disappearing, means the change weakens a check.
const STRICT_FLAGS = 'strict|noImplicitAny|strictNullChecks|strictFunctionTypes|strictBindCallApply|strictPropertyInitialization|noImplicitThis|alwaysStrict|noUnusedLocals|noUnusedParameters|noImplicitReturns|noFallthroughCasesInSwitch|noUncheckedIndexedAccess|exactOptionalPropertyTypes|noImplicitOverride|useUnknownInCatchVariables|checkJs';
const COMMON_LOOSEN = [/\|\|\s*true\b/g, /\bexit\s+0\b/g, /--no-verify\b/g, /continue-on-error:\s*true/g, /--pass-?with-?no-?tests\b/gi, /\bset\s+\+e\b/g];
const MARKERS = {
  lint: {
    loosen: [/["']off["']/g, /:\s*\[?\s*0\s*[,\]}\n]/g, /\bignores?\b/gi, /ignorePatterns/g, /extend-ignore/g, /per-file-ignores/g, /\bexclude\b/g, /\bnoqa\b/g, /eslint-disable/g, /\bdisable\s*=/g, /"allow"\s*:/g],
    strict: [/["']error["']/g, /:\s*\[?\s*2\s*[,\]}\n]/g, /\b(extend-)?select\s*=/g, /\bextends\b/g, /recommended/g, /"rules"\s*:/g],
  },
  typecheck: {
    loosen: [new RegExp(`"(${STRICT_FLAGS})"\\s*:\\s*false`, 'g'), /\bignore_errors\s*=\s*true/gi, /\bignore_missing_imports\s*=\s*true/gi, /disable_error_code/g,
      /\b(strict|disallow_\w+|warn_\w+|check_untyped_defs)\s*=\s*false/gi, /"exclude"\s*:/g, /"typeCheckingMode"\s*:\s*"(off|basic)"/g, /"report\w+"\s*:\s*(false|"none")/g],
    strict: [new RegExp(`"(${STRICT_FLAGS})"\\s*:\\s*true`, 'g'), /\bstrict\s*=\s*true/gi, /\bdisallow_\w+\s*=\s*true/gi, /\bwarn_\w+\s*=\s*true/gi, /"typeCheckingMode"\s*:\s*"strict"/g],
  },
  test: {
    loosen: [/--ignore\b/g, /--deselect\b/g, /-p\s+no:/g, /--continue-on-collection-errors/g, /\bxfail\b/gi, /\bskip(if)?\b/gi, /testPathIgnorePatterns/g,
      /-k\s+["']?not\b/g, /filterwarnings\s*=\s*["']?ignore/g, /--no-cov\b/g, /fail_under\s*=\s*0\b/g, /--cov-fail-under[= ]0\b/g, /\bexclude\b/g, /passWithNoTests/g],
    strict: [/--strict-markers/g, /--strict-config/g, /-W\s*error/g, /filterwarnings\s*=\s*["']?error/g, /\btestpaths\b/g, /--cov-fail-under/g, /\bfail_under\b/g, /coverageThreshold/g, /"testMatch"/g],
  },
  ci: {
    loosen: [/\bif:\s*(false|\$\{\{\s*false)/g, /\bSKIP=/g, /#\s*-?\s*run:/g],
    strict: [/^\s*(-\s*)?run:/gm, /^\s*-\s*uses:/gm, /\b(npm|pnpm|yarn|bun)( run)? (test|lint|typecheck|check)\b|\bpytest\b|\bnode --test\b|\bgo test\b|\bcargo (test|clippy)\b|\btsc\b|\bmypy\b|\bruff\b|\beslint\b|\bshellcheck\b|\bgitleaks\b|check-clean/g],
  },
  mixed: {
    loosen: [/"(test|lint|typecheck|type-check|check|ci|verify)[\w:-]*"\s*:\s*"(echo\b[^"]*|true|exit 0[^"]*|[^"]*\|\|\s*true[^"]*|[^"]*--passWithNoTests[^"]*)"/g],
    strict: [/"(test|lint|typecheck|type-check)"\s*:/g],
  },
};
// pyproject.toml, setup.cfg and tox.ini hold tool sections for tests, lint and types
const MIXED_TOOL_FILES = /^(pyproject\.toml|setup\.cfg|tox\.ini)$/i;

const count = (res, text) => res.reduce((n, re) => n + (String(text).match(re)?.length || 0), 0);

// Does replacing `removed` with `added` in a file of this kind weaken a check? Returns a reason or null.
export function weakens(kind, removed, added, base = '') {
  if (kind === 'ignore') {
    const lines = t => String(t).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    const before = new Set(lines(removed));
    const extra = lines(added).filter(l => !before.has(l));
    return extra.length ? `adds ${extra.length} ignore pattern(s), which hides files from the check` : null;
  }
  let sets;
  if (kind === 'mixed' && MIXED_TOOL_FILES.test(base)) sets = ['mixed', 'test', 'lint', 'typecheck'];
  else sets = [kind];
  for (const k of sets) {
    const m = MARKERS[k];
    if (!m) continue;
    const loosen = [...COMMON_LOOSEN, ...m.loosen];
    if (count(loosen, added) > count(loosen, removed)) return `adds a setting that loosens the ${label(k)}`;
    if (count(m.strict, removed) > count(m.strict, added)) return `removes a rule, flag or step from the ${label(k)}`;
  }
  return null;
}

const label = k => ({ lint: 'lint config', typecheck: 'type-check config', test: 'test config', ci: 'CI config', mixed: 'check scripts or tool config' }[k] || 'check config');

// Edits a tool call makes: [{ file, removed, added, deleted, created }]
export function editsOf(input) {
  const t = input.tool_input || {};
  const name = input.tool_name || '';
  const out = [];
  if (name === 'apply_patch' || (typeof t.command === 'string' && t.command.includes('*** Begin Patch'))) return patchEdits(String(t.command || t.patch || ''), input.cwd);
  if (!t.file_path) return out;
  const file = path.resolve(input.cwd || process.cwd(), t.file_path);
  if (name === 'Write' || (t.content !== undefined && t.old_string === undefined && !t.edits)) {
    const exists = existsSync(file);
    const before = exists ? safeRead(file) : '';
    out.push({ file, removed: before, added: String(t.content ?? ''), created: !exists, deleted: exists && !String(t.content ?? '').trim() });
  } else if (Array.isArray(t.edits)) {
    for (const e of t.edits) out.push({ file: e.file_path ? path.resolve(input.cwd || process.cwd(), e.file_path) : file, removed: String(e.old_string ?? ''), added: String(e.new_string ?? '') });
  } else if (t.old_string !== undefined || t.new_string !== undefined) {
    out.push({ file, removed: String(t.old_string ?? ''), added: String(t.new_string ?? ''), created: !existsSync(file) && !t.old_string });
  }
  return out;
}

function safeRead(file) {
  try { return statSync(file).size > 2 * 1024 * 1024 ? '' : readFileSync(file, 'utf8'); } catch { return ''; }
}

// Codex sends file edits as one patch: *** Begin Patch / *** Update File: x / -old / +new / *** End Patch
export function patchEdits(patch, cwd) {
  const out = [];
  let cur = null;
  for (const line of patch.split('\n')) {
    const head = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/);
    if (head) {
      const file = path.resolve(cwd || process.cwd(), head[2].trim());
      cur = { file, removed: '', added: '', created: head[1] === 'Add' && !existsSync(file), deleted: head[1] === 'Delete' };
      if (cur.deleted) cur.removed = safeRead(file);
      out.push(cur);
    } else if (/^\*\*\* Move to: /.test(line) && cur) {
      cur.deleted = true; // moving a config away removes it from where the tool reads it
    } else if (cur && line.startsWith('+')) cur.added += line.slice(1) + '\n';
    else if (cur && line.startsWith('-')) cur.removed += line.slice(1) + '\n';
  }
  return out;
}

// Allow list. Entries without a reason are ignored and reported.
export function allowList(settings, guard) {
  const entries = [];
  const ignored = [];
  (settings?.guards?.allow || []).forEach((e, i) => {
    if (!e || (e.guard && e.guard !== guard)) return;
    if (!e.reason || !String(e.reason).trim()) { ignored.push(`guards.allow[${i}] has no reason, so it is ignored`); return; }
    entries.push(e);
  });
  return { entries, ignored };
}

function allowedPath(rel, settings) {
  const { entries, ignored } = allowList(settings, 'config');
  const hit = entries.find(e => e.path && globToRe(e.path).test(rel));
  return { hit, ignored };
}

// Config protection for file-edit tools. Returns { deny: reason } or null.
export function configGuardEdit(input, project, settings) {
  if (settings?.guards?.config_protection === false) return null;
  for (const e of editsOf(input)) {
    const kind = kindOf(e.file, project, settings);
    if (!kind || e.created) continue;
    let why = null;
    if (e.deleted) why = 'deletes it';
    else if (kind === 'guard') why = 'changes a file that enforces the checks';
    else why = weakens(kind, e.removed, e.added, path.basename(e.file));
    if (!why) continue;
    const rel = relOf(e.file, project);
    const { hit, ignored } = allowedPath(rel, settings);
    if (hit) continue;
    return { deny: denyText(rel, why, ignored) };
  }
  return null;
}

function denyText(rel, why, ignored = []) {
  return `Config protection: this change to ${rel} ${why}. Fix the code so the check passes instead of weakening the check. ` +
    'If the human asked for this change, ask them to add an allow entry with a reason under "guards.allow" in the project settings.' +
    (ignored.length ? ` (${ignored.join('; ')})` : '');
}

// Shell parsing

// Split a command line into simple commands on && || ; | & and newlines, outside quotes. Heredoc bodies are
// skipped, so text inside them is never read as a command.
export function segmentsOf(command) {
  const segs = [];
  let cur = '';
  let q = null;
  const s = String(command);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      const m = s.slice(i).match(/^<<-?\s*(['"]?)([\w.-]+)\1/);
      if (m) {
        cur += m[0];
        i += m[0].length - 1;
        const rest = s.slice(i + 1);
        const nl = rest.indexOf('\n');
        if (nl >= 0) {
          // keep the remainder of this line, skip the body up to the delimiter line
          const lineRest = rest.slice(0, nl);
          const body = rest.slice(nl + 1);
          const endRe = new RegExp(`^\\s*${m[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
          const end = body.search(endRe);
          cur += lineRest;
          if (end < 0) { i = s.length; break; }
          const endLine = body.slice(end).indexOf('\n');
          i = i + 1 + nl + 1 + end + (endLine < 0 ? body.length - end : endLine);
          segs.push(cur); cur = '';
        }
        continue;
      }
    }
    if (c === ';' || c === '\n' || c === '|' || c === '&') {
      if (c === '&' && (s[i - 1] === '>' || s[i + 1] === '>')) { cur += c; continue; } // >&2, &>file
      segs.push(cur); cur = '';
      if ((c === '&' || c === '|') && s[i + 1] === c) i++;
      continue;
    }
    cur += c;
  }
  segs.push(cur);
  return segs.map(x => x.trim()).filter(Boolean);
}

// Words of one simple command, quotes removed. Redirections come out as their own words (">", ">>").
// A word holding $, a backtick or a glob is marked dynamic: its value is not known until the shell runs it.
export function wordsOf(segment) {
  const words = [];
  let w = null;
  let q = null;
  const push = () => { if (w) words.push(w); w = null; };
  const add = (ch, dyn = false) => { w = w || { text: '', dynamic: false, quoted: false }; w.text += ch; if (dyn) w.dynamic = true; };
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (q === "'") { if (c === "'") q = null; else add(c); continue; }
    if (q === '"') {
      if (c === '"') { q = null; continue; }
      if (c === '\\' && i + 1 < segment.length) { add(segment[++i]); continue; }
      add(c, c === '$' || c === '`');
      continue;
    }
    if (c === "'" || c === '"') { q = c; add(''); w.quoted = true; continue; }
    if (c === '\\' && i + 1 < segment.length) { add(segment[++i]); continue; }
    if (/\s/.test(c)) { push(); continue; }
    if (c === '>' || (c === '<' && segment[i + 1] !== '<')) {
      if (w && /^\d+$/.test(w.text) && !w.quoted) w = null; // a file descriptor number such as 2>
      else push();
      let op = c;
      if (segment[i + 1] === '>') op += segment[++i];
      if (segment[i + 1] === '&') { op += '&'; i++; while (/\d|-/.test(segment[i + 1] || '')) op += segment[++i]; }
      words.push({ text: op, op: true });
      continue;
    }
    add(c, c === '$' || c === '`' || c === '*' || c === '?' || c === '[');
  }
  push();
  return words;
}

const WRAPPERS = new Set(['sudo', 'command', 'nohup', 'time', 'exec', 'builtin', 'doas']);

// The command's words after leading VAR=value assignments and wrappers such as sudo and env
function commandWords(words) {
  let i = 0;
  while (i < words.length) {
    const t = words[i].text;
    if (words[i].op) { i++; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) && !words[i].quoted) { i++; continue; }
    if (WRAPPERS.has(t)) { i++; while (words[i] && /^-/.test(words[i].text)) i++; continue; }
    if (t === 'env') { i++; while (words[i] && (/^-/.test(words[i].text) || /^[A-Za-z_]\w*=/.test(words[i].text))) i++; continue; }
    break;
  }
  return words.slice(i);
}

// Each simple command with the folder it runs in. A `cd` carries forward to later commands.
export function commandsOf(command, cwd) {
  const out = [];
  let dir = cwd;
  for (const seg of segmentsOf(command)) {
    const all = wordsOf(seg);
    const words = commandWords(all);
    if (!words.length) continue;
    const name = path.basename(words[0].text);
    if (name === 'cd' && words[1] && !words[1].dynamic) { dir = path.resolve(dir, expand(words[1].text)); continue; }
    if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
      const c = words.findIndex(x => x.text === '-c' || /^-[a-z]*c$/.test(x.text));
      if (c > 0 && words[c + 1]) { out.push(...commandsOf(words[c + 1].text, dir)); continue; }
    }
    if (name === 'eval' && words.length > 1) { out.push(...commandsOf(words.slice(1).map(x => x.text).join(' '), dir)); continue; }
    out.push({ words, all, raw: seg, dir });
  }
  return out;
}

// git subcommand and its arguments, skipping global options; also the folder from -C
function gitParts(words, dir) {
  let i = 1;
  let d = dir;
  while (i < words.length) {
    const t = words[i].text;
    if (t === '-C' && words[i + 1]) { d = path.resolve(d, expand(words[i + 1].text)); i += 2; continue; }
    if (t === '-c' || t === '--git-dir' || t === '--work-tree' || t === '--namespace') { i += 2; continue; }
    if (t.startsWith('-')) { i++; continue; }
    break;
  }
  return { sub: words[i]?.text || '', args: words.slice(i + 1).map(w => w.text), dir: d };
}

const shortFlags = (args, letter) => args.some(a => /^-[a-zA-Z]+$/.test(a) && a.includes(letter));

// Temp folders: the system temp dirs, the session scratchpad, and build or cache folders inside the repo
const TEMP_NAMES = new Set(['node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache',
  'coverage', 'htmlcov', '.nyc_output', 'tmp', '.tmp', 'temp', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox',
  'target', '.venv', 'venv', '.eggs', '.gradle', '.angular']);
const SYSTEM_TOP = new Set(['/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/opt', '/proc', '/root', '/sbin', '/srv', '/sys', '/usr', '/var',
  '/Applications', '/Library', '/System', '/Users', '/Volumes', '/private']);

function tempRoots(input) {
  const roots = new Set(['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp']);
  for (const p of [os.tmpdir(), input?.scratchpad_dir].filter(Boolean)) { roots.add(path.resolve(p)); roots.add(real(p)); }
  return [...roots];
}

const inside = (child, parent) => { const r = path.relative(parent, child); return r && !r.startsWith('..') && !path.isAbsolute(r); };

// Is a recursive delete of this word safe, dangerous enough to ask, or catastrophic?
export function rmVerdict(word, dir, project, settings, input) {
  if (word.dynamic && /[$`]/.test(word.text)) return { level: 'ask', why: `deletes a path built at run time (${word.text})` };
  let text = expand(word.text);
  if (word.dynamic) text = text.replace(/\/?[^/]*[*?[].*$/, '') || '.'; // a glob is weighed by its fixed prefix
  const abs = path.resolve(dir, text);
  const home = path.resolve(os.homedir());
  if (SYSTEM_TOP.has(abs) || abs === home || abs === path.dirname(home) || (path.dirname(abs) === '/' && !tempRoots(input).includes(abs))) {
    return { level: 'deny', why: `recursively deletes ${abs === home ? 'the home folder' : abs}` };
  }
  if (inside(home, abs)) return { level: 'deny', why: `recursively deletes a folder that holds the home folder (${abs})` };
  // Inside the repo, only its build and cache folders are scratch, even when the repo itself sits in /tmp
  if (project) {
    const top = real(project.top);
    const target = path.join(real(path.dirname(abs)), path.basename(abs));
    const rel = path.relative(top, target);
    if (target === top) return { level: 'ask', why: 'recursively deletes the whole repository' };
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      const extra = new Set(settings?.guards?.temp_dirs || []);
      const parts = rel.split(path.sep);
      if (parts.some(p => TEMP_NAMES.has(p) || extra.has(p)) || [...extra].some(t => rel === t || rel.startsWith(t + '/'))) return null;
      return { level: 'ask', why: `recursively deletes ${word.text}, which is not one of the repo's build or temp folders` };
    }
  }
  if (tempRoots(input).some(r => inside(abs, r))) return null;
  return { level: 'ask', why: `recursively deletes ${word.text}, which is outside the repo and the temp folders` };
}

// Destructive verdicts for one simple command: [{ level: 'ask'|'deny', why }]
function destructiveOf(cmd, project, settings, input) {
  const { words, raw, dir } = cmd;
  const name = path.basename(words[0].text);
  const args = words.slice(1).map(w => w.text);
  const out = [];
  if (name === 'git') {
    const g = gitParts(words, dir);
    if (g.sub === 'push' && (g.args.some(a => /^--force(-with-lease|-if-includes)?(=|$)/.test(a) || a === '--mirror') || shortFlags(g.args, 'f') || g.args.some(a => /^\+/.test(a)))) {
      out.push({ level: 'ask', why: 'force-pushes, which can overwrite commits on the remote' });
    }
    if (g.sub === 'reset' && g.args.includes('--hard')) out.push({ level: 'ask', why: 'runs git reset --hard, which throws away uncommitted work' });
    if (g.sub === 'clean' && (shortFlags(g.args, 'f') || g.args.includes('--force')) && !shortFlags(g.args, 'n') && !g.args.includes('--dry-run')) {
      out.push({ level: 'ask', why: 'runs git clean -f, which deletes untracked files for good' });
    }
    if (g.sub === 'branch' && (g.args.includes('-D') || shortFlags(g.args.filter(a => a !== '-D'), 'D') || (g.args.some(a => a === '--delete' || shortFlags([a], 'd')) && g.args.some(a => a === '--force' || shortFlags([a], 'f'))))) {
      out.push({ level: 'ask', why: 'force-deletes a branch, which can lose unmerged commits' });
    }
  }
  if (name === 'rm') {
    const flags = args.filter(a => /^-/.test(a) && a !== '--');
    const recursive = flags.some(f => f === '--recursive' || (/^-[a-zA-Z]+$/.test(f) && /[rR]/.test(f)));
    if (recursive) {
      const end = words.findIndex(w => w.text === '--');
      const targets = words.slice(1).filter((w, i) => !w.op && (end > 0 && i + 1 > end ? true : !/^-/.test(w.text)) && w.text !== '--');
      for (const t of targets) { const v = rmVerdict(t, dir, project, settings, input); if (v) out.push(v); }
    }
  }
  if (/\b(drop\s+(table|database|schema)|truncate\s+table)\b/i.test(raw) || name === 'dropdb' ||
      /\bprisma\s+migrate\s+reset\b/.test(raw) || /\b(rails|rake)\s+db:(drop|reset)\b/.test(raw)) {
    out.push({ level: 'ask', why: 'drops or empties database tables' });
  }
  return out;
}

// Paths a simple command writes to or deletes: [{ path, how }] where how is 'delete' or 'write'
function writesOf(cmd) {
  const { words, all, dir } = cmd;
  const name = path.basename(words[0].text);
  const plain = words.slice(1).filter(w => !w.op && !/^-/.test(w.text));
  const out = [];
  const at = p => path.resolve(dir, expand(p));
  for (let i = 0; i < all.length; i++) {
    if (all[i].op && /^>>?$|^&>>?$/.test(all[i].text) && all[i + 1] && !all[i + 1].op) out.push({ path: at(all[i + 1].text), how: 'write' });
  }
  if (['rm', 'unlink', 'shred'].includes(name)) plain.forEach(w => out.push({ path: at(w.text), how: 'delete' }));
  if (name === 'truncate') plain.forEach(w => out.push({ path: at(w.text), how: 'delete' }));
  if (name === 'git') {
    const g = gitParts(words, dir);
    if (g.sub === 'rm') g.args.filter(a => !/^-/.test(a)).forEach(a => out.push({ path: path.resolve(g.dir, a), how: 'delete' }));
    if (g.sub === 'mv' && g.args.filter(a => !/^-/.test(a)).length >= 2) out.push({ path: path.resolve(g.dir, g.args.filter(a => !/^-/.test(a))[0]), how: 'delete' });
  }
  if (name === 'mv' && plain.length >= 2) {
    plain.slice(0, -1).forEach(w => out.push({ path: at(w.text), how: 'delete' }));
    out.push({ path: at(plain[plain.length - 1].text), how: 'write' });
  }
  if (name === 'cp' && plain.length >= 2) out.push({ path: at(plain[plain.length - 1].text), how: 'write' });
  if (name === 'tee') plain.forEach(w => out.push({ path: at(w.text), how: 'write' }));
  if ((name === 'sed' || name === 'perl') && words.some(w => /^-[a-zA-Z]*i/.test(w.text) || w.text.startsWith('--in-place'))) {
    plain.slice(name === 'sed' ? 1 : 1).forEach(w => out.push({ path: at(w.text), how: 'write' }));
  }
  if (name === 'chmod') plain.slice(1).forEach(w => out.push({ path: at(w.text), how: 'write' }));
  return out;
}

// Config protection for shell commands. Returns { deny: reason } or null.
export function configGuardShell(command, cwd, project, settings) {
  if (settings?.guards?.config_protection === false) return null;
  for (const cmd of commandsOf(command, cwd)) {
    const name = path.basename(cmd.words[0].text);
    if (name === 'git') {
      const g = gitParts(cmd.words, cmd.dir);
      if ((g.sub === 'commit' && (g.args.includes('--no-verify') || shortFlags(g.args, 'n'))) || (g.sub === 'push' && g.args.includes('--no-verify'))) {
        if (!allowedCommand(cmd.raw, settings, 'config').hit) {
          return { deny: `Config protection: \`git ${g.sub} --no-verify\` skips the repo's own hooks. Run the hooks and fix what they report. If the human asked for this, ask them to add an allow entry with a reason under "guards.allow".` };
        }
      }
    }
    for (const w of writesOf(cmd)) {
      const rel = relOf(w.path, project);
      const isCiDir = project && CI_DIRS.includes(rel);
      const kind = isCiDir ? 'ci' : kindOf(w.path, project, settings);
      if (!kind) continue;
      if (w.how === 'write' && (kind === 'mixed' || !existsSync(w.path))) continue; // cannot tell from the shell, or nothing to weaken yet
      if (allowedPath(rel, settings).hit || allowedCommand(cmd.raw, settings, 'config').hit) continue;
      const why = w.how === 'delete' ? 'deletes it' : 'overwrites it from the shell, where the change cannot be checked. Use the Edit or Write tool instead';
      return { deny: denyText(rel, why, allowList(settings, 'config').ignored) };
    }
  }
  return null;
}

function allowedCommand(raw, settings, guard) {
  const { entries, ignored } = allowList(settings, guard);
  const hit = entries.find(e => {
    if (!e.command) return false;
    try { return new RegExp(e.command).test(raw.trim()); } catch { return false; }
  });
  return { hit, ignored };
}

// Destructive guard for shell commands. Returns { deny } or { ask } or null.
export function destructiveGuard(command, cwd, project, settings, input = {}) {
  if (settings?.guards?.destructive === false) return null;
  const asks = [];
  for (const cmd of commandsOf(command, cwd)) {
    const verdicts = destructiveOf(cmd, project, settings, input);
    if (!verdicts.length) continue;
    const deny = verdicts.find(v => v.level === 'deny');
    if (deny) return { deny: `Blocked: this command ${deny.why}. If the human really wants this, they run it themselves.` };
    if (allowedCommand(cmd.raw, settings, 'destructive').hit) continue;
    asks.push(...verdicts.map(v => v.why));
  }
  if (!asks.length) return null;
  const { ignored } = allowList(settings, 'destructive');
  return { ask: `Destructive command: it ${[...new Set(asks)].join('; ')}. Approve only if the human asked for exactly this.` + (ignored.length ? ` (${ignored.join('; ')})` : '') };
}
