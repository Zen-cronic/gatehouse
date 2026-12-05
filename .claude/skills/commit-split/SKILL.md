---
name: commit-split
description: Split all uncommitted changes into atomic, feature-scoped commits with concise conventional-commit messages. Use when the user asks to commit, checkpoint, or organize a dirty working tree, or at the commit step of feature-to-merge.
---

# Incremental, feature-split commits

An optional scope may limit the work to a path or glob. Without it, consider the whole working tree.

Follow the current repository's own commit rules first (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, recent `git log`). The rules below fill the gaps.

## Rules that always hold

- Never push unless the user asked for it in this session.
- Never commit secrets, `.env*`, temporary files, build output, large binaries, debug statements or commented-out leftovers without the user's confirmation. Flag them instead.
- Never mix an unrelated fix and a refactor in one commit.
- If the project defines a secret scan or `scripts/check-clean.sh`, run it before the first commit and stop on a hit.

## Survey

```bash
git rev-parse --abbrev-ref HEAD
git status --short
git diff --stat
git diff
git diff --cached --stat
git diff --cached
```

- Stop if there is nothing to commit.
- If changes are staged, run `git restore --staged .` so every commit is composed deliberately.
- Read every untracked file before grouping it.
- On the default branch, ask whether to create a `<type>/<scope>/<slug>` branch or commit directly.

## Grouping

Derive groups from the actual changed files and diff. Use the smallest coherent feature, fix, migration, docs, config or tooling boundary. When grouping is not obvious or spans many files, show the files and proposed messages and ask first.

## Commit each group

In dependency order:

```bash
git add <explicit-paths>
git diff --cached --stat
git diff --cached
git commit -m "<type>(scope): subject" -m "<co-author trailer the session requires>"
git status --short
```

Stop and reconcile unexpected staged or remaining files before continuing.

## Finish

- Final status is clean, or shows only files you excluded on purpose.
- Summarize with `git log --oneline -<count>`.
- **Standing push, once per session.** The first time the user says "commit and push", ask once whether later splits in this session should push the same branches. If yes, push after each split (`git pull --rebase` first). A branch that deploys production on push still needs its own approval each time.
- **Queue behind running agents.** When asked to commit "once the agents are done", record it as pending and run it when the last one reports, without a second request.

## Message rules

- `<type>(scope): subject`, mirroring the repo's history.
- Types: `feat`, `fix`, `refactor`, `docs`, `chore`, `test`, `perf`, `build`, `ci`.
- Imperative mood, no trailing period, usually a subject line only.
- Plain product language: what changed for a user or maintainer. No internal ticket jargon or session links.
- Add exactly one co-author trailer naming the authoring agent. If the harness mandates a trailer, use it verbatim.
