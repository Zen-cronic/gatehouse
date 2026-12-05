# <Project name>

<One sentence: what it does and who it is for.>

## Quick start

Prerequisites: <Node 22 / Python 3.12 / Docker 27, with exact versions>

```sh
git clone <repo-url>
cd <repo>
cp .env.example .env        # fill in the values described below
<install command>
<run command>               # then open http://localhost:<port>
<test command>
```

## Configuration

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | none | Connection string for the main database |
| `LOG_LEVEL` | no | `info` | `debug`, `info`, `warn` or `error` |

Values are never committed. `.env.example` lists names and placeholders only.

## Common tasks

- Run the tests: `<command>`
- Lint and type check: `<command>`
- Start with Docker: `docker compose up --build`
- Create a migration: `<command>`

## Project layout

```
src/        application code
tests/      unit and acceptance tests
docs/       architecture, decisions, trace tables
```

## How it works

See [ARCHITECTURE.md](ARCHITECTURE.md). Why it is built this way, including any requirement that changed during the build: [DECISIONS.md](DECISIONS.md). What it is proven to do, with the tests that prove it: [FACTS.md](FACTS.md).

Keep only the links to files that exist:

- [docs/TRACE.md](docs/TRACE.md): each requirement, its test and the code that meets it
- [SECURITY.md](SECURITY.md): what was scanned and checked, and what was found
- [ATTEMPTS.md](ATTEMPTS.md): problems that took more than one attempt, and what worked
- [logs/](logs/): the agent session transcripts, scrubbed of secrets and personal data

## License

<License name>. See [LICENSE](LICENSE).
