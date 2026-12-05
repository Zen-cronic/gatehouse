# Trace: check-in, attendees, CSV, covers and webhooks

Spec: `SPEC.md` ("API: check-in, attendees, CSV and cover images", "Webhooks", "Runtime contract") and `DECISIONS.md` D1 to D8, D23, D30, D35 to D42.

Origin is `SPEC` (written in the spec), `DECISION` (a call in `DECISIONS.md`, named in the test title), `DERIVED` (follows from the spec, to be confirmed) or `ASSUMED` (both documents are silent: nothing is asserted).

Test files are under `tests/door/` and `tests/webhooks/`. Files named `*.delivery.test.mjs` run only when `WEBHOOK_TEST_HOST` is set.

Status, last run against `http://localhost:8080` with `node --test --test-force-exit --test-timeout=60000 <file>`:

- `tests/webhooks/`: `access` 16 of 16, `address-rules-ipv4` 9 of 9, `address-rules-ipv6-names` 12 of 12, `registration-validation` 11 of 11, `registration` 17 passed and 2 skipped (the two real-name tests, because this machine's DNS resolves `example.com` and `example.org` to 127.0.0.1). The five `*.delivery.test.mjs` files were skipped: `WEBHOOK_TEST_HOST` was not set.
- `tests/door/`: `access` 11 of 11, `attendees-pagination` 12 of 12, `cover-fetch` 11 of 11, `cover-upload` 15 of 15, `csv-import-rejects` 14 of 14, `malformed` 10 of 10, `precedence` 9 of 9. Red only where a test needs the refund or ledger route, which answered 404 on that stack: `attendees` 10 of 11, `check-in` 12 of 13, `concurrency-check-in` 4 of 5, `csv-import` 16 of 17, and `csv-export` 5 of 14 (its setup refunds a ticket, so 9 tests were cancelled).

## Names and DNS

No test depends on how the machine resolves a name, except the ones listed here.

- A test that only needs "a webhook URL the API accepts" uses `HOOK_URL` or `hookUrl()` from `tests/helpers/webhooks.mjs`: a unique host under the reserved `.invalid` domain, which never resolves. D40 accepts a host that does not resolve at registration, and nothing is ever sent to it. This covers every test in `access`, `registration` and `registration-validation` apart from the two below.
- URLs that must be refused for their scheme, shape or user name (W7, W7.a, W8) also use `.invalid` hosts, so the 400 comes from the rule under test and not from an address check.
- `registration`: "a real public name that resolves to a public address is accepted (example.com)" and "(example.org)" cover U8. Each resolves the name with `node:dns` first and skips, naming the machine's DNS as the reason, when the answer is a loopback or private address.
- `address-rules-ipv6-names`: the four "a public name that resolves to ..." tests cover U7. Each skips when this machine does not resolve the name to the expected inner address.
- Delivery tests use `WEBHOOK_TEST_HOST` only.

## Check-in

| Req | Statement | Origin | Test |
|---|---|---|---|
| C1 | A valid ticket for this event becomes `checked_in` with a `checked_in_at` timestamp, and the answer is `200 {ticket}` | SPEC | check-in: "an owner checks in a valid ticket: 200 {ticket} with status checked_in" |
| C1.a | `checked_in_at` is UTC with whole seconds | DECISION D3 | same test |
| C2 | Owner and staff may check in | SPEC | check-in: "a staff member may check in a ticket"; access: "a staff member may use every route", "an owner may use every route" |
| C3 | A second check-in returns 409 `already_checked_in` | SPEC | check-in: "a second check-in of the same ticket: 409 already_checked_in" |
| C3.a | The first `checked_in_at` is kept after a refused repeat | DERIVED | check-in: "the first checked_in_at is kept after a refused second check-in" |
| C4 | A void ticket returns 409 `ticket_void` (refunded) | SPEC | check-in: "a refunded ticket is void: 409 ticket_void" |
| C4.a | Tickets voided by an event cancellation return 409 `ticket_void`, checked-in ones included | SPEC | check-in: "every ticket of a cancelled event is void: 409 ticket_void, checked-in tickets included" |
| C5 | An unknown code returns 404 | SPEC | check-in: "an unknown code: 404 not_found" |
| C6 | A ticket for a different event returns 404 | SPEC | check-in: "a code from another event of the same org: 404, and the ticket stays valid" |
| C6.a | A code from another org returns 404 and changes nothing | SPEC | check-in: "a code from another org is a 404 at this door, and this org cannot be used at theirs" |
| C7 | The buyer sees the check-in on the order | DERIVED | check-in: "the buyer sees the check-in on the order" |
| C8 | A missing or non-string `code` is 400 `validation_error` | DERIVED | check-in: "a missing code: 400 validation_error", "a code that is not a string: 400 validation_error" |
| C8.a | An unknown body field is 400 | DECISION D2 | check-in: "D2: an unknown field in the body: 400 validation_error" |
| C9 | Two scanners with the same code at the same moment: exactly one 200 | SPEC | concurrency-check-in: "25 parallel check-ins of one ticket: exactly one 200, the rest 409 already_checked_in", "an owner and a staff member scanning one code at the same moment: exactly one 200", "ten different tickets checked in at once, each scanned twice: every ticket is admitted once", "a late scan after a parallel burst still answers 409 already_checked_in" |
| C10 | A check-in racing a refund of the same ticket: exactly one wins (`ticket_checked_in` or `ticket_void` for the loser) | DERIVED | concurrency-check-in: "a check-in racing a refund of the same ticket: exactly one of the two wins" |

## Attendees

| Req | Statement | Origin | Test |
|---|---|---|---|
| A1 | The list is paginated tickets with holder and status | SPEC | attendees: "D35: items are tickets with the holder, the status and ticket_type_name" |
| A1.a | Items are the ticket object plus `ticket_type_name`; imported tickets have `order_id: null` and `price_cents: 0` | DECISION D35 | attendees: the test above and "D35: imported tickets have order_id null, price_cents 0 and the holder from the file" |
| A2 | Items come oldest first | SPEC | attendees: "items come oldest first"; attendees-pagination: "walking the cursor returns every ticket once, oldest first" |
| A3 | Owner and staff may read it | SPEC | attendees: "a staff member reads the same list"; access matrix |
| A4 | `?q=` matches a case-insensitive substring of the holder's name or email | SPEC | attendees: "q matches a case-insensitive substring of the holder name", "q matches a case-insensitive substring of the holder email", "q with no match returns an empty list" |
| A5 | `%` and `_` in `q` are matched literally | SPEC | attendees: "a percent sign in q is matched literally", "an underscore in q is matched literally" |
| A6 | The status follows a check-in and a refund | DERIVED | attendees: "the status follows a check-in and a refund" |
| A7 | Only this event's tickets are listed; no tickets gives an empty list | DERIVED | attendees: "an event with no tickets has an empty list, and lists only its own tickets" |
| A8 | Default limit 50, max 100, a limit over 100 is treated as 100 | SPEC | attendees-pagination: "the default limit is 50 and next_cursor points at the rest", "a limit over 100 is treated as 100", "limit=1 returns one item", "the last page has next_cursor null" |
| A9 | A limit under 1 returns 400 | SPEC | attendees-pagination: "a limit under 1: 400 validation_error" |
| A9.a | A decimal or non-numeric limit returns 400 | DECISION D8 | attendees-pagination: "D8: a decimal or non-numeric limit: 400 validation_error" |
| A10 | A cursor the server did not issue returns 400 | SPEC | attendees-pagination: "a cursor the server did not issue: 400 validation_error" |
| A10.a | Cursors are signed and bound to the list that issued them; a different limit is fine | DECISION D7 | attendees-pagination: "D7: a cursor that was changed after it was issued: 400 validation_error", "D7: a cursor issued by another route: 400 validation_error", "D7: a cursor is bound to its list: another event or another filter is a 400, another limit is fine" |
| A11 | `q` and the cursor work together | DERIVED | attendees-pagination: "q and limit work together" |

## CSV import

| Req | Statement | Origin | Test |
|---|---|---|---|
| I1 | Each valid row issues one complimentary ticket (price 0, no order) with that holder; the answer is `200 {imported, errors}` | SPEC | csv-import: "valid rows each issue one complimentary ticket with that holder" |
| I1.a | No ledger entry and no order is written | SPEC | csv-import: "an import writes no ledger entry and creates no order" |
| I2 | Owner and staff may import | SPEC | csv-import: "a staff member may import"; access matrix |
| I3 | Invalid rows are skipped and reported as `errors: [{row, reason}]`, `row` counting data rows from 1; valid rows are still imported | SPEC | csv-import: "invalid rows are skipped and reported by data row number; valid rows are still imported", "a file whose rows are all invalid: 200 with imported 0" |
| I3.a | A row is invalid for a malformed email, an empty or over-long name, a wrong column count or an unknown ticket type | DECISION D36 | same first test |
| I4 | `ticket_type` is a ticket type name of this event | SPEC | csv-import: "rows may name different ticket types of the event" |
| I4.a | A name shared by several ticket types uses the oldest | DECISION D36 | csv-import: "D36: a name shared by several ticket types uses the oldest one" |
| I5 | The header row is required and holds exactly the three columns, in any order | DECISION D36 | csv-import: "D36: the header columns may come in any order"; csv-import-rejects: "D36: a file without the header row: 400 validation_error, nothing imported", "D36: a header with a missing, extra or unknown column: 400 validation_error", "an empty file: 400 validation_error" |
| I5.a | A header with no data rows imports nothing and answers 200 | DERIVED | csv-import: "a header with no data rows: 200 with nothing imported" |
| I6 | Blank lines are skipped and not counted | DECISION D36 | csv-import: "D36: blank lines are skipped and not counted in row numbers" |
| I7 | A UTF-8 byte order mark is ignored | DECISION D36 | csv-import: "D36: a UTF-8 byte order mark before the header is ignored" |
| I8 | Emails are lower-cased | DECISION D36 | csv-import: "D36: emails are lower-cased" |
| I9 | The file is UTF-8 CSV: quoted cells, CRLF and non-ASCII names are read | DERIVED | csv-import: "quoted cells, CRLF row ends and non-ASCII names are read as CSV" |
| I10 | Drafts can be imported into | DECISION D36 | csv-import: "D36: a draft event can be imported into" |
| I11 | Importing into a cancelled event is 409 `event_cancelled` | DECISION D23 | csv-import: "D23: importing into a cancelled event: 409 event_cancelled" |
| I12 | An imported ticket is a normal ticket: it checks in, and its holder sees it in `/api/me/tickets` | DERIVED | csv-import: "an imported ticket can be checked in, and its holder finds it under /api/me/tickets" |
| I13 | More valid rows than `remaining` for any ticket type: 409 `sold_out`, nothing created | SPEC | csv-import-rejects: "more valid rows than remaining: 409 sold_out and nothing is created", "one ticket type over its remaining refuses the whole file, the other types included", "tickets already sold count: an import that no longer fits is refused" |
| I13.a | Only valid rows count against `remaining`; imported tickets lower `remaining` | DERIVED | csv-import-rejects: "only valid rows count against remaining, and an exact fit is imported"; csv-import: "imported tickets take stock away from buyers" |
| I14 | More than 1,000 data rows: 413 `payload_too_large` | SPEC | csv-import-rejects: "exactly 1,000 data rows are imported", "1,001 data rows: 413 payload_too_large and nothing is created" |
| I15 | A file over 1,048,576 bytes: 413 `payload_too_large` | SPEC | csv-import-rejects: "a file of 1,048,577 bytes: 413 payload_too_large", "a file of exactly 1,048,576 bytes is not too large" |
| I16 | A missing `file` part or a body that is not multipart is a 400 | DECISION D36 | csv-import-rejects: "D36: a multipart body with no file part: 400 validation_error", "D36: a body that is not multipart: 400 validation_error" |
| I17 | The file name and declared type of the part do not matter | DERIVED | csv-import-rejects: "the file is read as CSV whatever its file name or declared type says" |

## CSV export

| Req | Statement | Origin | Test |
|---|---|---|---|
| X1 | `200 text/csv` | SPEC | csv-export: "answers 200 with content type text/csv" |
| X2 | Columns are `ticket_id, email, name, ticket_type, status, checked_in_at` | SPEC | csv-export: "the first row is the header ticket_id,email,name,ticket_type,status,checked_in_at, with seat after ticket_type once seats exist" (accepts the six columns, or the same with `seat` after `ticket_type`; rows are read by column name, and an ordinary ticket has an empty `seat` cell) |
| X3 | Every ticket of the event in every status | SPEC | csv-export: "every ticket of the event is listed once, in every status", "an event with no tickets exports the header row only", "a cancelled event still exports, with every ticket void" |
| X4 | `checked_in_at` is empty until check-in | DECISION D37 | csv-export: "D37: checked_in_at is empty until check-in, then the check-in time" |
| X5 | No ticket codes in the export | DECISION D30 | csv-export: "D30: no ticket code appears anywhere in the file" |
| X6 | RFC 4180 with CRLF line ends and quoting | DECISION D37 | csv-export: "D37: rows end with CRLF", "D37: commas, quotes and line breaks in a name are quoted so the row keeps one cell per column" |
| X7 | Safe in Excel or Google Sheets whatever the name: a cell starting with `=`, `+`, `-`, `@` gets a leading apostrophe | SPEC, DECISION D37 | csv-export: "D37: a name that starts with =, +, - or @ is written with a leading apostrophe", "D37: a ticket type name that starts with a formula character is escaped too", "a buyer whose account name is a formula is exported safely", "a harmless name is written unchanged, also when a formula character is not first" |
| X8 | Owner and staff may export | SPEC | csv-export: "a staff member may export"; access matrix |

## Cover images

| Req | Statement | Origin | Test |
|---|---|---|---|
| V1 | `PUT .../cover` with a `file` part answers `200 {cover_url}` for PNG and JPEG | SPEC | cover-upload: "a PNG is accepted: 200 {cover_url}, D38 the path /api/events/{id}/cover", "a JPEG is accepted", "a staff member may upload" |
| V1.a | `cover_url` is the relative path `/api/events/{id}/cover` | DECISION D38 | same first test; cover-fetch: "the cover_url from the upload is the route that serves the image" |
| V2 | The type is detected from the contents, not the file name or `Content-Type` | SPEC | cover-upload: "PNG bytes are accepted whatever the file name and declared type say", "JPEG bytes named and declared as a PNG are accepted and served as image/jpeg" |
| V3 | Anything else returns 400 `unsupported_media_type` | SPEC | cover-upload: "content that is not PNG or JPEG: 400 unsupported_media_type, whatever it is called", "a refused upload leaves the old cover in place" |
| V4 | A file over 5,242,880 bytes returns 413 `payload_too_large` | SPEC | cover-upload: "a file over 5 MB: 413 payload_too_large" |
| V4.a | A file of exactly 5,242,880 bytes that starts as a PNG is accepted | DECISION D38 | cover-upload: "D38: a file of exactly 5,242,880 bytes that starts as a PNG is accepted" |
| V5 | Event objects include `cover_url`, null when there is no cover | SPEC | cover-upload: "an event without a cover has cover_url null", "event objects carry the cover_url after an upload" |
| V6 | Served with the correct `Content-Type`, to anyone, for published events | SPEC | cover-fetch: "a PNG cover is served to anyone, byte for byte, as image/png", "a JPEG cover is served as image/jpeg", "a signed-in stranger and a member get the same image" |
| V6.a | Served with `X-Content-Type-Options: nosniff` | DECISION D38 | cover-fetch: "D38: the cover is served with X-Content-Type-Options: nosniff" |
| V7 | A new upload replaces the old one | SPEC | cover-fetch: "a new upload replaces the old cover, type included" |
| V8 | A draft or cancelled event's cover is a 404 on the public route | SPEC, DECISION D38 | cover-fetch: "D38: the cover of a draft is a 404, also for its owner, until the event is published", "D38: the cover of a cancelled event is a 404" |
| V9 | No cover, or an unknown event: 404 | DERIVED | cover-fetch: "a published event with no cover: 404 not_found", "an unknown event: 404 not_found", "a cover belongs to one event only" |
| V10 | Uploading to a cancelled event is 409 `event_cancelled`; a draft accepts a cover | DECISION D23, DERIVED | cover-upload: "D23: uploading to a cancelled event: 409 event_cancelled", "a draft event accepts a cover" |
| V11 | A missing `file` part or a body that is not multipart is a 400 (status only: the code is not fixed for covers) | DERIVED | cover-upload: "a multipart body with no file part: 400", "a body that is not multipart: 400" |

## Tenancy, order of checks and malformed input (door routes)

| Req | Statement | Origin | Test |
|---|---|---|---|
| T1 | No token, an unknown token or a logged-out token: 401 `unauthenticated` | SPEC | access: "no token: 401 unauthenticated on every route", "a token the server never issued: 401 unauthenticated", "a token after logout: 401 unauthenticated" |
| T2 | A non-member gets 404 for anything inside an org | SPEC | access: "a user who is not a member: 404 not_found on every route", "the buyer of a ticket is not a member: 404 not_found on every route", "a member who was removed loses access: 404 not_found" |
| T3 | Cross-tenant access is always 404, never 403 | SPEC | access: "the owner of another org: 404 not_found on every route, never 403", "another org's event under your own org id: 404 not_found", "refused callers changed nothing" |
| T4 | 401, then 404, then 403, then 400, then 409 | SPEC, DECISION D1 | precedence: all nine tests |
| T5 | Malformed input is a 4xx with the standard error body, never a 500 | SPEC | malformed: all tests |
| T5.a | Body problems on a JSON route are 400 `validation_error`; wrong methods are 404 | DECISION D5, D6 | malformed: "D6: check-in with malformed JSON, a non-object body or no content type: 400 validation_error", "D5: a wrong method on a door route: 404 not_found" |

## Webhooks: registration and reading

| Req | Statement | Origin | Test |
|---|---|---|---|
| W1 | `POST` by an owner answers `201 {webhook, secret}` | SPEC | registration: "an owner registers a webhook: 201 {webhook, secret}" |
| W2 | The secret is shown only at creation | SPEC | registration: "the webhook object itself never carries the secret", "the list shows the webhooks without their secrets" |
| W2.a | The secret is 32 random bytes | DECISION D39 | registration: "D39: the secret holds 32 random bytes and differs for every webhook" |
| W3 | `GET` is a paginated list, oldest first | SPEC | registration: "the list shows the webhooks without their secrets", "an org with no webhooks lists nothing", "limit and cursor walk the list oldest first", "a limit over 100 is treated as 100", "D8: a limit under 1, a decimal or a word: 400 validation_error", "D7: a cursor the server did not issue, or issued for another route: 400 validation_error" |
| W4 | `DELETE` answers 204; an unknown webhook is 404 | SPEC | registration: "deleting a webhook: 204 with no body, and it leaves the list", "deleting a webhook twice, or one that never existed: 404 not_found" |
| W5 | The deliveries list exists per webhook and is paginated | SPEC | registration: "a new webhook has an empty deliveries list", "deliveries of an unknown or deleted webhook: 404 not_found" |
| W6 | The five event types are accepted | SPEC | registration: "every event type can be subscribed, alone or all together" |
| W6.a | `events` is a non-empty list of known types; duplicates collapse | DECISION D39 | registration: "D39: duplicate event types collapse into one"; registration-validation: "D39: events must be a non-empty list: 400 validation_error", "D39: an unknown event type anywhere in the list: 400 validation_error" |
| W7 | Only `http` and `https` URLs are accepted | SPEC | registration: "http and https URLs are accepted, with a port, a path and a query" (on `.invalid` hosts); registration-validation: "only http and https are accepted: other schemes are a 400", "url must be a string holding an absolute URL: 400 validation_error" |
| W7.a | A URL with a user name or password is rejected | DECISION D39 | registration-validation: "D39: a URL with a user name or a password is a 400" |
| W8 | Unknown fields, malformed bodies and oversized bodies | DECISION D2, D6 | registration-validation: "D2: an unknown field in the body: 400 validation_error", "D6: malformed JSON, a body that is not an object, or no body: 400 validation_error", "D6: a JSON body over 1 MB: 413 payload_too_large", "very long or odd values are a 400, never a 500", "nothing was stored by any refused request" |
| W9 | Only owners manage webhooks: staff 403, non-members and other orgs 404, no token 401 | SPEC | access: the ten tests under "webhook routes: access" |
| W10 | Order of checks on the webhook routes | DECISION D1 | access: the tests titled "D1: ..." |
| W11 | Invalid ids and wrong methods are a 4xx | SPEC, DECISION D5 | access: "invalid ids in the path are a 4xx with the standard error body", "D5: a wrong method on a webhook route: 404 not_found" |

## Webhooks: address rules

| Req | Statement | Origin | Test |
|---|---|---|---|
| U1 | A host that is a loopback address is rejected with 400 | SPEC | address-rules-ipv4: "loopback"; address-rules-ipv6-names: "IPv6 loopback", "localhost by name" |
| U2 | Private addresses are rejected | SPEC | address-rules-ipv4: "private ranges"; address-rules-ipv6-names: "IPv6 unique-local" |
| U3 | Link-local and cloud metadata addresses are rejected | SPEC | address-rules-ipv4: "link-local and cloud metadata"; address-rules-ipv6-names: "IPv6 link-local and the unspecified address" |
| U4 | Decimal, hex, octal and short spellings of those addresses are rejected | SPEC | address-rules-ipv4: "decimal, hex, octal and short forms of 127.0.0.1", "number forms of private and metadata addresses", "look-alike host spellings" |
| U5 | IPv4-mapped IPv6 forms are rejected | DECISION D40 | address-rules-ipv6-names: "IPv4-mapped IPv6" |
| U6 | Unspecified, carrier-grade NAT, multicast and reserved addresses are rejected | DECISION D40 | address-rules-ipv4: "D40: the unspecified address", "D40: carrier-grade NAT, multicast, broadcast and reserved ranges"; address-rules-ipv6-names: "D40: IPv6 multicast and the IPv6 metadata address" |
| U7 | A host name that resolves to such an address is rejected | SPEC | address-rules-ipv6-names: "other names for loopback inside the container", "a public name that resolves to ... : 400 validation_error" (four names, each skipped when this machine cannot resolve it that way) |
| U8 | A refused URL stores nothing; public addresses next to the blocked ranges, and public names, are accepted | DERIVED | both address-rules files: the `after` check, "a public address next to a private range is accepted", "a public IPv6 address is accepted"; registration: "a real public name that resolves to a public address is accepted (example.com)" and "(example.org)", skipped when this machine's DNS points the name inwards |
| U9 | A host that does not resolve is accepted at registration and blocked at delivery | DECISION D40, D42 | registration: "D40: a host that does not resolve is accepted at registration", and every test that registers `HOOK_URL` or `hookUrl()`; failures.delivery: "D40, D42: a host that does not resolve is blocked at delivery: attempts with status_code null" |
| U10 | Hosts in `WEBHOOK_ALLOWED_HOSTS` are exempt, matched ignoring case | SPEC | order-paid.delivery: "the allowed host is matched ignoring case" (every delivery test registers the allowed host) |

## Webhooks: delivery (gated on `WEBHOOK_TEST_HOST`)

| Req | Statement | Origin | Test |
|---|---|---|---|
| L1 | Delivered as `POST` with a JSON body `{id, type, created_at, data}` | SPEC | order-paid.delivery: "a paid order is sent to the receiver as a POST with a JSON body", "the body is {id, type, created_at, data}" |
| L2 | `data` holds the objects the API returns; `{order}` for `order.paid` | SPEC, DECISION D41 | order-paid.delivery: "D41: data is {order}, the same order object the API returns" |
| L3 | Ticket codes are never sent | SPEC | order-paid.delivery: "ticket codes are never sent"; payloads.delivery: every test |
| L4 | `X-Gatehouse-Signature: sha256=<hex>` is HMAC-SHA256 of `timestamp + "." + raw_body` with the secret; `X-Gatehouse-Timestamp` is Unix seconds | SPEC | order-paid.delivery: "the signature is HMAC-SHA256 of timestamp + \".\" + raw body, keyed with the secret", "X-Gatehouse-Timestamp is the send time in Unix seconds" |
| L4.a | The timestamp is the send time of each attempt | DECISION D41 | retries.delivery: "D41: each attempt is signed with its own send time" |
| L5 | Delivery never slows down or fails the request that triggered it | SPEC | failures.delivery: "a receiver that never answers does not slow down or fail the payment", "a failing webhook does not hold back a healthy one in the same org" |
| L6 | A non-2xx answer is a failure; up to 5 attempts, waiting `base x 2^(attempt-1)` after each failure; `id` is the same on every retry | SPEC | retries.delivery: "a receiver that always fails gets 5 attempts, spaced base x 2^(attempt-1) seconds apart", "a receiver that fails twice and then answers 200 gets exactly 3 attempts", "a 4xx answer is a failure and is retried", "any 2xx answer counts as delivered: a 204 is not retried" |
| L7 | A redirect is a failure and is never followed | SPEC | failures.delivery: "a redirect is a failure and is never followed", "a redirect to a relative path is not followed either" |
| L8 | No response within 5 seconds is a failure | SPEC | failures.delivery: "no answer within 5 seconds is a failure: status_code null, then a retry", "a connection closed without an answer: status_code null, then a retry" |
| L9 | The deliveries list shows each attempt with `status_code` (null without a response) and `created_at` | SPEC, DECISION D42 | order-paid.delivery: "D42: the deliveries list shows the attempt with its status code"; retries.delivery and failures.delivery assert the listed attempts |
| L10 | Exactly one logical delivery per triggering action and subscribed webhook, also under concurrency | SPEC | order-paid.delivery: "one payment produces exactly one delivery", "a declined card sends nothing; the payment that succeeds sends one event; paying again sends none"; subscriptions.delivery: "12 orders paid at the same moment: exactly one delivery per order", "two webhooks of one org each get the event once, signed with their own secret"; payloads.delivery: "a refused second check-in sends no second ticket.checked_in" |
| L11 | Only subscribed event types are sent | SPEC | subscriptions.delivery: "a webhook receives only the event types it subscribed to", "a webhook subscribed to every type receives each event of its org once" |
| L12 | Another org's events never arrive | SPEC | subscriptions.delivery: "another org's events never arrive" |
| L13 | A deleted webhook receives nothing; a webhook registered after an event does not receive it | DECISION D42, DERIVED | subscriptions.delivery: "a deleted webhook receives nothing", "a webhook registered after an event does not receive it" |
| L14 | A free order fires `order.paid` | DECISION D24 | order-paid.delivery: "D24: a free order is created paid and fires order.paid" |
| P1 | `order.refunded` carries `{order, refund}` | DECISION D41 | payloads.delivery: "D41: order.refunded carries {order, refund}" |
| P2 | `ticket.checked_in` carries `{ticket}` with no code | DECISION D41 | payloads.delivery: "D41: ticket.checked_in carries {ticket} without its code" |
| P3 | `event.cancelled` carries `{event}`; each paid order gets one `order.refunded` | SPEC, DECISION D33, D41 | payloads.delivery: "D41: event.cancelled carries {event}; each paid order also gets order.refunded" |
| P4 | `waitlist.promoted` carries `{order}` | DECISION D41 | payloads.delivery: "D41: waitlist.promoted carries {order}, the pending order of the promoted user" |
| P5 | Every event has its own `id` and a UTC `created_at` | SPEC | payloads.delivery: "every event of one org has its own id and a created_at in UTC" |

## Assumed (nothing asserted)

| Id | Open point | What the tests do |
|---|---|---|
| ASSUMED-1 | `checked_in_at` on a ticket that is not checked in (JSON) is presumably `null`. Only the CSV export has a rule (D37). | Not asserted. |
| ASSUMED-2 | `holder_name` of a bought ticket is presumably the buyer's name. The spec fixes only `holder_email`. | Not asserted. Name searches use imported holders. |
| ASSUMED-3 | Check-in on a draft event, or with a code that differs only in case or surrounding spaces. | No test. |
| ASSUMED-4 | Whether `ticket.checked_in` is still sent for a ticket of an event cancelled a moment later, and the order in which `order.refunded` and `event.cancelled` arrive. | Arrival order is not asserted. |
| ASSUMED-5 | The error code for a cover upload with no `file` part or a non-multipart body. D36 fixes it for imports only. | Status 400 is asserted, the code is not. |
| ASSUMED-6 | Where a 413 sits in the D1 order (for example a non-member sending an oversized file). | No test combines a 413 with another problem. Size tests use a member and enough stock. |
| ASSUMED-7 | Whether leading or trailing spaces in a CSV cell are trimmed, and whether a whitespace-only line counts as blank. | Test files use no padded cells and only truly empty lines. |
| ASSUMED-8 | Export escaping of cells that start with a tab or a carriage return (D37 lists them). Getting such a name in depends on ASSUMED-7. | The export tests assert that no cell starts with either, but do not create one. |
| ASSUMED-9 | The text of `reason` in an import error, and the order of `errors`. | A non-empty string is asserted; rows are compared after sorting. |
| ASSUMED-10 | The encoding of the webhook secret (hex, base64). | Only a length of at least 40 characters is asserted. |
| ASSUMED-11 | Whether a webhook `url` is echoed exactly as sent or normalised. | Tests compare only URLs that are already in normal form (lower-case `.invalid` hosts). |
| ASSUMED-12 | The meaning of `event_id` on a delivery attempt (the webhook event's `id`, presumably). | Asserted only that all attempts of one delivery share one value. |
| ASSUMED-13 | Whether two webhooks receive the same `id` for one event. | Not asserted. |
| ASSUMED-14 | Exact matching of `WEBHOOK_ALLOWED_HOSTS` (a sub-domain of an allowed host must not be exempt). A sub-domain of the test host does not resolve, so D40 accepts it at registration either way. | No test. |
| ASSUMED-15 | Exactly one delivery across a restart of the app. Test writers never restart the stack. | No test. |
| ASSUMED-16 | No sixth attempt long after the fifth. The sixth would be due 16 x base seconds later, past the per-test time limit. | The test waits one more base interval, then checks that the list holds 5 attempts. |
| ASSUMED-17 | IPv6 forms that only embed an IPv4 address (`::127.0.0.1`, NAT64 `64:ff9b::/96`) and cloud metadata host names that resolve only inside a cloud. | No test. |
| ASSUMED-18 | A very long but otherwise valid `q`, and a multipart `file` field sent as plain text on import. | Asserted only that the answer is not a 5xx. |
