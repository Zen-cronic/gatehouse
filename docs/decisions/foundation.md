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
| F9 | Cursor binding | D7 binds a cursor to its list. In code that is the method, the exact path with its ids, and the validated values of the filters the route declares. Query parameters the route does not declare are ignored and are not part of the binding. | D7, D2 |
| F10 | `Idempotency-Key` characters | Bytes 0x20 to 0x7E, so a space inside the key is allowed. | "Printable ASCII" |
| F11 | Unexpected errors | 500 with code `internal_error` and a fixed message. The log line carries the error type, the database error code and the stack, never the database's message or detail. | A database message can quote the values of the failed statement |
| F12 | Safety nets | A PostgreSQL data exception (class 22) that slips past validation is answered as 400 `validation_error`. A violation of the stock CHECK is answered as 409 `sold_out`. | "Never a 500" for malformed input; the database refusing an oversell is still a sold-out answer |
| F13 | Requests the HTTP parser rejects | 400 `validation_error` in the standard error body; headers that are too large are 413 `payload_too_large`. The connection is closed. | Keeps every non-2xx in the spec's status table |
| F14 | Response headers | Every response carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. | Responses hold personal data and tokens |
| F15 | Uploads | The multipart body is read whole (the route's size limit applies first) by a small reader in `src/http/multipart.ts`. The part named `file` is accepted with or without a filename. The route's body limit is the file limit plus 64 KB for the multipart framing. | No extra dependency, and the size checks stay in one place |

## Identity

| Id | Open point | Our call | Why |
|---|---|---|---|
| F16 | Bearer tokens | 256 random bits. The database stores only the SHA-256 of a token. | A slow hash is for low-entropy secrets; a random token needs none, and a leaked database still yields no usable token |

## Data model

| Id | Open point | Our call | Why |
|---|---|---|---|
| F17 | Whole-second columns | `starts_at`, `ends_at`, `sales_start`, `sales_end` and `orders.expires_at` are `timestamptz(0)`: rounded to the second when written. | D3 shows whole seconds; the value a client sees is then exactly the value the server compares against |
| F18 | Order status shown | A pending order whose `expires_at` has passed is shown as `expired` by the serializer, before the sweeper has changed the row. | D29 |
| F19 | Stock counters | `held` counts units of pending orders; `sold` counts units with a live ticket, complimentary tickets included. | E3; an import must reduce `remaining` |
| F20 | Local times | Stored as text exactly as sent, beside the UTC instants. | D18; they must not pass through a time zone conversion on the way back |
| F21 | Cover flag | `events.has_cover` says whether a cover exists, so building `cover_url` needs no join. | The event shape is read on hot routes |
| F22 | Ledger rules in the database | Updates, deletes and truncation of `ledger_entries` are refused by triggers. Unique indexes allow at most one `payment` entry per order and one entry per refund. | "Append-only", and a double charge is refused even if application code is wrong |
| F23 | Webhook fan-out | The deliveries for an event are created with the event, for the webhooks subscribed at that moment. A webhook registered later does not receive earlier events. | E5: one logical delivery per action and subscribed webhook |
| F24 | Ticket codes in payloads | `enqueueWebhookEvent` removes every key named `code` from the payload it stores. | D30, enforced at the seam instead of in each caller |
| F25 | Deleting a webhook | The row is deleted, and its deliveries and attempts with it. | D42 |
| F26 | `bigint` values | Read as JavaScript numbers. | Every value this app stores is far below 2^53 |

## Runtime

| Id | Open point | Our call | Why |
|---|---|---|---|
| F27 | Generated secrets | A one-shot `init` service writes a random database password and a random application key into a named volume when they are missing. Keys for single purposes (cursor signing) are derived from the application key. The files are world-readable inside that volume because the database and the API run as different users. | E7 |
| F28 | Module format | TypeScript compiled to CommonJS. | Imports need no file extensions, which removes a common source of build errors |
| F29 | Migration order | A migration with a lower number than one already applied still runs. | Module builders own separate number ranges that land in any order |
| F30 | Trailing slash | `/api/events/` is not `/api/events`; it is an unknown route. | One spelling per route |
