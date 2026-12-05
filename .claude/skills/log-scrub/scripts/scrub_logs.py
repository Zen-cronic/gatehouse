#!/usr/bin/env python3
"""Export Claude Code and Codex session transcripts as Markdown and scrub them before sharing.

    python3 -I scrub_logs.py list   [--project DIR] [--tool claude|codex|all]
    python3 -I scrub_logs.py export [--project DIR] [--tool claude|codex|all] [--session ID|latest|all]
                                    --out DIR [--include-subagents] [--no-tool-detail] [--result-lines N]
                                    [--terms FILE] [--keep-email ADDR]...
    python3 -I scrub_logs.py scrub  FILE... --out DIR [--terms FILE] [--keep-email ADDR]...
    python3 -I scrub_logs.py audit  FILE_OR_DIR... [--terms FILE]

Method: audit (count what would leak), rewrite (replace each hit with a readable placeholder),
re-sweep (audit the output again; it must come back clean). `export` and `scrub` do all three and
exit 1 if the re-sweep still finds anything.

Output is Markdown only: user and assistant text, each tool call with its input (commands, file paths)
and the first lines of its result. Everything else in a transcript is left out: attachments (loaded
instruction files such as a global CLAUDE.md, skill and tool listings, environment snapshots), prompt
snapshots, API request records, thinking, and <system-reminder> blocks. A tool result is omitted when
its call touched a home path outside the project or went to a connector (MCP tool), which can return
mail, calendar or document contents. Transcripts are never copied raw; `--format jsonl`
(export) and `scrub` of a .jsonl file write raw records only with --unsafe-raw, and even then only the
user, assistant and response records, with reminder blocks removed.

`--include-subagents` (Claude Code) also renders each sub-agent transcript of an exported session
(<session>/subagents/agent-*.jsonl) next to its parent, named after the agent's description.

Replaced: API keys and tokens (sk-, Slack xox, GitHub, AWS, Google, Stripe, JWT, Bearer, private key
blocks, key=value secrets), the values of secret-looking environment variables set in this shell,
values from .env files in the project, email addresses, absolute home paths (made into ~), and the
terms of the private term list (~/.config/agent-harness/private-terms.txt by default, the same file
check-clean.sh reads; AGENT_HARNESS_TERMS or --terms to point elsewhere) when present. A loaded
instruction file that is still in the output is reported by the re-sweep as "instructions block".
Reports counts per category, never the matched text. Standard library only.

Sources: Claude Code keeps sessions in ~/.claude/projects/<encoded project path>/<id>.jsonl (with a
<id>/ sidecar folder: subagents/ for sub-agent transcripts, tool-results/ for large tool output). Codex
keeps them in ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl and ~/.codex/archived_sessions/.
"""

import argparse
import getpass
import json
import os
import re
import sys
from pathlib import Path

HOME = Path.home()
DEFAULT_TERMS = HOME / ".config" / "agent-harness" / "private-terms.txt"

SECRET_PATTERNS = [
    ("private key block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S)),
    ("bearer token", re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{12,}")),
    ("api key", re.compile(r"\b(?:sk|pk|rk)-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}")),
    ("stripe key", re.compile(r"\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}")),
    ("github token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}")),
    ("slack token", re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}")),
    ("aws key id", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("google api key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}")),
    ("key=value secret", re.compile(r"(?i)\b([A-Z0-9_]*(?:api[_-]?key|secret|password|passwd|token|auth)[A-Z0-9_]*)(\s*[:=]\s*)(\"?)([^\s\"',;]{6,})")),
]
EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b")
SECRET_ENV_NAME = re.compile(r"(?i)(key|token|secret|password|passwd|auth|credential|dsn|webhook|private)")
# Blocks the tools inject into a conversation: reminders, loaded instruction files, environment context
INJECTED = re.compile(r"<(system-reminder|user_instructions|environment_context|user-prompt-submit-hook)>.*?</\1>", re.S)
INSTRUCTIONS = re.compile(r"(?i)contents of [^\n]*(?:CLAUDE|AGENTS)\.md|private global instructions|"
                          r"codebase and user instructions are shown below|# AGENTS\.md instructions for")


def encoded(path):
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def load_terms(path):
    terms, allows = [], []
    if not path or not Path(path).is_file():
        return terms, allows
    for line in Path(path).read_text().splitlines():
        line = line.rstrip("\r")
        if not line.strip() or line.startswith("#"):
            continue
        if line.startswith("!"):
            allows.append(re.compile(line[1:], re.I))
        elif line.startswith("w:"):
            terms.append(re.compile(r"(?<![A-Za-z0-9_])" + re.escape(line[2:]) + r"(?![A-Za-z0-9_])", re.I))
        elif line.startswith("re:"):
            terms.append(re.compile(line[3:], re.I))
        else:
            terms.append(re.compile(re.escape(line), re.I))
    return terms, allows


def env_values(project):
    """Secret-looking values from this shell's environment and the project's .env files."""
    values = set()
    for name, value in os.environ.items():
        if SECRET_ENV_NAME.search(name) and len(value) >= 8:
            values.add(value)
    for env_file in list(Path(project).glob(".env")) + list(Path(project).glob(".env.*")):
        if env_file.name.endswith(".example"):
            continue
        try:
            for line in env_file.read_text(errors="replace").splitlines():
                if "=" in line and not line.lstrip().startswith("#"):
                    value = line.split("=", 1)[1].strip().strip("'\"")
                    if len(value) >= 8:
                        values.add(value)
        except OSError:
            pass
    return sorted(values, key=len, reverse=True)


class Scrubber:
    def __init__(self, project, terms_path, keep_emails):
        self.terms, self.allows = load_terms(terms_path)
        self.env = env_values(project)
        self.keep = {e.lower() for e in keep_emails}
        user = getpass.getuser()
        self.home_patterns = [re.compile(re.escape(str(HOME))), re.compile(rf"/(?:Users|home)/{re.escape(user)}\b"),
                              re.compile(r"/(?:Users|home)/(?!you\b|me\b|user\b|runner\b)[A-Za-z0-9_][A-Za-z0-9_.-]*")]
        self.user = user
        self.counts = {}

    def bump(self, label, n=1):
        if n:
            self.counts[label] = self.counts.get(label, 0) + n

    def scrub(self, text):
        for label, pattern in SECRET_PATTERNS:
            if label == "key=value secret":
                text, n = pattern.subn(lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}[redacted]", text)
            else:
                text, n = pattern.subn(f"[redacted {label}]", text)
            self.bump(label, n)
        for value in self.env:
            n = text.count(value)
            if n:
                text = text.replace(value, "[redacted env value]")
                self.bump("env value", n)
        replaced = []

        def email(m):
            if m.group(0).lower() in self.keep:
                return m.group(0)
            replaced.append(1)
            return "[email]"
        text = EMAIL.sub(email, text)
        self.bump("email", len(replaced))
        for pattern in self.home_patterns:
            text, n = pattern.subn("~", text)
            self.bump("home path", n)
        for pattern in self.terms:
            def repl(m):
                if any(a.fullmatch(m.group(0)) or a.search(m.group(0)) for a in self.allows):
                    return m.group(0)
                return "[private]"
            text, n = pattern.subn(repl, text)
            self.bump("private term", n)
        return text

    def audit(self, text):
        found = {}
        for label, pattern in SECRET_PATTERNS:
            hits = [m.group(0) for m in pattern.finditer(text) if "[redacted" not in m.group(0)]
            hits = [h for h in hits if not h.endswith("[redacted]")]
            if hits:
                found[label] = len(hits)
        n = sum(1 for v in self.env if v in text)
        if n:
            found["env value"] = n
        n = sum(1 for m in EMAIL.finditer(text) if m.group(0).lower() not in self.keep)
        if n:
            found["email"] = n
        n = sum(len(p.findall(text)) for p in self.home_patterns)
        if n:
            found["home path"] = n
        n = 0
        for pattern in self.terms:
            n += sum(1 for m in pattern.finditer(text) if not any(a.search(m.group(0)) for a in self.allows))
        if n:
            found["private term"] = n
        n = len(INSTRUCTIONS.findall(text))
        if n:
            found["instructions block"] = n
        return found


def claude_sessions(project):
    folder = HOME / ".claude" / "projects" / encoded(Path(project).resolve())
    return sorted(folder.glob("*.jsonl"), key=lambda p: p.stat().st_mtime) if folder.is_dir() else []


def codex_sessions(project):
    want = str(Path(project).resolve())
    found = []
    for base in (HOME / ".codex" / "sessions", HOME / ".codex" / "archived_sessions"):
        if not base.is_dir():
            continue
        for f in base.rglob("*.jsonl"):
            try:
                with f.open(errors="replace") as handle:
                    first = json.loads(handle.readline() or "{}")
            except (OSError, ValueError):
                continue
            cwd = (first.get("payload") or {}).get("cwd") or ""
            if cwd == want or cwd.startswith(want + "/"):
                found.append(f)
    return sorted(found, key=lambda p: p.stat().st_mtime)


def clean_text(text):
    """Drop injected blocks; a part that still carries a loaded instruction file is dropped whole."""
    text = INJECTED.sub("", str(text or ""))
    if INSTRUCTIONS.search(text):
        return "(instructions block omitted)"
    return text.strip()


def fence(text, lang=""):
    ticks = max([3] + [len(m) + 1 for m in re.findall(r"`{3,}", text)])
    return f"{'`' * ticks}{lang}\n{text.rstrip()}\n{'`' * ticks}"


def first_lines(text, n, width=300):
    """The first n lines, each cut at `width` characters, with a note of what was left out."""
    lines = str(text).rstrip().split("\n")
    kept = [l if len(l) <= width else l[:width] + f" ... ({len(l) - width} more characters)" for l in lines[:n]]
    if len(lines) > n:
        kept.append(f"... ({len(lines) - n} more lines)")
    return "\n".join(kept)


HOME_PATH = re.compile(r"(?:^|[\s'\"=:(`])((?:~|\$\{?HOME\}?|" + re.escape(str(HOME)) +
                       r"|/(?:Users|home)/[A-Za-z0-9_][A-Za-z0-9_.-]*)(?:/[^\s'\"`;|&)<>]*)?)")


def strings_in(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from strings_in(v)
    elif isinstance(value, list):
        for v in value:
            yield from strings_in(v)


def leaves_project(tool_input, project):
    """True when a tool call names a home path outside the project (global config, other repos)."""
    root = str(Path(project).resolve())
    for text in strings_in(tool_input):
        for m in HOME_PATH.finditer(text):
            p = m.group(1)
            full = re.sub(r"^(?:~|\$\{?HOME\}?)", lambda _: str(HOME), p)
            full = full.rstrip("/.,")
            if not (full == root or full.startswith(root + "/")):
                return True
    return False


OMITTED = "Result: (omitted: the call touched files outside the project, or was a connector (MCP) call)"


def short_json(value, n):
    return first_lines(json.dumps(value, indent=1, ensure_ascii=False, default=str), n)


def render_call(name, args, lines):
    """One tool call: its name, then the input that says what it did."""
    if not isinstance(args, dict):
        return f"**Tool: {name}**\n\n" + fence(first_lines(str(args), lines * 2))
    head = f"**Tool: {name}**"
    if args.get("description") and name not in ("Agent", "Task"):
        head += f": {args['description']}"
    cmd = args.get("command") if "command" in args else args.get("cmd")
    if isinstance(cmd, list):
        cmd = cmd[-1] if len(cmd) >= 3 and str(cmd[0]).endswith("sh") else " ".join(map(str, cmd))
    if cmd:
        return head + "\n\n" + fence(first_lines(cmd, lines * 2), "sh")
    if name in ("Agent", "Task"):
        return (head + f" ({args.get('subagent_type') or 'default'}): {args.get('description', '')}\n\n" +
                fence(first_lines(args.get("prompt", ""), lines * 2)))
    if "file_path" in args or "path" in args and name in ("Read", "Write", "Edit", "MultiEdit", "NotebookEdit"):
        target = args.get("file_path") or args.get("path")
        extra = ""
        if "content" in args:
            extra = f" ({len(str(args['content']).splitlines())} lines written)"
        elif "old_string" in args:
            extra = f" (replaced {len(str(args['old_string']).splitlines())} lines with {len(str(args.get('new_string', '')).splitlines())})"
        elif "edits" in args:
            extra = f" ({len(args['edits'])} edits)"
        return head + f" `{target}`{extra}"
    for key in ("pattern", "query", "url"):
        if key in args:
            where = f" in `{args['path']}`" if args.get("path") else ""
            return head + f" {key} `{args[key]}`{where}"
    return head + "\n\n" + fence(short_json(args, lines), "json")


def render_result(content, is_error, lines):
    parts = []
    if isinstance(content, str):
        parts.append(content)
    for block in content if isinstance(content, list) else []:
        if isinstance(block, dict) and block.get("type") == "text":
            parts.append(block.get("text", ""))
        elif isinstance(block, dict) and block.get("type") == "image":
            parts.append("(image omitted)")
    text = INJECTED.sub("", "\n".join(parts)).strip()
    if INSTRUCTIONS.search(text):
        text = "(instructions block omitted)"
    label = "Result (error)" if is_error else "Result"
    return f"{label}:\n\n" + fence(first_lines(text, lines)) if text else f"{label}: (empty)"


def claude_parts(rec, detail, lines, project, skip_results):
    content = (rec.get("message") or {}).get("content")
    parts = []
    if isinstance(content, str):
        parts.append(clean_text(content))
    for block in content if isinstance(content, list) else []:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "text":
            parts.append(clean_text(block.get("text", "")))
        elif kind == "tool_use":
            if not detail:
                parts.append(f"(tool call: `{block.get('name')}`)")
                continue
            if leaves_project(block.get("input"), project) or str(block.get("name", "")).startswith("mcp__"):
                skip_results.add(block.get("id"))
            parts.append(render_call(block.get("name"), block.get("input"), lines))
        elif kind == "tool_result":
            if not detail:
                parts.append("(tool result omitted)")
            elif block.get("tool_use_id") in skip_results:
                parts.append(OMITTED)
            else:
                parts.append(render_result(block.get("content"), block.get("is_error"), lines))
        elif kind == "image":
            parts.append("(image omitted)")
    return [p for p in parts if p]


def codex_parts(payload, detail, lines, project, skip_results):
    kind = payload.get("type")
    if kind in ("function_call", "custom_tool_call", "local_shell_call"):
        name = payload.get("name") or kind
        if not detail:
            return [f"(tool call: `{name}`)"]
        args = payload.get("arguments", payload.get("input", payload.get("action")))
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except ValueError:
                pass
        if leaves_project(args, project):
            skip_results.add(payload.get("call_id"))
        return [render_call(name, args, lines)]
    if kind in ("function_call_output", "custom_tool_call_output"):
        if not detail:
            return ["(tool result omitted)"]
        if payload.get("call_id") in skip_results:
            return [OMITTED]
        out = payload.get("output")
        if isinstance(out, dict):
            out = out.get("content") or out.get("output") or json.dumps(out)
        elif isinstance(out, str):
            try:
                parsed = json.loads(out)
                if isinstance(parsed, dict) and "output" in parsed:
                    out = parsed["output"]
            except ValueError:
                pass
        return [render_result(out if isinstance(out, (str, list)) else str(out), False, lines)]
    if kind == "message" and payload.get("role") in ("user", "assistant"):
        content = payload.get("content")
        texts = [content] if isinstance(content, str) else [
            b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") in ("input_text", "output_text", "text")]
        return [t for t in (clean_text(x) for x in texts) if t]
    return []


def to_markdown(path, tool, project, detail=True, lines=20, title=None, sidechain=False):
    """A readable transcript: user and assistant text, and each tool call with its input and result."""
    out = [title or f"# {tool} session {path.stem}", ""]
    skip_results = set()
    last_role = None
    with path.open(errors="replace") as handle:
        for line in handle:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if tool == "claude":
                if rec.get("type") not in ("user", "assistant") or rec.get("isMeta"):
                    continue
                if rec.get("isSidechain") and not sidechain:
                    continue
                role = rec["type"]
                parts = claude_parts(rec, detail, lines, project, skip_results)
                if role == "user" and parts and all(p.startswith("Result") or p.startswith("(tool result") for p in parts):
                    role = "tool"
            else:
                payload = rec.get("payload") or {}
                if rec.get("type") != "response_item":
                    continue
                parts = codex_parts(payload, detail, lines, project, skip_results)
                role = payload.get("role") or ("assistant" if "call" in str(payload.get("type")) and "output" not in str(payload.get("type")) else "tool")
            if not parts:
                continue
            if role != last_role and role != "tool":
                out += [f"## {role}", ""]
                last_role = role
            out += ["\n\n".join(parts), ""]
    return "\n".join(out) + "\n"


def raw_records(path):
    """--unsafe-raw: only conversation records, with injected blocks removed from every string."""
    def strip(value):
        if isinstance(value, str):
            return INJECTED.sub("", value)
        if isinstance(value, list):
            return [strip(v) for v in value]
        if isinstance(value, dict):
            return {k: strip(v) for k, v in value.items()}
        return value
    kept = []
    with path.open(errors="replace") as handle:
        for line in handle:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("type") in ("user", "assistant", "response_item"):
                kept.append(json.dumps(strip(rec), ensure_ascii=False))
    return "\n".join(kept) + "\n"


def tool_of(path):
    """claude or codex, from the first records of a transcript."""
    with path.open(errors="replace") as handle:
        for _, line in zip(range(20), handle):
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if "payload" in rec and rec.get("type") in ("session_meta", "response_item", "event_msg", "turn_context"):
                return "codex"
            if rec.get("type") in ("user", "assistant", "summary") or "sessionId" in rec:
                return "claude"
    return "claude"


def slug(text, n=40):
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")[:n].strip("-") or "agent"


def subagents_of(session):
    """(transcript, meta) for each sub-agent of a Claude Code session, oldest first."""
    folder = session.with_suffix("") / "subagents"
    found = []
    for f in sorted(folder.glob("agent-*.jsonl"), key=lambda p: p.stat().st_mtime) if folder.is_dir() else []:
        meta = {}
        meta_file = f.with_name(f.stem + ".meta.json")
        if meta_file.is_file():
            try:
                meta = json.loads(meta_file.read_text(errors="replace"))
            except ValueError:
                meta = {}
        found.append((f, meta))
    return found


def write_scrubbed(scrubber, items, out_dir):
    """items: (target file name, text). Every text is scrubbed before it is written."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for name, text in items:
        target = out_dir / scrubber.scrub(name).replace("/", "-").replace("~", "home").replace("[", "").replace("]", "").replace(" ", "-")
        target.write_text(scrubber.scrub(text))
        written.append(target)
    return written


def resweep(scrubber, files):
    clean = True
    for f in files:
        found = scrubber.audit(Path(f).name + "\n" + Path(f).read_text(errors="replace"))
        if found:
            clean = False
            print(f"re-sweep: {f.name}: " + ", ".join(f"{k} {v}" for k, v in sorted(found.items())))
    print("re-sweep: clean" if clean else "re-sweep: hits remain. Add patterns or terms, then run again.")
    return clean


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("list", "export", "scrub", "audit"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--project", default=os.getcwd())
        cmd.add_argument("--terms", default=os.environ.get("AGENT_HARNESS_TERMS") or str(DEFAULT_TERMS))
        cmd.add_argument("--keep-email", action="append", default=[])
    for name in ("export", "scrub"):
        cmd = sub.choices[name]
        cmd.add_argument("--out", required=True)
        cmd.add_argument("--tool-detail", action=argparse.BooleanOptionalAction, default=True,
                         help="show each tool call's input and the first lines of its result (default on)")
        cmd.add_argument("--result-lines", type=int, default=20)
        cmd.add_argument("--unsafe-raw", action="store_true",
                         help="allow raw JSONL output; read every line before sharing it")
    sub.choices["list"].add_argument("--tool", default="all", choices=["claude", "codex", "all"])
    sub.choices["export"].add_argument("--tool", default="claude", choices=["claude", "codex", "all"])
    sub.choices["export"].add_argument("--session", default="latest")
    sub.choices["export"].add_argument("--format", default="md", choices=["md", "jsonl"])
    sub.choices["export"].add_argument("--include-subagents", action="store_true",
                                       help="also render each sub-agent transcript of an exported Claude Code session")
    sub.choices["scrub"].add_argument("files", nargs="+")
    sub.choices["audit"].add_argument("paths", nargs="+")
    args = parser.parse_args()

    if args.command == "list":
        project = Path(args.project).resolve()
        where = {
            "claude": f"~/.claude/projects/{encoded(project)}/",
            "codex": f"~/.codex/sessions and ~/.codex/archived_sessions, sessions whose cwd is in {project}",
        }
        for tool, finder in (("claude", claude_sessions), ("codex", codex_sessions)):
            if args.tool in (tool, "all"):
                found = finder(args.project)
                for f in found:
                    agents = len(subagents_of(f)) if tool == "claude" else 0
                    print(f"{tool}\t{f.stem}\t{f.stat().st_size // 1024} KB" + (f"\t{agents} sub-agents" if agents else ""))
                print(f"{tool}: {len(found)} session{'' if len(found) == 1 else 's'} in {where[tool]}", file=sys.stderr)
                if not found and tool == "claude":
                    print("  Claude Code files each session under the folder it was started in."
                          " Start it in this repo so its sessions land here.", file=sys.stderr)
        return

    scrubber = Scrubber(args.project, args.terms, args.keep_email)

    if args.command == "audit":
        files = []
        for p in map(Path, args.paths):
            files += sorted(x for x in p.rglob("*") if x.is_file()) if p.is_dir() else [p]
        sys.exit(0 if resweep(scrubber, files) else 1)

    raw = getattr(args, "format", "md") == "jsonl"
    if raw and not args.unsafe_raw:
        sys.exit("Raw JSONL is not written by default: a transcript carries loaded instruction files, account ids, "
                 "prompt snapshots and tool output. Use the Markdown export, or pass --unsafe-raw and read every line.")
    md = dict(project=args.project, detail=args.tool_detail, lines=args.result_lines)
    sources, items = [], []

    if args.command == "export":
        tools = ("claude", "codex") if args.tool == "all" else (args.tool,)
        for tool in tools:
            sessions = (claude_sessions if tool == "claude" else codex_sessions)(args.project)
            if args.session == "all":
                chosen = sessions
            elif args.session == "latest":
                chosen = sessions[-1:]
            else:
                chosen = [s for s in sessions if s.stem.startswith(args.session) or args.session in s.stem][:1]
            for session in chosen:
                sources.append(session)
                if raw:
                    items.append((f"{tool}-{session.stem}.jsonl", raw_records(session)))
                    continue
                items.append((f"{tool}-{session.stem}.md", to_markdown(session, tool, **md)))
                if tool == "claude" and args.include_subagents:
                    for agent, meta in subagents_of(session):
                        desc = meta.get("description") or agent.stem
                        title = (f"# Sub-agent: {desc}\n\nType `{meta.get('agentType', 'unknown')}`, "
                                 f"spawned by session {session.stem}, transcript {agent.stem}")
                        sources.append(agent)
                        items.append((f"{tool}-{session.stem}--{slug(scrubber.scrub(desc))}-{agent.stem[-8:]}.md",
                                      to_markdown(agent, tool, title=title, sidechain=True, **md)))
        if not sources:
            sys.exit(f"No sessions found for {args.project} (tool {args.tool}, session {args.session}). Run `list` to see ids.")
    else:
        for f in map(Path, args.files):
            sources.append(f)
            if f.suffix == ".jsonl":
                if args.unsafe_raw:
                    items.append((f.name, raw_records(f)))
                else:
                    sidechain = f.parent.name == "subagents" or f.name.startswith("agent-")
                    items.append((f.stem + ".md", to_markdown(f, tool_of(f), sidechain=sidechain, **md)))
            else:
                items.append((f.name, f.read_text(errors="replace")))

    before = {}
    for path in sources:
        for k, v in scrubber.audit(path.read_text(errors="replace")).items():
            before[k] = before.get(k, 0) + v
    print("audit before: " + (", ".join(f"{k} {v}" for k, v in sorted(before.items())) or "nothing found"))
    files = write_scrubbed(scrubber, items, args.out)
    print("rewritten: " + (", ".join(f"{k} {v}" for k, v in sorted(scrubber.counts.items())) or "nothing"))
    for f in files:
        print(f"wrote {f}")
    sys.exit(0 if resweep(scrubber, files) else 1)


if __name__ == "__main__":
    main()
