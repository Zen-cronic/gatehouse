# Trace: identity and platform

Spec: `SPEC.md` (runtime contract; API: auth, orgs and members) and `DECISIONS.md` section A, as of 2026-12-05.
Test files are under `tests/identity/` and `tests/platform/`. Status is `not run` until the stack is up.

| Req | Statement | Origin | Test |
|---|---|---|---|
| P1 | `GET /api/health` returns `200 {"status":"ok"}` | SPEC | platform/runtime: "health: GET /api/health returns 200" |
| P2 | Responses are `application/json` | SPEC | platform/runtime: "JSON: a success response...", "JSON: a 201 response...", error tests |
| P3 | Every non-2xx body is `{error: {code, message}}` | SPEC | platform/runtime: "errors: a 401/400/404 has the error body..." |
| P4 | Unknown routes and wrong methods return 404 `not_found` | D5 | platform/runtime: "D5: ..." (6 tests) |
| P5 | Malformed JSON, non-object body, empty body, missing or wrong Content-Type return 400 `validation_error` | D6 | platform/body: "D6: malformed JSON...", "a JSON array body", "string, number, null and true", "empty body", "missing Content-Type", "text/plain", "form-encoded" |
| P6 | A JSON body over 1 MB returns 413 `payload_too_large` | D6 | platform/body: "D6: a JSON body over 1 MB...", "...on an authenticated route" |
| P7 | A 204 has no body | D6 | platform/body: "D6: a 204 has no body"; identity/members: "removes a member with 204 and no body"; identity/session: "logout: returns 204 with no body" |
| P8 | Unknown body fields return 400 `validation_error`; unknown query parameters are ignored | D2 | platform/body: "D2: ..." (7 tests) |
| P9 | Malformed input (wrong types, huge strings) is a 4xx, never a 500 | SPEC | platform/body: "malformed input: ...", "D6: a large string under 1 MB is a 400" |
| P10 | Timestamps are `YYYY-MM-DDTHH:mm:ssZ` | D3 | platform/format: "D3: ..." (3 tests); shape checks in `_shared.mjs` |
| P11 | Ids are random UUIDs, not guessable sequences | SPEC, D7 | platform/format: "D7: user ids...", "D7: org ids..." |
| P12 | Default `limit` 50; over 100 treated as 100 | SPEC, D8 | platform/pagination: "the default limit is 50", "D8: a limit over 100...", "limit=100 returns 100..." |
| P13 | `limit` 0, negative, decimal or non-numeric is 400 | SPEC, D8 | platform/pagination: "D8: limit=0...", "negative", "decimal", "non-numeric", "limit=0 on the member list" |
| P14 | A cursor the server did not issue, or a tampered one, is 400 | SPEC, D7 | platform/pagination: "D7: a cursor the server did not issue...", "...one character changed" |
| P15 | A cursor from another route is 400 | D7 | platform/pagination: "D7: a cursor from the org list used on a member list", "...member list used on the org list" |
| P16 | Items oldest first; `next_cursor` null at the end; empty list shape | SPEC | platform/pagination: "D7: items come back oldest first...", "next_cursor is null on the last page", "an empty list...", "the member list pages oldest first..." |
| P17 | 401 before 400 and 404 before 400 on list query problems | D1 | platform/pagination: "D1: a bad limit without a token...", "D1: a bad cursor on another org's member list..." |
| A1 | Register returns `201 {user, token}`; user shape `id, email, name, created_at` | SPEC, D10 | identity/register: "register: returns 201 {user, token}", "the token works on /api/me" |
| A2 | Email is lower-cased; duplicate email in any case is 409 `email_taken` | SPEC, D4 | identity/register: "D4: ..." (4 tests), "two concurrent registrations..." |
| A3 | Surrounding spaces make an email invalid | D4 | identity/register: "D4: an email with surrounding spaces..." |
| A4 | Password 10 to 1,024 code points | SPEC, D11 | identity/register: "D11: password of 9 / 10 / 1,024 / 1,025 characters", "counts Unicode code points" (2) |
| A5 | Name 1 to 200 characters; email at most 254 and looks like an address | D11 | identity/register: "D11: name...", "D11: an email over 254...", "D11: a value that does not look like an email" |
| A6 | Missing fields are 400; a failed register does not take the email | DERIVED | identity/register: "each missing field...", "a failed register does not take the email" |
| A7 | Login returns `200 {user, token}`, case-insensitive email | SPEC, D4 | identity/session: "login: right password...", "D4: login with the email in another letter case" |
| A8 | Login failure is 401 `unauthenticated` with the same message whether the email exists | SPEC | identity/session: "wrong password", "unknown email", "the message is the same..." |
| A9 | `GET /api/me` returns `200 {user}` | SPEC | identity/session: "me: returns 200 {user}..." |
| A10 | Missing, made-up, altered or malformed tokens return 401 | SPEC | identity/session: "me: no token...", "a made-up token", "one character changed", "malformed Authorization header" |
| A11 | Logout returns 204; that token is rejected with 401 afterwards; other sessions stay valid | SPEC | identity/session: "logout: ..." (6 tests), "logging in again after logout..." |
| A12 | More than 10 failed logins in 60 s give 429 `rate_limited` with `Retry-After`: 10 wrong attempts are 401 and the right password then logs in; the 11th wrong attempt is itself 429; after 11 the right password is 429 | SPEC, D12 (changed 13:25) | identity/login-limit: "D12: 10 wrong attempts are each 401...", "the 11th wrong attempt is itself 429...", "after 11 wrong attempts the right password is 429..." |
| A13 | Counted per lower-cased email, unknown emails too; other emails unaffected; a success does not clear the count; attempts while limited stay 429; existing tokens keep working | D12 | identity/login-limit: "the count is per lower-cased email...", "an email that has no account...", "does not affect another email", "a success does not clear the count", "while limited, further attempts stay 429", "an existing token keeps working...", "concurrent wrong attempts..." |
| A14 | No password, hash or token in any user object or response | SPEC | platform/format: "secrets: ..." (3 tests) |
| O1 | `POST /api/orgs` returns `201 {org}`; creator becomes owner | SPEC | identity/orgs: "create returns 201 {org}", "the creator becomes owner" |
| O2 | Slug `^[a-z0-9-]{3,40}$`, upper case rejected | SPEC, D13 | identity/orgs: "D13: ..." (5 tests) |
| O3 | Duplicate slug is 409 `slug_taken`, also under concurrency | SPEC | identity/orgs: "a duplicate slug...", "two concurrent creates with one slug..." |
| O4 | `GET /api/orgs` lists only the caller's orgs, each with the caller's `role` | SPEC, D14 | identity/orgs: "D14: ..." (2 tests), "the list does not include orgs the caller is not in", "a removed member no longer sees the org" |
| O5 | `GET /api/orgs/{orgId}` returns `200 {org}` for owner and staff, 404 for others and unknown ids | SPEC | identity/orgs: "an owner gets 200 {org}", "staff get 200", "a non-member gets 404", "an unknown or malformed org id" |
| M1 | Owner adds a member: `201 {user, role}`; email matched in any case | SPEC, D4 | identity/members: "an owner adds staff...", "adds another owner", "D4: adding a member matches..." |
| M2 | Role must be `owner` or `staff` | D15 | identity/members: "D15: a role other than...", "D15: a missing role or email" |
| M3 | Unknown email is 404; once the email is well-formed this holds even with a bad role (D1a); a malformed or missing email, or a known user with a bad role, is 400; staff are 403 | SPEC, D15, D1a | identity/members: "an email with no user...", "D1a: a well-formed unknown email with a bad role...", "D1a: a malformed email with a bad role...", "D1a: a registered user's email with a bad role...", "D15: staff adding an unknown email..." |
| M4 | Already a member (any role, also yourself) is 409 `already_member` and changes nothing | SPEC, D15 | identity/members: "adding someone already a member...", "D15: adding yourself...", "already_member leaves the existing role unchanged" |
| M5 | Member list `{user, role}` items, staff may read | SPEC | identity/members: "staff can list members..." |
| M6 | PATCH role: `200 {user, role}`; bad role 400; non-member 404; staff 403 | SPEC | identity/members: PATCH tests (6) |
| M7 | DELETE: 204; non-member 404; removed user loses access; staff 403 | SPEC | identity/members: DELETE tests (6) |
| M8 | Removing or demoting the last owner is 409 `last_owner` | SPEC | identity/last-owner: first six tests |
| M9 | Two owners demoting or removing each other at once: exactly one succeeds, one owner remains | SPEC | identity/last-owner: "two owners demoting each other at once", "demoting themselves at once", "removing each other at once", "one demotes the other while the other leaves" |
| T1 | No token is 401; non-members and other tenants' owners and staff get 404, never 403 | SPEC | identity/tenancy: "tenancy: ..." (4 tests), "the cross-tenant 404 matches..." |
| T2 | Staff read 200; staff write 403 `forbidden`; refused calls change nothing | SPEC | identity/tenancy: "staff can read", "staff get 403...", "nothing changed after the refused calls" |
| T3 | Members of another org cannot be reached through this org's path | SPEC | identity/tenancy: "the owner of org B cannot act on org B members through org A", "the owner of org A cannot act on org B members..." |
| T4 | Order 401, 404, 403, 400, 409 when two problems apply | SPEC, D1 | identity/tenancy: "D1: ..." (9 tests) |

## Requirements with no test

| Req | Statement | Why no test |
|---|---|---|
| N1 | Tokens expire after 24 hours | Cannot be reached in a test run without a clock control the spec does not give. |
| N2 | Passwords stored as a slow salted hash | Not visible through the API. Covered only indirectly: no hash appears in any response. |
| N3 | The 60-second window passes and logins work again | Would need a 60-second sleep; the rules allow sleeps only in the two gated file kinds. |
| N4 | Ready within 60 s of `docker compose up`; data survives restart | Test writers never start or restart Docker. |

## ASSUMED (spec and DECISIONS.md both silent; nothing asserted)

| Id | Open point | What the tests do |
|---|---|---|
| X1 | Org `name` length limits | Only a missing or empty name is tested (400). No upper bound is asserted. |
| X2 | Order of `GET /api/orgs` items: by org creation or by when the caller joined | The pagination test uses orgs the caller created, where both orders agree. The D14 test finds items by id. |
| X3 | Whether a cursor from one org's member list is accepted on another org's member list (same route, other path) | Not tested. Only cross-route cursors are asserted. |
| X4 | Whether an unknown route without a token is 404 (D5) or 401 (D1) | D5 tests send a valid token where the route needs one, except `/api/health` and `GET /api/auth/login`, which take no token. |
| X5 | Whether a body over 1 MB without a token is 401 or 413 | Not tested; 413 tests send a valid token or use a public route. |
| X6 | What the loser of two owners demoting or removing each other gets: 409 `last_owner`, or 403/404 because it is no longer an owner or member by the time it runs (D1) | The cross-demote and cross-remove tests accept 409 `last_owner`, 403 `forbidden` or 404 `not_found` for the loser, and assert exactly one success and exactly one owner left. Self-demotion at once must give 200 and 409 `last_owner`. |
| X7 | How many 401s concurrent wrong logins may get before the limit applies | The concurrent test asserts only 401 or 429 per attempt and a 429 afterwards. |
| X8 | Whether `GET /api/orgs/{orgId}/members` with a malformed (non-UUID) id is 404 | Asserted 404 only for `GET /api/orgs/{orgId}` (a resource that does not exist). |
