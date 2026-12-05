# Decisions: transfers

Judgment calls made while building ticket transfers (`src/modules/transfers/`, Addendum B part 4). `SPEC.md` and `DECISIONS.md` (B6, B7) win wherever they speak.

| Id | Open point | Our call | Why |
|---|---|---|---|
| K1 | Who the holder is | The signed-in user whose email equals `holder_email` (B6). Emails are stored lower-cased (`users` and `tickets` both have a CHECK for it), so an exact match on the lower-cased address ignores case and uses the existing `(holder_email, seq)` index. No new index. | B6; the stored form already makes case irrelevant |
| K2 | Check order | 401, 404 (not the holder), 400 (body: `to_email` must be an email; unknown fields are 400 as everywhere), then in the transaction: 404 if someone else moved the ticket first, 400 if `to_email` is the holder's own address, then 409 `ticket_void`, `ticket_checked_in`, `transfer_closed`, `transfer_limit_reached` in that order. | D1; the 409s in the order the spec lists them |
| K3 | Cancelled event | Its tickets are void (D23), so a transfer is 409 `ticket_void`, not `transfer_closed`. A valid ticket of a started event, or of an event that is not published, is `transfer_closed`. "Started" is compared with the database clock once the ticket row is locked. | Rule order in the spec: void first |
| K4 | Locks | `lockEvent` (shared) then the ticket row `FOR UPDATE`: a subset of the orders module's order (event, ticket types, order, tickets), so it cannot deadlock with a refund; a check-in takes only the ticket row; an event cancellation holds the event exclusively and so runs before or after. The losing request re-reads the row under the lock: a second transfer finds another holder (404), a transfer after a check-in finds `checked_in`, a check-in after a transfer finds no ticket with its code (404), a transfer after a refund finds `void`. | "Exactly one action wins" |
| K5 | New code | `newTicketCode()`, the generator orders and imports use (192 random bits, base64url). | Same shape, so check-in's code check still applies |
| K6 | Limit | `transfer_count` is checked under the row lock, and the database refuses a count above 3 (CHECK). | Cannot be passed by racing |
| K7 | Code on order reads | `GET /api/orders/{id}`: a ticket that has been transferred and is held by someone other than the caller is shown without the `code` key, unless the caller is a member of the order's org. A ticket never transferred is shown exactly as before. `GET /api/me/orders` items gain a `tickets` list (the spec: it "still show[s] the buyer every ticket of their order"), under the same code rule; this is the one added field besides `transfer_count`, read in a second statement for the page's orders. | "Without `code` for tickets someone else now holds"; new fields are added, none renamed (Addendum B, What we kept) |
| K8 | Webhook | `ticket.transferred` with `{ticket, from_email, to_email}`, the ticket without its code, queued in the transfer's transaction. Added to the event type constraints (migration 0730) and to `WEBHOOK_EVENT_TYPES`, so webhooks can subscribe to it. | As stated |
| K9 | Responses | `GET /api/tickets/{id}` returns `{ticket}` with the code (the caller is the holder). The transfer returns `{ticket}` without `code`: its caller is now the previous holder, and only the new holder and the org may see the new code. Every ticket object gains `transfer_count`. | "Only the new holder and the org's owners and staff may see the new code" (test T16) |
| K10 | Logs | Nothing in the module logs; requests are logged by the server without bodies, so no code or email reaches a log line. | No third-party data in logs |
| K11 | `to_email` rule | Valid exactly when registration would accept the same string as an email: the one email rule of the API (D4, `v.email`), lower-cased the same way. Forms such as `a..b@example.org` are valid for transfers because they are valid for accounts. Anything registration refuses is 400 `validation_error`, and `transfer_count` does not move. This answers the first review's P1 "invalid recipient address" and the second review's P1 "dotted local parts" (below). History: D4 at first; a stricter recipient-only rule in e903cd7; back to D4 alone by the coordinator's ruling; then, after the third review, the shared D4 rule itself takes a domain of dot-separated labels of letters, digits and inner hyphens (so registration and transfers both refuse an address with a slash in its domain (reader at bad, slash, domain.example), a space, an empty label, a leading hyphen, no dot). The local part is unchanged. | One email rule in the API |
| K12 | `holder_name` after a transfer | Empty after any transfer. The addendum says a transfer sets `holder_email`, the code and the count, and that the recipient needs no account; it never gives the API a name for the new holder. Copying an account's name would tell the sender, the buyer and webhook receivers that the address has an account and whose it is. A ticket never transferred keeps its name. Checked by `tests/regression/transfers-recipient.test.mjs`: attendee list, CSV export, search by the previous holder's name (no match), the buyer's order detail and order list (`holder_email` shown, no name). History: the buyer's name kept at first; the recipient's account name in e903cd7; empty now. | No name the API was not given, and no account disclosed |
| K13 | Email domains | The one email rule (D4) takes a domain of one or more labels of letters, digits and hyphens (not at either end of a label) separated by single dots, with at least one dot. Registration and transfers refuse an address with a slash in its domain (reader at bad, slash, domain.example), a space, an empty label, a leading hyphen and no dot alike; a refused transfer changes nothing. The local part rule is unchanged (dotted forms accepted). Pinned by `tests/regression/email-domain-labels.test.mjs`. | Coordinator's ruling on the third review: the fault was in the shared rule |

## Files outside the module

- `migrations/0730_ticket_transfers.sql`
- `src/server.ts` (registers the module)
- `src/shared/rows.ts` (`transfer_count`, `ticket.transferred`)
- `src/shared/serializers.ts` (`transfer_count` on tickets)
- `src/http/errors.ts` (`transfer_closed`, `transfer_limit_reached`)
- `src/modules/orders/read.ts` (selects `transfer_count`), `src/modules/orders/index.ts` (code hidden on the buyer's order read)
- The door module needed no change: attendee lists read `t.*` and the export reads `holder_email`, which is always the current holder.

## Verification findings and rulings

| Source | Finding | Ruling |
|---|---|---|
| Test T16 (test writer) | The transfer's answer carried the new code to the previous holder | Fixed: the answer has no `code` (now B13) |
| Test T17 (test writer) | `GET /api/me/orders` items had no tickets | Fixed: items carry `tickets` under the code rule |
| Security pass, finding T1 in reports/security/transfers-1406.md (medium) | Staff whose teams do not cover the event, who bought and passed on a ticket, still saw the new code on their order reads | Reproduced, fixed with `tests/regression/transfers-team-staff-code.test.mjs`: the org's code view follows Addendum A (owners, and staff who may see the event) |
| Security pass T2 (low), review P1 | `holder_name` stays the buyer's after a transfer | Changed: see K12 |
| Security pass T3 (low), review P1 | `to_email` accepts odd but ASCII-valid forms | Kept as the registration rule: see K11 |
| Codex contract run | 90 of 91 checks and 40 of 40 race rounds pass; the one failure is that the stack refuses a loopback webhook receiver | Not a defect: the spec allows the refusal; the payload is covered by `tests/transfers/*.delivery.test.mjs` |
| Load pass, correctness | 120 rounds over six race scenarios (transfer against check-in, refund, 2 and 10 transfers, a chain during cancellation, the limit), quiet and under background load: exactly one winner every round, no void or checked-in ticket with a working code | Pass |
| Load pass P1 | Check-in p95 99 to 137 ms and `GET /api/me/tickets` 50 ms at 50 clients: under 500 ms, but not within 25% of earlier figures | Not shown to be a regression: the same run's control route was 38% to 120% slower than its own earlier figure, other stacks used most of the CPU, and transfers add no work to check-in (the new code checks in as fast as an old one). To settle with a back-to-back run on a quiet machine before the hand-in |
| Load pass P2 | The attendee list's first page slows with event size (80,000 tickets: p95 about 980 ms at 50 clients) | Outside this module and not caused by it (the list reads `t.*` as before); sent to the door owner |

## Post-landing review (Codex, 1b68b2e..042186f)

| Severity | Finding | Ruling |
|---|---|---|
| P0 | A buyer removed from the org between the role read and the team read could get unrestricted code access on their order reads | Fixed: role, teams and the event's team are read in one repeatable-read snapshot (`accessSnapshot`). Not reproducible over HTTP on demand (the window is between two statements); covered by the snapshot itself |
| P1 | `GET /api/me/orders` could show a pending order with issued tickets | Fixed: orders, tickets and access read in one repeatable-read transaction |
| P1 | A page of 100 orders of 1,000 tickets each could exceed the JSON string limit | Kept, as a known limit: the spec asks for every ticket on the list; real pages are far smaller |
| P1 | Previous holder's name on the door list | Fixed: see K12 |
| P1 | Invalid recipient consumes a transfer | Answered by K11: a recipient is valid exactly when registration accepts it |
| P1 | `seat` missing from ticket objects | Belongs to the seats part, which adds `seat` to the shared serializers when it lands |
| P2 | Start time read before the lock wait | Fixed: `clock_timestamp()` read after the ticket row is held |
| P2 | Locking select not scoped to the holder | Fixed: the lock statement matches the caller's email; another holder's row is never read |
| P2 | Test diagnostics could print codes | Fixed: code comparisons use `assert.ok` with plain messages |
| P2 | Security probes exit 0 on a failed check; the error-echo check skipped one case; a password literal | Fixed in `security/transfers-*.mjs` |

## Second post-landing review (Codex, 1b4f7b1..e903cd7)

| Severity | Finding | Ruling |
|---|---|---|
| P1 | The recipient's account name reached the sender and the webhook | Fixed: see K12 |
| P1 | `a..b@`, `.b@`, `a.@` pass and use up a transfer | Answered by K11: registration accepts them, so they are valid recipients |
| P1 | Order detail reads tickets and code rights in two snapshots | Kept: a removal between them gives a 200 with fewer codes, never more; nothing leaks |
| P1 | A page of 100 orders of 1,000 tickets could pass the JSON string limit | Kept, recorded as a known limit (as in the first review) |
| P1 | `seat` missing on tickets | Belongs to the seats part |
| P1 | The load seed printed bearer tokens | Fixed on main in a767a7c |
| P1 | The k6 host check accepted any host on :8190 | Fixed on main in a767a7c |
| P2 | Race incidents could hold a full code | Fixed: codes are replaced before an incident is recorded |
| P2 | The race runner, the k6 checks and the post-load check can pass on unexpected statuses or void tickets | Recorded for the load scripts' next pass; the reported runs had zero 5xx, zero unexpected statuses and read-back matching every answer |

## Third post-landing review (Codex, 29be379..df5446f)

| Severity | Finding | Ruling |
|---|---|---|
| P1 | an address with a slash in its domain (reader at bad, slash, domain.example) is accepted and uses up a transfer | Fixed: see K13 (failing first; no existing test uses an address the new rule refuses) |
| P1 | Names copied by the earlier build (e903cd7) stay on transferred tickets and in queued webhook payloads after an upgrade | Fixed for stored tickets: migration 0731 empties `holder_name` on every ticket with `transfer_count > 0`. Webhook payloads queued before the upgrade keep their copy (coordinator's ruling); a fresh database is unaffected |
| P2 | A failed race round could print a ticket code in its report | Fixed: every report line passes through a code redaction before it is printed or written |
| Rule | The recipient test passes with the old and new validators | True for that file; the domain rule now has its own failing-first test |
