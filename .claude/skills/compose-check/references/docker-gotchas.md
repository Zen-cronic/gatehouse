# Docker and runtime-shape gotchas

Problems that make a deployment look up while it is broken or empty. Check each before the first deploy and after changing the stack.

## Pick the host by runtime shape

Serverless and edge platforms recycle processes between requests and give an ephemeral filesystem. That suits stateless request and response. It does not suit:

- **A persistent socket** (a chat bot's socket mode, a long-lived WebSocket, a stream consumer). It needs a resident process: an always-on container platform or a VM.
- **A stateful volume** (SQLite, DuckDB, local uploads). It needs persistent storage mounted to the process.
- **A long-running background process** (scheduler, queue worker, metering).

Read the runtime shape first. Familiarity with a host is not a reason to choose it.

## Build and install

- **Production installs omit dev dependencies.** Anything the running app imports (`tsx`, `ts-node`, `typescript` when compiling at boot, a Python package in a dev group) must be a runtime dependency, or the container crashes on start.
- **Copy the lockfile before the source** so dependency layers cache, and install with the lockfile (`npm ci`, `pnpm install --frozen-lockfile`, `poetry install --no-root --only main`, `uv sync --frozen`).
- **`.dockerignore`** excludes `.git`, `node_modules`, `.venv`, `.env*`, build output and local data. Without it, secrets and gigabytes end up in the build context.
- **Pin the base image** to a version tag (or digest), not `latest`.
- **Multi-stage builds** keep compilers and dev tools out of the final image.
- **A stock base image can fail an image scan as pulled.** Slim language images often carry fixable HIGH and CRITICAL findings in OS packages and in the bundled package manager. In the runtime stage, upgrade the OS packages (`apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*`, or `apk upgrade --no-cache`), and remove tools the app does not run (for a Node app started with `node`: npm, corepack and yarn). Then scan the built image (`security-pass`, trivy `image`) and keep the result. Write this into the project's own Dockerfile; it is guidance, not a file to copy.

- **The database image fails a scan too.** Graders may scan every image in the compose file, not only the one you build. On 2026-12-04 the stock `postgres:16` image had 34 fixable HIGH and CRITICAL findings (openssl, zstd, and the Go standard library inside `gosu`). Scan each image you name before the build starts (`security-pass`, `references/tools.md`). The options: a small Dockerfile `FROM postgres:16` that upgrades the OS packages (fixes the Debian packages, not `gosu`), another tag or variant that scans cleaner, or a known gap recorded in `SECURITY.md` with the scan output. Re-scan on the day: the numbers change as images are rebuilt.

## Runtime

- **Listen on `0.0.0.0`** inside the container. `127.0.0.1` is unreachable from other containers and the host.
- **Run as a non-root user.**
- **One replica for stateful processes.** Two socket clients double-post. Two schedulers double-run. Two meters double-count.
- **Persistent volume for an embedded database,** with the database path pointing into it.
- **Start command:** a seed or migration failure should not block the app from starting, so you can diagnose from a running instance. Chain with `;` or run migrations as a separate one-shot service whose failure is visible.
- **Signals:** use an init (`--init`, `tini`) or exec-form `CMD` so the app receives `SIGTERM` and shuts down cleanly.

## Healthchecks

- Every service others depend on has a `healthcheck`, and dependents use `depends_on: { db: { condition: service_healthy } }`.
- The health endpoint checks what the app needs (database reachable) without heavy work, and returns non-2xx when not ready.
- The healthcheck command exists in the image (slim images often lack `curl` or `wget`, so use the app's own runtime, for example `node -e` or `python -c`).

## Data

- **Copying a SQLite file can ship an empty database.** With write-ahead logging, recent rows live in the `-wal` file until a checkpoint. Export and replay rows, or checkpoint first.
- **Seed through the app's own code,** not raw SQL, so seeds follow the current schema. Make seeds re-runnable (`ON CONFLICT DO NOTHING`) so they never overwrite real data.
- **Derived data should be re-derivable** from its source of truth. A rebuild-from-source script doubles as a drift detector.

## Diagnosis traps

- `pgrep -f <pattern>` and `pkill -f <pattern>` match their own command line. Exclude the matcher.
- `docker compose up` without `--build` reuses an old image after a Dockerfile change.
- A named volume keeps old data between runs. `down -v` for a clean start.

## Deploy pipeline

Push-to-main auto-deploy removes redeploy friction, but gate it on a build and health check so a broken commit does not replace a working deployment.
