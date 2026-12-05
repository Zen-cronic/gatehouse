# Timeline

How the build was steered: one line per steering moment. Times are EST on 2026-12-05.

| Time | Who | What happened |
|---|---|---|
| 10:45 | Organizer | Spec released. |
| 10:48 | Lead session | Empty repo created, harness vendored with `install.sh vendor <repo> event`, spec copied verbatim to `SPEC.md`, first commit pushed. |
| 10:58 | Operator | Decided to hand in a steering summary in place of raw chat logs (logs are optional), and to keep README and DECISIONS as plain technical docs. |
| 11:02 | Operator | Approved two edits to `.agent-harness.json` (agents may not edit it on their own): health URL to `/api/health`, compose file to `docker-compose.yml`, both from the spec's runtime contract. |
| 11:03 | Lead session | Started the test writer (spec only, owns `tests/` and `docs/TRACE.md`) and the builder (owns `src/` and Docker files) in parallel. Build split into phases: foundation with auth, orgs and events; then orders, payments, refunds, ledger and waitlist; then check-in, CSV, covers and webhooks. |
