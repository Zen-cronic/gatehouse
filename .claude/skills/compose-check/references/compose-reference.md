# What a good compose file has

A reference to read, not a file to copy. Write the project's own `compose.yaml` and `Dockerfile` from this checklist, in the project's language and layout. Do not paste these snippets into a project. Many settings and challenges require that all app code, including Docker files, is written by you for that project.

## Checklist

Tick each line against the file you wrote.

- [ ] Every service others depend on has a `healthcheck` that tests the real thing (the app answers its health route, the database accepts a query), with a short `interval`, a `timeout`, `retries` and a `start_period` long enough for a cold start.
- [ ] `depends_on` uses `condition: service_healthy` (or `service_completed_successfully` for a one-shot migrate step), not a bare list.
- [ ] Config comes from environment variables. `.env.example` lists every variable with a placeholder value and is committed. `.env` is git-ignored.
- [ ] No host-specific paths: no absolute bind mounts, no paths under a home folder, no files that exist only on your machine. Data lives in named volumes.
- [ ] Ports: the app listens on `0.0.0.0` inside the container. Only the ports a user needs are published, and the port comes from an env var with a default.
- [ ] Images: base images pinned to a version tag. No `latest`.
- [ ] Secrets are not in `build.args`, `ENV` lines or the image. They arrive at run time from env or Docker secrets.
- [ ] Migrations and seed data run as their own one-shot service, or a start step whose failure is visible in the logs, and never crash-loop the app.
- [ ] Stateful workers (a scheduler, a socket client, a queue consumer) run one replica.
- [ ] `restart: unless-stopped` (or `on-failure`) on long-running services.
- [ ] A fresh clone starts with one command: `cp .env.example .env && docker compose up -d --build --wait`. Prove it with `compose-check.sh`.

## Annotated shapes

These show the shape of each part. The service names, images, commands and paths are placeholders.

A health-gated dependency:

```yaml
services:
  db:
    image: <database image>:<pinned version>
    environment:
      # values come from .env, never written here
      DB_PASSWORD: ${DB_PASSWORD}
    volumes:
      - db-data:/var/lib/<database>   # a named volume, not a host path
    healthcheck:
      test: ["CMD-SHELL", "<a command that succeeds only when the database accepts queries>"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s

  api:
    build: .
    env_file: .env
    ports:
      - "${API_PORT:-8080}:8080"
    depends_on:
      db:
        condition: service_healthy     # wait for healthy, not just started
      migrate:
        condition: service_completed_successfully
    healthcheck:
      test: ["CMD-SHELL", "<curl or wget of the app's health route, failing on non-2xx>"]
      interval: 5s
      timeout: 3s
      retries: 10

  migrate:
    build: .
    command: <the project's migrate command>   # one-shot; its failure shows in `docker compose ps -a`
    env_file: .env
    depends_on:
      db:
        condition: service_healthy

volumes:
  db-data:
```

Note: the health command needs a tool that exists inside the image. A slim image may have no `curl`. Use what the image has, or a tiny health script in the app's own language.

A Dockerfile, in order:

1. A pinned base image, and a separate build stage if the app compiles.
2. Copy only the dependency manifest and lockfile, then install with the lockfile (production dependencies only in the final stage).
3. Copy the source.
4. Switch to a non-root user.
5. Exec-form `CMD` so the process gets `SIGTERM`.

And a `.dockerignore` that leaves out `.git`, dependency folders, build output, local data and every `.env*` file except `.env.example`.

## The health route

- Cheap: it runs on every healthcheck interval.
- Honest: it fails when a dependency the app needs is down (the database cannot be queried), so `--wait` catches a broken stack.
- Unauthenticated and free of data: it returns a status, not records or config.
