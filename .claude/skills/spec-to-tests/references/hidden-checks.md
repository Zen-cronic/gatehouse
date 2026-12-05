# Hidden checks: what reviewers and graders usually test

Specs describe the happy path. Tests written by others usually also check the items below. Walk the list for each requirement and add the ones that apply as `DERIVED` cases.

## Input validation

- Required field missing, null, empty string, whitespace only.
- Wrong type (string for number, array for object), extra unknown fields (rejected or ignored, and which).
- Length and range limits: zero, negative, one past the maximum, very large numbers, floats where integers are expected.
- Format: email, URL, UUID, date (invalid day, leap year, time zone offset), currency with too many decimals.
- Unicode: accents, emoji, right-to-left text, leading or trailing spaces, case differences in lookups.
- Injection-shaped input: SQL quotes, HTML and script tags, path traversal (`../`), shell metacharacters. The expected result is safe handling, not a crash.

## HTTP status codes

| Case | Usual code |
|---|---|
| Created | 201 with a `Location` or the new id |
| Valid request, nothing to return | 204 |
| Malformed body or bad parameter | 400 |
| Not logged in | 401 |
| Logged in but not allowed | 403 |
| Resource does not exist (or must not be revealed) | 404 |
| Method not allowed | 405 |
| Duplicate or version conflict | 409 |
| Valid JSON that fails validation | 422 (or 400, match the project) |
| Rate limited | 429 with `Retry-After` |
| Unexpected failure | 500 with no stack trace in the body |

## Error shape

- One consistent error body across endpoints, for example `{"error": {"code": "...", "message": "...", "field": "..."}}` or RFC 9457 problem details.
- Field-level errors name the field. Messages are human-readable and leak no internals (no SQL, paths or stack traces).
- Content type is JSON for API errors, even on 404 and 500.

## Edge cases

- Empty collections, a single item, exactly the page size, one more than the page size.
- Pagination: stable ordering, cursor or offset past the end, invalid cursor.
- Sorting and filtering on fields with nulls and ties.
- Time: boundaries at midnight, daylight-saving changes, server and client in different zones, timestamps in UTC.
- Money and quantities: rounding, zero, negative refunds, currency mismatch.
- Files: empty file, wrong type with a right extension, file over the limit.

## Auth and permissions

- No token, an expired token, a malformed token, a token for another user.
- A user reading or changing another user's resource by guessing its id (should be 404 or 403, never the data).
- Role checks on every write endpoint, not only on the UI.
- Logout or password change invalidates old sessions when the spec implies it.

## Idempotency, duplicates and concurrency

- The same request twice (double click, retry after timeout): one effect, or an explicit 409.
- An `Idempotency-Key` header, when the API takes one: same key and body gives the same result. Same key with a different body is rejected.
- Two writers at once: unique constraints hold, counters do not lose updates, no partial writes.
- A failure halfway: the operation rolls back, and no side effect (email sent, charge made) happens for a failed request.

## State machines

- Every disallowed transition is refused, not only the ones the spec names (for example, a cancelled item cannot be confirmed, refunded twice or reopened).
- The same transition twice: the second is a no-op with the same result, or a clear 409, never a second side effect.
- The order of checks: when a request is both in the wrong state and invalid in another way (not found, not allowed, bad input), which error wins. Pick one order, keep it across endpoints and test it.

## Rate limits

- Which key is counted: per user, per IP, per account, or per user and route. Lookups on emails and usernames are case-folded, so the same address in upper and lower case shares one counter.
- Whether a success resets the count (failed logins usually reset on success; request budgets usually do not).
- Unknown identities are counted too: failed logins for an email that does not exist still hit the limit, so the limit cannot be used to learn which accounts exist.
- A 429 carries `Retry-After` as a whole number of seconds, and the limit lifts when it says.
- **A limit must not become a lockout.** A failed-login limit keyed on the identity alone (the email) lets anyone lock any user out, an admin included, by sending a few bad passwords. Key it on the identity plus the client address, and test that after the limit is hit from one address, the correct password from another address still logs in. Cap the limiter's memory (bound the identity's length, evict old keys) so unknown identities cannot grow it without limit.

## Per-user limits under concurrency

- A limit per user ("at most 4 per person") holds when the same user sends many requests at once, not only one after another. Check it in the same transaction or lock as the write.
- The limit counts what is stored, not what was requested: a refused or rolled-back request does not use up the allowance.

## Changes to stored data mid-build

- A column or rule added partway through: what existing rows become (a default, a backfill, or an explicit "unknown"), and a test that reads an old row after the change.
- Old clients and old data still work, or the change says why not.

## Observability and contracts

- Response fields and names match the spec exactly (casing, units, date format).
- Backward compatibility: existing fields keep their meaning.
- Logs carry no secrets or personal data.
