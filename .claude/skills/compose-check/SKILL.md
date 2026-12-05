---
name: compose-check
description: Prove a project starts from a fresh clone with Docker Compose. It clones into a temp dir, runs docker compose up with healthchecks, curls the health endpoint and tears everything down, then reviews the compose and Dockerfile setup for common runtime-shape and Docker gotchas. Use at the checks step of feature-to-merge, before a release or handing a repo to someone else, after changing Dockerfiles, compose files, env vars or dependencies, or when "it works on my machine" is in doubt.
---

# Compose check

A fresh clone catches what a warm checkout hides: files that were never committed, env vars only set in your shell, a dependency installed globally, a volume that already had data.

## Rules that always hold

- **Use a fresh clone, never the working tree.** Only committed files count. Uncommitted work is not tested.
- **Start it the way the reader will.** When someone else runs the repo with `docker compose up` and nothing else (a grader, a reviewer, a timed event), the clone gets no `.env`: use `--no-env`, or set `commands.compose_env` to `"none"`. That mode creates no `.env`, gives Docker a clean environment so a variable exported in your shell cannot hide a missing one, and fails when `docker compose config` warns that a variable is not set. Give every variable a default in the compose file (`${NAME:-value}`).
- **Placeholders only.** Without `--no-env` the script copies `.env.example` to `.env`. Never copy a real `.env` into the clone, and never commit real values to `.env.example`.
- **Always tear down,** including volumes, unless the user asks to keep the stack (`--keep`). Use a unique compose project name so nothing collides with the user's running stack.
- **A failing check is reported with logs,** not retried silently. Retries count toward the retry cap in `AGENTS.md`.

## Run

```bash
<skill>/scripts/compose-check.sh [--file compose.yaml] [--health http://localhost:8080/health] [--timeout 300] [--no-env]
```

`<skill>/scripts/compose-check.sh` links to the repo's `scripts/compose-check.sh`. Defaults for the compose file, health URL and env mode come from `commands.compose_file`, `commands.health_url` and `commands.compose_env` in `~/.config/agent-harness/<project>.json`, else in the clone's committed `.agent-harness.json`. It clones the current commit into a temp dir, runs `docker compose config`, then `docker compose up -d --build --wait`, curls the health URL until it answers 2xx, prints service states, and tears down with `down -v`. On failure it prints `ps -a` and the last 60 log lines of each service.

Docs: Compose `up --wait` waits for services to be running and healthy (https://docs.docker.com/reference/cli/docker/compose/up/). Healthchecks are defined per service (https://docs.docker.com/reference/compose-file/services/#healthcheck).

## Writing the files

When the project has no compose file or Dockerfile yet, read `references/compose-reference.md` and write the project's own files from its checklist. Do not copy its snippets: they are shapes with placeholders, and many settings require all app code, Docker files included, to be written for the project. This skill ships a script that checks a project, never one that writes files into it.

## Review the setup

Read the compose file and Dockerfiles against the list below (detail in `references/docker-gotchas.md`) and report each issue with `path:line`:

- **Runtime shape matches the host.** A persistent socket, a background worker or a scheduler needs a resident process, not a serverless function. A local file or embedded database needs a mounted volume.
- **Healthchecks exist** for every service others depend on, and `depends_on` uses `condition: service_healthy`. The health endpoint checks real dependencies (database reachable), and is cheap.
- **Runtime dependencies are in `dependencies`,** not `devDependencies` (Node) or a dev group (Python): production installs skip dev packages, and the container crashes on start.
- **Stateful services run one replica.** Two copies of a socket client or a scheduler double every message or job.
- **Seed and migrate steps never block start.** A failed seed should not crash-loop the app. Run migrations as a separate one-shot service or step with clear logs.
- **Secrets come from env or Docker secrets,** never baked into the image (`ARG` and `ENV` values persist in image layers).
- **The image is small and reproducible:** pinned base image tag, lockfile copied before the source for layer caching, `.dockerignore` excluding `.git`, `node_modules`, `.env*`, build output.
- **It runs as a non-root user** and listens on `0.0.0.0` inside the container, not `127.0.0.1`.

## Report

Pass or fail, the commit checked, time to healthy, the health response code, and the issues found with fixes. A failure includes the failing service and its last log lines.
