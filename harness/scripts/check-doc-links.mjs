#!/usr/bin/env node
// Checks that the pointers in the repo's Markdown files are true. Read-only, no dependencies.
//
// For every tracked *.md file (vendored harness docs under .claude/ and harness/ are skipped
// unless --all is given) it lists:
//   (a) relative paths in backticks or Markdown links that do not exist
//   (b) path#heading links whose heading does not exist in the target file
//   (c) decision and scenario ids (D12, A7, F52, P11, C8, S13 ...) mentioned but defined nowhere
//       (an id is defined when it is the first cell of a table row in some Markdown file)
//   (d) commands that name a script, or an npm script, that does not exist
//   (e) commit ids in backticks that are not in the repository
// It prints "file:line: problem" and exits 1 when it finds any.
//
// Usage: node harness/scripts/check-doc-links.mjs [--all] [file.md ...]

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';

// Allow list: false alarms. Exact backtick or link text, an id, or a "file:text" pair.
const ALLOW = new Set([
  // Content types and other slash-words that are not paths
  'application/json', 'text/csv', 'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'multipart/form-data', 'text/plain', 'application/octet-stream', 'text/html',
  // Paths that live in the upstream harness repo or are created at run time
  'ATTEMPTS.md', 'PROMPT_SCARS.md', 'FACTS.md',
  // Image names, scanner rule sets, IANA zone names, build output, priority labels
  'grafana/k6', 'postgres:17-alpine', 'semgrep/semgrep', 'p/default', 'p/nodejs', 'p/typescript', 'p/javascript',
  'America/Toronto', 'america/toronto', 'US/Eastern', 'Asia/Calcutta', 'Asia/KOLKATA', 'Asia/Kolkata',
  'dist/setup-database.js', 'dist/server.js', '.git/index.lock', '.test.mjs', 'P0', 'P0s', 'P1s',
  // Folders named relative to src/ in the README's repository map
  'README.md:db/', 'README.md:http/', 'README.md:shared/', 'README.md:modules/',
  // An image digest, not a commit
  'f9cf3e1f0066',
  // A file-name pattern
  'migrations/NNNN_lower_case_name.sql',
  // A file the API serves, not a file in the repo
  'attendees.csv',
  // A folder that was moved out of the repository (named in the review log as history)
  'HARNESS.md:web/',
]);
// build/<name> is a builder's branch, not a folder
const ALLOW_PREFIX = ['/', 'http:', 'https:', 'mailto:', 'node:', '~', '$', '.env', 'build/'];

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
process.chdir(root);

const args = process.argv.slice(2);
const all = args.includes('--all');
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const trackedSet = new Set(tracked);
const basenames = new Set(tracked.map((f) => basename(f)));
const allMd = tracked.filter((f) => f.endsWith('.md'));
// AGENTS.md and CLAUDE.md are the harness's own rules, copied in verbatim; their paths point into the harness repo.
const vendored = (f) => f.startsWith('.claude/') || f.startsWith('harness/') || f === 'AGENTS.md' || f === 'CLAUDE.md';
const files = args.filter((a) => !a.startsWith('--'));
const toCheck = files.length ? files : allMd.filter((f) => all || !vendored(f));

const pkgScripts = new Set(Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).scripts ?? {}));

// GitHub heading anchors per file
const anchorCache = new Map();
function anchors(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const set = new Set();
  const seen = new Map();
  let fence = false;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    let slug = m[1].toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    set.add(n ? `${slug}-${n}` : slug);
  }
  anchorCache.set(file, set);
  return set;
}

// Ids defined anywhere: first cell of a table row
const ID_RE = /(?<![\w-])([A-Z]{1,2})(\d{1,3})([a-z]?)\b/g;
const defined = new Set();
const prefixes = new Set();
for (const f of allMd) {
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    const m = /^\|\s*\**([A-Z]{1,2}\d{1,3}[a-z]?)\**\s*\|/.exec(line);
    if (m) {
      defined.add(m[1]);
      prefixes.add(m[1].replace(/\d.*$/, ''));
    }
  }
}

function pathExists(p, from) {
  const clean = p.replace(/\/+$/, '');
  if (!clean) return true;
  for (const base of ['', dirname(from)]) {
    const full = normalize(join(base, clean));
    if (trackedSet.has(full)) return true;
    if (tracked.some((t) => t.startsWith(full + '/'))) return true;
    if (existsSync(full)) return true;
  }
  // A bare file name: accept it if a tracked file has that name
  if (!clean.includes('/') && basenames.has(clean)) return true;
  return false;
}

const PATH_EXT = /\.(md|mjs|js|ts|sh|json|ya?ml|sql|toml|txt|csv)$/;
function looksLikePath(s) {
  if (ALLOW.has(s) || ALLOW_PREFIX.some((p) => s.startsWith(p))) return false;
  if (/[\s<>*{}|`'"=,;()[\]]/.test(s) || s.includes('://') || s.includes('...')) return false;
  if (/^[A-Z]+ \//.test(s)) return false;
  if (s.includes('/')) return /^[\w.@-]+(\/[\w.@-]*)+$/.test(s) && !/^\d/.test(s);
  return PATH_EXT.test(s) && /^[\w.-]+$/.test(s);
}

const problems = [];
const report = (file, line, msg) => problems.push(`${file}:${line}: ${msg}`);

const hexMentions = [];
for (const file of toCheck) {
  if (!existsSync(file)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  let fence = false;
  lines.forEach((line, i) => {
    const ln = i + 1;
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }

    if (fence) {
      // (d) commands in code blocks
      for (const m of line.matchAll(/npm run ([\w:-]+)/g)) if (!pkgScripts.has(m[1])) report(file, ln, `npm script "${m[1]}" does not exist`);
      for (const m of line.matchAll(/(?:^|\s)((?:\.\/)?[\w.-]+(?:\/[\w.-]+)+\.(?:sh|mjs|js|ts|toml|yaml|yml))\b/g)) {
        if (!ALLOW.has(m[1]) && !pathExists(m[1], file)) report(file, ln, `command names a missing file: ${m[1]}`);
      }
      return;
    }

    // (a)(b) Markdown links
    for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:)/.test(target) || ALLOW.has(target)) continue;
      const [p, hash] = target.split('#');
      const tfile = p ? normalize(join(dirname(file), p)) : file;
      if (p && !pathExists(p, file)) { report(file, ln, `link to missing path: ${target}`); continue; }
      if (hash && tfile.endsWith('.md') && existsSync(tfile) && statSync(tfile).isFile() && !anchors(tfile).has(hash.toLowerCase())) {
        report(file, ln, `link to missing heading: ${target}`);
      }
    }

    // (a)(d)(e) Backticks
    const noLinks = line.replace(/\[[^\]]*\]\([^)]*\)/g, '');
    for (const m of noLinks.matchAll(/`([^`]+)`/g)) {
      const s = m[1].trim();
      if (ALLOW.has(`${file}:${s}`)) continue;
      const npm = /^npm run ([\w:-]+)/.exec(s);
      if (npm && !pkgScripts.has(npm[1])) report(file, ln, `npm script "${npm[1]}" does not exist`);
      if (/\s/.test(s)) {
        // A command: check the script it names
        const cmd = /^(?:[A-Z_]+=\S+\s+)*(?:node|bash|sh|uvx \S+ --config-file)?\s*((?:\.\/)?[\w.-]+(?:\/[\w.-]+)+\.(?:sh|mjs|js|toml))\b/.exec(s);
        if (cmd && !ALLOW.has(cmd[1]) && !pathExists(cmd[1], file)) report(file, ln, `command names a missing file: ${cmd[1]}`);
        continue;
      }
      if (/^[0-9a-f]{7,40}$/.test(s) && /[a-f]/.test(s) && /\d/.test(s)) { if (!ALLOW.has(s)) hexMentions.push([file, ln, s]); continue; }
      if (looksLikePath(s) && !pathExists(s, file)) report(file, ln, `missing path: ${s}`);
    }

    // (c) Ids, outside backticks and URLs
    if (file === 'SPEC.md') return;
    const text = line.replace(/`[^`]*`/g, '').replace(/https?:\/\/\S+/g, '');
    for (const m of text.matchAll(ID_RE)) {
      const id = m[0];
      if (!prefixes.has(m[1]) || defined.has(id) || ALLOW.has(id) || ALLOW.has(`${file}:${id}`)) continue;
      report(file, ln, `id ${id} is defined nowhere`);
    }
  });
}

// (e) commit ids
if (hexMentions.length) {
  const out = execFileSync('git', ['cat-file', '--batch-check'], {
    input: hexMentions.map((h) => `${h[2]}^{commit}`).join('\n') + '\n',
    encoding: 'utf8',
  }).trim().split('\n');
  out.forEach((o, i) => {
    if (/missing|ambiguous/.test(o)) report(hexMentions[i][0], hexMentions[i][1], `commit ${hexMentions[i][2]} not found`);
  });
}

for (const p of problems) console.log(p);
console.log(`${problems.length} problem(s) in ${toCheck.length} file(s)`);
process.exit(problems.length ? 1 : 0);
