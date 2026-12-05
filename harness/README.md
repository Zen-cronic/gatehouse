# harness

The rules, skills and checks the coding agent worked under in this repo, copied in from [agent-harness](https://github.com/Zen-cronic/agent-harness) so a clone shows them. None of it is application code, and the app does not need it to build or run.

| Path | What it is |
|---|---|
| `AGENTS.md`, `CLAUDE.md` | The hard rules every session reads first |
| `.claude/skills/` | One folder per task skill (`SKILL.md` plus its references and scripts) |
| `.claude/agents/` | Sub-agents that never see the conversation: reviewer, test writer, acceptance judge |
| `.claude/settings.json` | Registers the hooks below with Claude Code, with paths relative to the repo |
| `.agent-harness.json` | The check commands the hooks run (commands only, never tokens) |
| `harness/hooks/` | Ship gate (no commit or push while tests fail or a secret is staged), done check, compaction checkpoint |
| `harness/scripts/` | `compose-check.sh` (start from a fresh clone, as a grader does) and `check-clean.sh` (scan for secrets and personal data) |
| `harness/workflows/` | The step-by-step workflow followed in this repo |
| `harness/HARNESS_VERSION` | The agent-harness commit these files were copied from |
| `logs/` | The coding sessions, the lead session and each sub-agent, exported as Markdown by the `log-scrub` skill: what was asked, each command run and the first lines of its output, with secrets and personal data replaced |
