---
name: security-pass
description: Run a security pass on a TypeScript or Python project before merge or release: secret scanning (gitleaks), static analysis (semgrep), dependency audit (npm audit, pip-audit), container image scan (trivy), plus checks that authorization, rate limits and input validation are tested and that secrets come only from the environment, a payments checklist when a change touches checkout, charges, refunds, saved cards or payment webhooks, and a ledger checklist for apps that keep balances, transfers or holds themselves. Use at the checks step of feature-to-merge, before a release or deploy, after adding a dependency or endpoint, or when the user asks for a security review.
---

# Security pass

A repeatable pass with tools first, then the checks tools cannot do. Report findings with severity, evidence and a fix. Fix only what the user approves or what the task already covers.

## Rules that always hold

- **Never print a secret.** Run scanners with redaction (`gitleaks --redact`). Report the file, line and rule, never the value. If a real secret is found in history, tell the human to rotate it first. Removing it from git does not make it safe.
- **Secrets only from the environment or a secret store.** Any key, token, password or connection string in code, tests, fixtures, docs, Dockerfiles or compose files is a finding. `.env.example` holds names and placeholders only.
- **Read-only by default.** Do not run `npm audit fix`, upgrade packages, or rewrite history without approval. Propose the change with its risk.
- **A tool that is not installed is a gap, not a pass.** Say which tools ran, with versions, and which did not.
- Do not send code to a third-party service the user has not approved. `semgrep scan --config auto` fetches rules from the Semgrep Registry and sends the project URL to it. Offer `--config p/default` with metrics off, or a local rules file, when that matters.

## 1. Tools

Run what applies. Commands and install lines are in `references/tools.md`.

| Area | Command | Finding when |
|---|---|---|
| Secrets in history | `gitleaks git --redact -v .` | any leak |
| Secrets in the tree (incl. untracked) | `gitleaks dir --redact -v .` | any leak |
| Static analysis | `semgrep scan --config p/default --metrics off` (or `--config auto` if approved) | error and warning results in changed code |
| Node dependencies | `npm audit --audit-level=high` (or `pnpm audit`, `yarn npm audit`) | high or critical with a fix path |
| Python dependencies | `pip-audit` (or `pip-audit -r requirements.txt`, `pip-audit .`) | any known vulnerability |
| Container image | `trivy image --severity HIGH,CRITICAL <image>` | high or critical with a fixed version |
| Files, IaC and Dockerfiles | `trivy fs --scanners vuln,secret,misconfig .` | misconfig high or critical |

## 2. Checks tools cannot do

Read the code for each item and point at the test that covers it. No test means a finding.

- **Authorization.** Every route or handler that reads or writes user data checks that the caller owns it or has the role. There is a test where user A tries user B's resource by id and gets 403 or 404. Admin routes have a test for a non-admin caller.
- **Authentication.** Missing, expired and malformed tokens are rejected (test each). Sessions and tokens have an expiry. Passwords are hashed with a slow hash (bcrypt, scrypt, argon2), never logged.
- **Rate limits.** Login, signup, password reset, OTP and any expensive or paid endpoint have a limit, and a test shows the 429 with `Retry-After`.
- **Input validation.** Every external input is validated by a schema (zod, valibot, pydantic, marshmallow) at the boundary. SQL uses parameters or the ORM, never string building. HTML output is escaped. File uploads check type and size. Server-side requests to user-given URLs block internal addresses.
- **Secrets from env.** Config reads secrets from environment variables (`process.env`, `os.environ`, a settings class) with a clear error when missing. No defaults that look like real keys. The front-end bundle contains no server secrets (check `NEXT_PUBLIC_`, `VITE_` and similar prefixes).
- **Transport and headers.** Cookies are `HttpOnly`, `Secure`, `SameSite`. CORS is not `*` with credentials. Security headers are set where the framework does not set them.
- **Errors and logs.** Errors return no stack traces or SQL to clients. Logs carry no tokens, passwords or personal data.
- **Dependencies.** Lockfile committed. No packages installed from unpinned git URLs. New dependencies in this change are named and justified.
- **Ledgers.** When the app keeps money itself (balances, transfers, holds, refunds, currency conversion, a ledger of entries), load `references/ledger.md` and walk every item: integer money, big-integer serialization, locking order, double entry, idempotency, ownership, rounding, state machines, and login throttling that cannot lock a user out. Each item names its test or probe.
- **Payments.** When the change touches payments (checkout, charges, captures, refunds, saved payment methods, payouts, subscription billing, or a payment provider's webhooks or keys), load `references/payments.md` and walk every item: server-side amounts, idempotency keys, verified webhooks, clean rollback, server-issued sessions, and no secrets or card data in logs. Each item names its test. The end-to-end tests run through the `e2e-browser` skill, against the provider's sandbox only.

## 3. Report

A table: severity (critical, high, medium, low), area, `path:line` or package, evidence (rule id, CVE, missing test), and the fix. Then: tools run with versions, tools not run and why, and the top three fixes. For accepted risks, the human's decision goes in `DECISIONS.md`.

Add missing tests through `spec-to-tests` (as derived requirements) rather than ad hoc, so they show in the trace table.
