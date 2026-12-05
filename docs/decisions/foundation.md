# Decisions: foundation

Judgment calls made while building the skeleton, the request pipeline and the schema. `SPEC.md` and section A of `DECISIONS.md` win wherever they speak; these fill what they leave open.

## Request pipeline

| Id | Open point | Our call | Why |
|---|---|---|---|
| F1 | When the body is read | The token, the path resources and the role are checked before the request body is read or decoded. A request with no token and a broken or oversized body is a 401, not a 400 or 413. | D1 puts 401, 404 and 403 ahead of every body problem, and unauthenticated callers cannot make the server parse large bodies |
| F2 | A path id that is not a UUID | 404 `not_found`, the same as an unknown id. | It names no resource, and a 400 would tell a caller something about id formats |
| F3 | Unknown routes and tokens | A path that matches no route is a 404 whether or not a token is sent. Public routes ignore the Authorization header, even a bad one. | "Anyone, no auth" |
| F4 | HEAD | A HEAD request to a GET route answers like the GET with no body. Every other wrong method is a 404 (D5). | Standard HTTP behaviour that clients and proxies expect |
| F5 | JSON content type | `application/json`, with or without parameters such as `charset`. Other JSON-like types are rejected. A body sent to a route that takes none is ignored. | D6 |
| F6 | Text values | A string with a NUL character or broken Unicode (a lone surrogate) is a 400, and so is a body that is not valid UTF-8. String lengths are counted in Unicode code points. | PostgreSQL cannot store NUL in text; D11 counts code points |
| F7 | Email format | One `@`, no spaces or control characters, and a dot in the domain part. | D11 says only "must look like an address" |
| F8 | `limit` spelling | Digits only. Leading zeros are allowed (`010` is 10), `0` and `00` are a 400, and any number above 100, however long, is 100. | D8 |
| F9 | Cursor binding | D7 binds a cursor to its list. In code that is `GET`, the exact path with its ids, and the validated values of the filters the route declares. Query parameters the route does not declare are ignored and are not part of the binding. A HEAD request uses the cursors of its GET (F4). Only the exact cursor text the server issued is accepted: the server builds the cursor it would issue for that position and compares the two character for character. | D7, D2 |
| F10 | `Idempotency-Key` characters | Bytes 0x20 to 0x7E, so a space inside the key is allowed. | "Printable ASCII" |
| F11 | Unexpected errors | 500 with code `internal_error` and a fixed message. The log line carries the error type, the database error code and the stack, never the database's message or detail. | A database message can quote the values of the failed statement |
| F12 | Safety nets | A PostgreSQL data exception (class 22) that slips past validation is answered as 400 `validation_error`. A violation of the stock CHECK is answered as 409 `sold_out`. | "Never a 500" for malformed input; the database refusing an oversell is still a sold-out answer |
| F13 | Requests the HTTP parser rejects | 400 `validation_error` in the standard error body; headers that are too large are 413 `payload_too_large`. The connection is closed. | Keeps every non-2xx in the spec's status table |
| F14 | Response headers | Every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. | Responses hold personal data and tokens |
| F15 | Uploads | The multipart body is read whole (the route's size limit applies first) by a small reader in `src/http/multipart.ts`. The part named `file` is accepted with or without a filename. The route's body limit is the file limit plus 64 KB for the multipart framing. | No extra dependency, and the size checks stay in one place |
| F40 | Unknown route and the body | An unknown route or a wrong method is answered 404 before the body is read, so no body, however large or malformed, changes that answer. | D5 |
| F41 | Long path ids | A path id of any length reaches the route: no token is 401, and with a token an id that is not a UUID is 404. A URL too long for the server to read at all (the request line and headers together pass 16 KB) is a 413 from the HTTP layer, before any route is known. | D1 |
| F42 | Multipart uploads | The whole body must be well formed, from the first delimiter to the closing one, before any bytes are used. The file is the first part whose `Content-Disposition` has the parameter `name` equal to `file`; parameters are read one at a time, so text inside a quoted file name is never read as a parameter. Anything else is a 400 at stage 4, before the handler. | A cut-off or ambiguous upload must not be imported |
| F43 | Logged stack | The stack of a logged error is the text after the error's own header line, found by the exact message, never by which lines look like frames. If the header cannot be found, no stack is logged. A database error is logged with its code and the names of the constraint, table and column only. | A database message can quote the values of a failed statement |

## Identity

| Id | Open point | Our call | Why |
|---|---|---|---|
| F16 | Bearer tokens | 256 random bits. The database stores only the SHA-256 of a token. | A slow hash is for low-entropy secrets; a random token needs none, and a leaked database still yields no usable token |

| F31 | Password hashing | argon2id from `node:crypto` with 19 MiB of memory, 2 passes and 1 lane (the OWASP minimum), a 16-byte salt and a 32-byte tag, stored as a PHC string. At most 4 hashes run at once; further requests wait in line. | The spec asks for a slow salted hash; the cap keeps a burst of logins from using every worker thread |
| F32 | Timing | Login always does one full hash, against a throwaway hash when the email has no account. Register hashes the password before it looks at the email. | Response time must not show whether an email exists |
| F33 | Login input | The email is any string of 1 to 254 characters, lower-cased; a malformed address is a failed login (401, counted), not a 400. A password over 1,024 characters is a 400. An empty password is a failed login. | Login should not describe the account rules beyond what register already shows |
| F34 | Limit under concurrency | Failed attempts for one email are recorded one at a time under a per-email lock. However many arrive together, exactly 11 are answered 401 and the rest 429. `Retry-After` is the number of seconds until the eleventh most recent failure leaves the 60-second window. | D12 says a 429 is not counted, so the count can never pass 11 |
| F35 | Limit and the right password | The limit is checked before the password and again after it, so a right password that arrives while the limit comes on still gets 429. | D12 |
| F36 | Org list order | `GET /api/orgs` is ordered by when each org was created, not by when the caller joined it. The member list is ordered by when each member was added. | D7: lists are in creation order of the items they return |
| F37 | Org name | 1 to 200 characters, like the other names (D11, D16). Need not be unique. | The spec gives no limit |
| F38 | Role change to the same role | Returns 200 and changes nothing. Promoting never hits the last-owner rule. | PATCH is a "set" |
| F39 | Last-owner check | Inside the lock the rule counts the owners other than the target. A member removed by a request that finished while this one waited gives 404. | D43 |

## Data model

| Id | Open point | Our call | Why |
|---|---|---|---|
| F17 | Time precision | `starts_at`, `ends_at` and `orders.expires_at` are `timestamptz(0)`, whole seconds. `sales_start` and `sales_end` are `timestamptz(3)`: an input time keeps its fraction to the millisecond for the end-after-start check, in storage and when the server decides whether sales are open, so two times sent within one second stay in order. Digits past the third are dropped. Responses show whole seconds, cut, not rounded. | D3 accepts fractions on input and shows whole seconds |
| F18 | Order status shown | A pending order whose `expires_at` has passed is shown as `expired` by the serializer, before the sweeper has changed the row. | D29 |
| F19 | Stock counters | `held` counts units of pending orders; `sold` counts units with a live ticket, complimentary tickets included. | E3; an import must reduce `remaining` |
| F20 | Local times | Stored as text exactly as sent, beside the UTC instants. | D18; they must not pass through a time zone conversion on the way back |
| F21 | Cover flag | `events.has_cover` says whether a cover exists, so building `cover_url` needs no join. | The event shape is read on hot routes |
| F22 | Ledger rules in the database | Updates, deletes and truncation of `ledger_entries` are refused by triggers. Unique indexes allow at most one `payment` entry per order and one entry per refund. | "Append-only", and a double charge is refused even if application code is wrong |
| F23 | Webhook fan-out | The deliveries for an event are created with the event, for the webhooks subscribed at that moment. A webhook registered later does not receive earlier events. | E5: one logical delivery per action and subscribed webhook |
| F24 | Ticket codes in payloads | `enqueueWebhookEvent` removes every key named `code` from the payload it stores. | D30, enforced at the seam instead of in each caller |
| F25 | Deleting a webhook | The row is deleted, and its deliveries and attempts with it. | D42 |
| F26 | `bigint` values | Read as JavaScript numbers. A value outside the range a number holds exactly (past 2^53 - 1) makes the query fail, a 500, instead of being rounded, so no response can carry an amount that is off by a cent. `price_cents` is capped at 100,000,000, `quantity` at 1,000,000 and `max_per_order` at 1,000, in validation (constants in `src/shared/limits.ts`) and as CHECK constraints. One sold-out ticket type at both caps is 10^14 cents; the line is about 9 x 10^15. | Exact money matters more than answering; the caps are far above any real ticket and keep real totals far below the line |

## Runtime

| Id | Open point | Our call | Why |
|---|---|---|---|
| F27 | Generated secrets | A one-shot `init` service writes a random database password and a random application key into a named volume when they are missing. Keys for single purposes (cursor signing) are derived from the application key. The files are world-readable inside that volume because the database and the API run as different users. | E7 |
| F28 | Module format | TypeScript compiled to CommonJS. | Imports need no file extensions, which removes a common source of build errors |
| F29 | Migration order | A migration with a lower number than one already applied still runs. | Module builders own separate number ranges that land in any order |
| F30 | Trailing slash | `/api/events/` is not `/api/events`; it is an unknown route. | One spelling per route |
