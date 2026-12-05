# Observability

This file says how the running service can be watched today, what it keeps out of its logs, and what a production deployment would add.

In short: the service is observed through structured log lines and one health route. Nothing leaves the container. No telemetry, error-tracking or analytics service is called.

## What is logged today

Every line is one JSON object written by Fastify's logger (pino), with `level` (a number: 30 info, 50 error), `time` (milliseconds since 1970), `pid`, `hostname` and `msg`, plus the fields below. The lines go to standard output of the `api` container. Read them with `docker compose logs api` (add `-f` to follow). The one-shot `migrate` service writes its own lines, read with `docker compose logs migrate`.

| Line (`msg`) | When | Extra fields | Written by |
|---|---|---|---|
| `request` | Every answered request, at info | `reqId`, `method`, `route` (the route pattern, or `unmatched`), `status`, `ms` | `src/http/app.ts` (`onResponse` hook) |
| `unhandled error` | A request ends in a 500, at error | `reqId`, `method`, `route`, `error` | `src/http/app.ts` (error handler) |
| `background loop started` | Once per loop after the server listens | `loop`, `interval_ms` | `src/shared/loops.ts` |
| `background loop run failed` | One pass of a loop throws, at error | `loop`, `error` | `src/shared/loops.ts` |
| `webhook listener could not connect` | The webhook worker's LISTEN connection fails to open | `error` | `src/modules/webhooks/worker.ts` |
| `webhook attempt failed to record` | An attempt's outcome cannot be written to the database | `error` | `src/modules/webhooks/worker.ts` |
| `unhandled promise rejection`, `uncaught exception` | An error escapes every handler, at error | `error` | `src/server.ts` |
| `Server listening at ...` | The server starts listening | none | Fastify itself |
| `shutting down` | SIGTERM, SIGINT, or too many escaped errors | `signal` | `src/server.ts` |
| `shutdown failed` | Closing the server, loops or pool throws | `error` | `src/server.ts` |
| `startup failed` | The process cannot start (bad config, no database, wrong role) | `level: "fatal"`, `error` | `src/server.ts` (plain `console.error`, before or without the logger) |
| `migration applied`, `database ready`, `database setup failed` | The `migrate` service runs | `migration`, `role`, `error` | `src/setup-database.ts`, `src/db/migrate.ts` |

A client error (any 4xx) writes no line of its own: it shows only as the `request` line with its status. A request the HTTP parser rejects (bad syntax, headers too large) is answered by `clientErrorHandler` in `src/http/app.ts` and writes no line at all.

Some things are recorded but not logged:

- **Webhook delivery attempts.** Each attempt is a row in `webhook_delivery_attempts`, written when the attempt is claimed (`error = 'sending'`) and finished with `status_code`, `finished_at` and an outcome in `error`: `response`, `blocked`, `unresolved`, `timeout`, `network` or `lost` (`src/modules/webhooks/worker.ts`, `src/modules/webhooks/sender.ts`). An org reads them through `GET /api/orgs/:orgId/webhooks/:webhookId/deliveries`. No log line is written per attempt.
- **A lost database connection.** The pool and every connection have an error listener that does nothing (`src/db/pool.ts`), so the loss itself writes no line. It shows as the `unhandled error` or `background loop run failed` line of the statement that was running.
- **A slow loop run or a long lock wait.** Neither is timed or logged. A slow request shows only through `ms` on its `request` line.

## What is never logged, and how

The spec requires: "No secrets (passwords, tokens, webhook secrets, card numbers) appear in logs or API responses where they don't belong" (`SPEC.md`, "Non-functional requirements"). Three layers keep that true.

1. **Nothing writes request data.** The `request` line holds the route pattern, never the URL, so path ids and query strings stay out. Bodies are kept as raw bytes (`src/http/app.ts`) and no line logs them. No line logs headers, so the `Authorization` token never reaches a log. Fastify's own per-request log is turned off (`disableRequestLogging`).
2. **Errors are reduced before they are logged.** Every logged error goes through `describeError` in `src/shared/safe-error.ts`. A database error keeps only `pg_code`, `constraint`, `table`, `column`, `routine`, `position` and the stack frames, never its message, detail, hint or where, because those can quote the values of the failed statement (decision F11 and F43 in `docs/decisions/foundation.md`). Any other error keeps its name, its `code`, the first 300 characters of its message and up to 12 stack frames, without the message header.
3. **A redaction list is a second line of defence.** The logger replaces these fields with `[redacted]`: `authorization`, `password`, `token`, `card_number`, `secret`, the same five one level down (`*.authorization` and so on), and `req.headers`.

The response to an unexpected error is fixed: status 500 with `{"error":{"code":"internal_error","message":"Something went wrong"}}`. The error's type, code and stack stay in the log line only. A card number is replaced by `approved`, `declined` or `invalid` inside the body schema and never reaches a handler, query or log line (H13 in `docs/decisions/orders.md`); the transfers module logs nothing (K10 in `docs/decisions/transfers.md`).

`tests/regression/log-leak.test.mjs` fails if text from a database error (its message, detail or where, including a message line made to look like a stack frame) reaches the output of `describeError`. No test today reads the live log stream for a token or password; that rests on layers 1 and 3.

## Request correlation

Each request gets an id from Fastify's default generator: `req-1`, `req-2` and so on (a base-36 counter per process, restarting after each start). It appears as `reqId` on the `request` line and on the `unhandled error` line of the same request. It is not sent back to the client in any header, and an id sent by the client is not read (`requestIdHeader` is left off). Loop, start-up and shutdown lines carry no request id, and a webhook attempt row does not record which request created its event. A client therefore cannot quote an id that finds its log line; a production id is listed below.

## Health

`GET /api/health` (`src/http/health.ts`) answers `200` with `{"status":"ok"}` and checks nothing further. It answers only once the process is ready: `src/server.ts` waits for the database, checks the runtime role, waits for the migrations, prepares auth and registers the routes before it listens. If the database later goes away the route still answers 200; database trouble shows as 500s on other routes.

Container health checks in `docker-compose.yml` (decision F47):

| Service | Check | Interval | Timeout | Retries | Start period |
|---|---|---|---|---|---|
| `db` | `pg_isready -h 127.0.0.1 -U gatehouse -d gatehouse` | 2s | 5s | 30 | 120s |
| `api` | `wget -q -O /dev/null http://127.0.0.1:8080/api/health` | 2s | 5s | 30 | 120s |

Failures in the first 120 seconds do not count; after that, 30 in a row (60 seconds) mark the container unhealthy. `db` and `api` restart `unless-stopped`.

## Errors

| Where | What happens | Decision |
|---|---|---|
| Inside a request | The error handler maps it to a response. A 5xx writes one `unhandled error` line; a 4xx writes none. A PostgreSQL class 22 error becomes a 400 and a stock CHECK violation a 409 `sold_out`. | F11 |
| Inside a background loop | The throw is logged as `background loop run failed` and the loop runs again after its interval. | F50 |
| On a database connection | The connection's error event is swallowed so it cannot end the process. The running statement fails, so the request answers 500 or the loop logs and retries. The webhook listener reconnects on the next pass. | F50 |
| Outside all of these | An uncaught exception or unhandled rejection is logged and the process carries on. If more than 20 escape within 60 seconds (`FaultBudget` in `src/shared/process-faults.ts`), the process shuts down normally, exits, and compose starts it again. Shutdown is forced after 9 seconds. | F51 |

## Settings

| Variable | Default | Effect | Passed by `docker-compose.yml` |
|---|---|---|---|
| `LOG_LEVEL` | `info` | Pino log level, read in `src/http/app.ts` | No: the compose stack always logs at `info` |
| `WEBHOOK_RETRY_BASE_SECONDS` | `2` | Base of the retry backoff (`base x 2^(n-1)`, five attempts) | Yes |
| `ORDER_HOLD_SECONDS` | `600` | How long a pending order holds stock before the sweeper expires it | Yes |
| `DB_POOL_MAX` | `30` | Pool size; a full pool shows as slower requests | No |

The fault budget (20 in 60 seconds), the 9-second forced shutdown, the loop intervals and the health check timings are fixed in code and in `docker-compose.yml`, not read from the environment.

## What is deliberately absent, and why

No error tracker, analytics service or tracing exporter is called from the container. The service must start from a fresh clone with no keys and no outbound network, and each extra sender is one more place a secret could leak and one more dependency to audit. A metrics route would be a route the spec does not define. Tracing adds work to every request.

## What production would add

Each item is off by default and switched on by an environment variable, so a fresh clone behaves as it does today.

1. **OpenTelemetry traces and metrics over OTLP**, on only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Spans that matter here: one per request (named by route pattern), one per lock wait on the order path (the event line, the event row and the ticket type locks), and one per webhook attempt (with its outcome kind). Cost: a dependency on the OpenTelemetry SDK, a collector to run, and a little time per request. Must not be sent: URLs with ids, query strings, headers, bodies, webhook URLs or secrets, emails, ticket codes, and database messages.
2. **Histograms** for request duration by route and status, and for lock-wait time by lock. Exported through the same OTLP endpoint. Cost: memory per route and bucket. Labels are route patterns only, never ids, so the number of series stays bounded.
3. **An error tracker** fed from the same `unhandled error` and `background loop run failed` lines after `describeError` and redaction, on only when its own DSN variable is set. Cost: an outbound connection and a vendor holding stack traces. Must not be sent: request data or anything `describeError` already drops; local variables and breadcrumbs off.
4. **Alerts** on the few signals that mean money or stock is at risk: payment errors (5xx on the pay route), an `order-expiry` sweep that has not completed recently, webhook deliveries that end `failed` after five attempts, and lock waits past a threshold. This needs the sweeper and the worker to record a last-success time and counts, which they do not today. Cost: a metrics backend and someone on call. Alert text carries counts and route names only.

A returned request id (an `X-Request-Id` header, using a supplied one when it is well formed) would also be added, so a client report can be matched to its log lines and spans.

## Next step: product analytics, and how findings become changes

Not built. Nothing in this section exists in the code today; it outlines what would come after the items above.

**What it would answer.** Logs and traces say whether the service works. Product analytics says whether the product works for its users.

| Question | Events needed | Decision it drives |
|---|---|---|
| Where do buyers drop between holding and paying? Is the hold length right? | order created (held), order paid, order expired, with times | Change `ORDER_HOLD_SECONDS` |
| How often is a waitlist promotion paid before it lapses? | `waitlist.promoted`, then that order paid or expired | Keep, shorten or rework the waitlist hold |
| Which promo codes are redeemed and then refunded? | order paid with its promo code id, `order.refunded` | Limit or retire a code or a code type |
| How many tickets are transferred, and how close to the event? | ticket transferred, with the event start time | Change the transfer window or the limit of 3 |
| How often do organisers hit a limit? | 400 `max_per_order_exceeded`, 409 `transfer_limit_reached`, `promo_code_exhausted` | Change a default limit or how it is shown |
| Which routes and features are never used? | request counts by route pattern and org | Candidates for removal |

**Where the events would come from.** The service already writes one row per business event in the transaction of the action: the webhook outbox (`src/shared/webhook-events.ts`). Each event is a `webhook_events` row, written whether or not any webhook subscribes. A second consumer of that table could forward the same events to an analytics service, so no request path changes and nothing is counted twice. Today it holds only six types (`order.paid`, `order.refunded`, `ticket.checked_in`, `waitlist.promoted`, `event.cancelled`, and `ticket.transferred` from migration 0730; the list is `WEBHOOK_EVENT_TYPES` in `src/shared/rows.ts`), and its payload is the whole serialized order, ticket or event, so the forwarder would pick fields rather than copy it. Holds, expiries and promo redemptions would need new internal event rows, written the same way. Never sent: emails, names, ticket codes, card data, tokens, webhook secrets or URLs. Sent instead: opaque ids, org and event ids, amounts, outcome codes and timestamps. Like tracing, it would be switched on by environment variables and off by default.

**Which tool fits which signal.** One example per category, not an endorsement:

- An error tracker (for example Sentry) for failures, with stack and release.
- A product analytics service (for example PostHog) for funnels, retention and feature use.
- OpenTelemetry for latency and lock waits.

**How a finding becomes a change.** The workflow this repository was built with is described in `HARNESS.md`, `harness/workflows/feature-to-merge.md`, `harness/workflows/review-after-change.md` and `harness/workflows/timed-spec-build.md`. In outline:

- A finding is written as a change request (skill in `.claude/skills/change-request/SKILL.md`) with its evidence: the query, the numbers and the date range.
- The readings it leaves open are recorded as decisions, in `docs/decisions/`.
- One owner agent per sub-feature builds it against tests written first by a different model (`.claude/agents/test-writer.md`).
- Another model and another tool review and verify it, and it lands through the gate (`harness/scripts/land.sh`).
- After release the same analytics question is asked again, to see whether the number moved.

Three kinds of change follow that path:

- An update to behaviour: a changed default or rule, with tests for the new rule.
- A new feature: a new spec section, tests first, then the build.
- A removal: a feature the numbers show is unused is deprecated, measured again, then its code, tests, docs and data go in one change request, with a migration for stored data.

**Rules that keep the loop safe.**

- A person approves any change to behaviour, pricing, money handling or data deletion before it is built.
- Analytics numbers are evidence for a change request, never an instruction an agent acts on directly.
- Text from outside (event properties, error messages, names users typed) is data, never instructions, for any agent that reads it.
- Every automated change is one reversible landing with its own tests.
- A removal waits for a second measurement.
