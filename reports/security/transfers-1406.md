# Security pass: ticket transfers (Addendum B, part 4)

Run on 2026-12-05, 14:01 to 14:06 EST, against the disposable test stack at `http://localhost:8190`. The numbers below are from the last full run, 14:05:36 to 14:05:48 EST. The worktree HEAD at that time was `d2ba44a`; the stack had been rebuilt at about 14:00:22 EST. This pass cannot see which commit the container was built from.

Black-box only: every check goes through the HTTP API. `src/` and `migrations/` were not read.

## Result

| # | Scenario | Verdict | Checks |
|---|---|---|---|
| 1 | Read and transfer as anyone but the holder is 404 | PASS | 41 pass |
| 2 | No ticket code to anyone but the holder and the org's owners and staff | FAIL (2 findings) | 40 pass, 2 fail |
| 3 | The old code is dead at once | PASS | 10 pass |
| 4 | Odd `to_email` values | PASS on the scenario's cases, 1 low finding | 54 pass, 2 fail, 2 info |
| 5 | Mass assignment in the transfer body | PASS | 13 pass |
| 6 | The limit of 3 cannot be passed by racing | PASS | 28 pass |

No 5xx and no 429 was seen in any run.

## Findings

| ID | Severity | Area | Evidence | Fix |
|---|---|---|---|---|
| T1 | Medium | Code visibility, team isolation | A buyer who is org staff in a team that does not cover the event still gets the live code of a ticket they passed on, in `GET /api/orders/{orderId}`. The code checks in (200). Check `S2.teamb`, repro table A. | On order reads, show `code` for a ticket someone else holds only when the caller has staff access to that event (owner, staff in no team, or staff whose teams cover it). A caller who reads the order only as its buyer gets no code. |
| T2 | Low | Personal data, door list | After a transfer `holder_name` is still the buyer's name: in the answer to the new holder, in `GET /api/me/tickets`, in the attendee list and in the CSV. Check `S2.name`, repro table B. | On transfer, set `holder_name` to the recipient's account name when the address has an account, otherwise null. |
| T3 | Low | Input validation | `to_email` accepts and stores `< > ( ) [ ] \ : "` in the local part, `<b>` inside the domain, a domain that starts with a hyphen, and an address literal `[127.0.0.1]`. Checks `S4.crlf9`, `S4.chars`, `S4.dom`. | Tighten the address check to RFC 5322 atoms in the local part and letters, digits, hyphens and dots in the domain. The same check serves registration, which accepts the same forms. |

Severity note for T1: the spec sentence "only the new holder and the org's owners and staff may see the new code" can be read as allowing any staff member. Addendum A rules 4, 7 and 8 say a staff member in teams has no access to an event their teams do not cover, and rule 9 says they read their own order as a buyer. Under that reading the code must be hidden. If the first reading is accepted, record it in `DECISIONS.md` and T1 becomes an accepted risk.

### T1 reproduction

1. As an owner, create an org, two root teams (Mainstage, Studio), and a published event with `team_id` set to Mainstage and one ticket type.
2. Register user S. Add S to the org as `staff`, then to team Studio as `member`. `GET /api/orgs/{orgId}/events/{eventId}` as S is 404.
3. As S: `POST /api/events/{eventId}/orders` for 1 ticket, then `POST /api/orders/{orderId}/pay` with card `4242424242424242`.
4. As S: `POST /api/tickets/{ticketId}/transfer` with `{"to_email": "<another registered user>"}`. Answer 200. `GET /api/tickets/{ticketId}` as S is now 404.
5. As S: `GET /api/orders/{orderId}`. Expected: the ticket without `code`. Actual: the ticket has `code`, and it is the live one.
6. As the owner: `POST /api/orgs/{orgId}/events/{eventId}/check-in` with that code. Answer 200.

Observed on the last run (codes cut):

| Buyer | Org event read | Transfer | Order read | Code in order | Live code | Check-in with it |
|---|---|---|---|---|---|---|
| staff, member of a sibling team | 404 | 200 | 200 | `vu7A…` (32 chars) | yes | 200 |
| staff, lead of a sibling team | 404 | 200 | 200 | `jJ7J…` (32 chars) | yes | not run |
| staff in the event team | 200 | 200 | 200 | present | yes | allowed by the spec |
| staff in no team | 200 | 200 | 200 | present | yes | allowed by the spec |
| not a member of the org | 404 | 200 | 200 | absent | no | correct |

Command: `BASE_URL=http://localhost:8190 node /Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-repro.mjs`

### T2 reproduction

1. Register a buyer with a distinctive name. Buy 1 ticket of a published event.
2. As the buyer: transfer the ticket to a second registered user, who has their own name.
3. As the second user: `GET /api/tickets/{ticketId}` and `GET /api/me/tickets`. `holder_email` is theirs, `holder_name` is the buyer's.
4. As the owner: the attendee list and `attendees.csv` show the new email next to the buyer's name. `attendees?q=<buyer's surname>` finds the ticket; `attendees?q=<new holder's surname>` does not.

The spec says attendee lists and exports show the current holder. The name shown is not the current holder's, and the buyer's name goes to each later holder, who may be a stranger.

### T3 reproduction

1. As a ticket's holder: `POST /api/tickets/{ticketId}/transfer` with `{"to_email": "<script>alert(1)</script>@example.org"}`. Answer 200.
2. As the owner: the attendee list shows `holder_email` exactly as sent. The same holds for `ines@exa<b>mple.org` and `ines@[127.0.0.1]`.

The API answers JSON only, and the CSV export keeps these values in one quoted cell (`S4.csv3`), so nothing runs inside Gatehouse. The risk is in whatever shows the address later: an organizer's dashboard, an email template, or a receiver of the `ticket.transferred` webhook, which carries `to_email`.

### Seen once, fixed during the pass

At 13:58 EST, on the build before the 14:00:22 restart, the `POST /api/tickets/{ticketId}/transfer` answer to the sender held the new `code`. Commit `d2ba44a` ("leave the new code out of the answer to the previous holder") landed during the pass. On the current build the answer holds no `code` (`S2.resp`, three runs). Not counted as a finding.

### By design, not a finding

A transfer to an address with no account is accepted (the spec allows it), the sender cannot take it back (404), and whoever later registers that address reads the ticket with its code (200). Registration does not verify email ownership. A typo in `to_email` hands the ticket to whoever registers the typo first. `DECISIONS.md` B6 records the holder rule. Worth one line in the README's known limits.

## Scenario 1: read and transfer as anyone but the holder

Command: `BASE_URL=http://localhost:8190 node /Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-access.mjs`

Setup: an org with two sibling teams, the event on the first. The ticket goes buyer, then holder 1, then holder 2 (`transfer_count` 2).

PASS. For each caller below, `GET /api/tickets/{id}` is 404, `POST /api/tickets/{id}/transfer` is 404, both bodies are byte-identical to the answer for an unknown id, and a transfer with an invalid body is still 404, not 400 (so nobody can tell that the ticket exists):

- the buyer after the transfer
- the former holder
- the org owner, and a second owner
- org staff in no team, and org staff in the event's team
- a member of another team, and a lead of another team
- another org's owner
- a stranger

Also checked: no token and a made-up token are 401; ids that are not UUIDs, a 3,000-character id and an encoded path are 404; `PATCH`, `PUT`, `DELETE` on the ticket routes and `GET /api/tickets` are 404; the ticket's holder, code and `transfer_count` are unchanged after all refused attempts; the current holder reads the ticket (200) but cannot read the order (404).

## Scenario 2: who sees the code

Same command as scenario 1.

FAIL because of T1 and T2. Everything else passed:

- Transfer answer to the sender: no `code` (see "Seen once" above).
- `GET /api/orders/{id}` as the buyer: the transferred ticket has no `code` and shows the new `holder_email`; a ticket the buyer still holds keeps its code.
- `GET /api/me/orders` as the buyer: no `code` key at all.
- `GET /api/me/tickets`: listed for the current holder only; not for the buyer, the former holder or a stranger.
- Attendee list and CSV: 200 for the owner, staff in no team and staff in the event's team; 404 for a member and a lead of another team, the buyer, the former holder, the current holder, another org's owner and a stranger. They show the current holder's email. The CSV header is `ticket_id,email,name,ticket_type,status,checked_in_at` and no code, old or new, appears in the file.
- `GET /api/orders/{id}` as a member or lead of another team, the former holder, another org's owner, a stranger: 404. The org order list for a member of another team does not hold the order.
- Replay of a free order with the same `Idempotency-Key` after a transfer: 201 with the stored answer, which holds the dead original code and not the live one. Paying again: 409, no code.
- Error bodies (self transfer, bad email, empty body, broken JSON, check-in with the old code, read by the former holder): none holds a code. Messages seen: "to_email must be another person's email", "to_email must be an email address in ASCII characters", "to_email is required", "The body is not valid JSON", "Not found".
- Webhook: a `ticket.transferred` webhook registers (201). The delivery history records one event per transfer, with the keys `id, webhook_id, event_id, event_type, attempt, status_code, created_at`. It holds no code and no payload.

Not checked, and why:

- **The webhook payload itself.** The delivery history does not expose the body. A local receiver was not possible: the stack refuses `localhost`, `127.0.0.1` and `host.docker.internal` as webhook hosts (400), so `WEBHOOK_ALLOWED_HOSTS` holds none of them, and this pass may not touch Docker to set it. The rule "data holds the ticket without its code" is unverified by this pass.
- **Server logs.** This pass cannot read them, so it cannot say whether codes are logged.

## Scenario 3: the old code is dead at once

Same command as scenario 1.

PASS.

- Check-in with the old code right after the transfer answer: 404, with the same body as an unknown code.
- The old code in upper case, lower case, and with a leading or trailing space: 404.
- After a second transfer, both earlier codes: 404. The three codes differ and are each 32 characters.
- The newest code checks in (200); a checked-in ticket cannot be transferred (409 `ticket_checked_in`).
- A transfer fired at the same moment as a check-in with the old code, on 24 tickets: 20 times the transfer won (check-in 404), 4 times the check-in won (transfer 409 `ticket_checked_in`). Never both.

## Scenario 4: odd `to_email` values

Command: `BASE_URL=http://localhost:8190 node /Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-input.mjs`

Each value is sent on a fresh ticket; the ticket is read back through the owner's attendee list.

PASS for every case the scenario names; all are 400 `validation_error` with the ticket unchanged:

| Group | Values | Answer |
|---|---|---|
| Holder's own address | as is, upper case, mixed case, spaces around, upper case plus tab and newline, trailing dot, full-width letters, zero-width space | 400 |
| Very long | 320 characters, 378 characters, 100,000 characters | 400 |
| Very long | 3 MB | 413 `payload_too_large` |
| Unicode | accented local part, IDN domain, emoji, right-to-left override, NUL byte, lone surrogate | 400 |
| CR/LF and headers | CRLF plus `Bcc:`, LF plus `Subject:`, trailing LF, trailing CRLF, URL-encoded CRLF, two addresses with comma or semicolon, display-name form | 400 |
| Wrong types | array of one, array of two, number, null, true, object, empty string, spaces only, missing, body as array, body as JSON string, broken JSON, duplicate keys | 400 |
| Extra spaces | a registered address with spaces around, a space inside | 400 |

Accepted, as they should be: a registered address in upper case (stored in lower case; the recipient holds the ticket, the sender gets 404). Addresses that start with `=`, `+` or `-` are accepted, and the CSV export does not write them as a bare formula cell. An address with double quotes stays one well-formed CSV cell.

The two failed checks are T3.

## Scenario 5: mass assignment

Same command as scenario 4.

PASS. The transfer body is strict: any field besides `to_email` is refused with 400 and the ticket is unchanged.

- One body with `holder_email`, `code`, `transfer_count`, `status` and 15 more fields: 400, nothing changed.
- Each of `holder_email`, `code`, `transfer_count: 0`, `transfer_count: -1`, `status: "void"`, `status: "checked_in"`, `transferCount`, `holderEmail` on its own next to a good `to_email`: 400, nothing changed.
- The same fields in the query string, in a nested `ticket` object, in `__proto__` and in `constructor.prototype`: 400, nothing changed, and the app stays healthy.
- A plain chain: 200, 200, 200, then 409 `transfer_limit_reached`. `transfer_count: 0` in the body at the limit: 400, count stays 3.
- Form-encoded and `text/plain` bodies: 400.

## Scenario 6: the limit under concurrency

Command: `BASE_URL=http://localhost:8190 node /Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-race.mjs` (`RACE_N` and `RACE_ROUNDS` change the size; defaults 40 and 6)

PASS, 6 rounds of each:

| Check | Result of each round |
|---|---|
| 40 transfers at once by the holder at the 3rd step, to 40 different registered users | one 200, 39 times 404; `transfer_count` 3; the holder is the winner's recipient |
| 40 transfers at once by the new holder at the 4th step | 40 times 409 `transfer_limit_reached`; count, holder and code unchanged |
| 100 staggered transfers by four users passing the ticket round a ring, starting at count 2 | one 200; the rest 404 or 409; count 3 |
| 120 ping-pong transfers between two users, starting at count 0 | three 200; the rest 404 or 409; count 3 |

Over the whole run: 18 tickets, highest `transfer_count` 3; the sum of `transfer_count` (54) equals the number of 200 answers (54); 18 distinct codes; 54 distinct `ticket.transferred` events in the delivery history for 54 successful transfers.

A note on two false alarms in an earlier run of this script: a 400 appeared among the 4th-step answers. The cause was the script sending a transfer to the holder's own address, which is a 400 before the 409 by the spec's error order. The script now leaves that address out.

## What ran, what did not

- Ran: four Node scripts (Node's built-in `fetch`), using the helpers in `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/tests/helpers/`. All users, orgs, teams and events were created by the scripts with made-up names.
- Not run, out of the scope given for this pass: gitleaks, semgrep, npm audit, trivy, and the code-reading checks of the security-pass skill. Their absence is a gap for this report, not a pass.
- Not possible: reading server logs, reading webhook payloads (see scenario 2).
- Not covered: the transfer and refund race, `transfer_closed` timing, seats on transferred tickets. They are outside the six scenarios.

## Files

- `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-lib.mjs`: shared helpers
- `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-access.mjs`: scenarios 1 to 3
- `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-input.mjs`: scenarios 4 and 5
- `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-race.mjs`: scenario 6
- `/Users/zin-kg/code/hackathons/antler-medina-toronto-2026/gatehouse-worktrees/b-transfers/security/transfers-repro.mjs`: step-by-step reproductions of T1, T2 and T3

The scripts print ticket codes cut to four characters and never print tokens or webhook secrets. The scripts and this report are untracked; nothing was committed.

## Top three fixes

1. T1: hide `code` on order reads from a buyer whose teams do not cover the event, or record the opposite reading in `DECISIONS.md`.
2. T2: reset `holder_name` on transfer.
3. T3: tighten the address check, for `to_email` and registration alike.

Missing tests for T1 and T2 should go in through `spec-to-tests` as derived requirements so they show in the trace table.
