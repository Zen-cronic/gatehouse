# Trace: ticket transfers (Addendum B, part 4)

Spec: `SPEC.md` "Addendum B", section "4. Ticket transfers", with the original spec and Addendum A for the routes it touches (check-in, attendees, CSV export, orders, refunds, ledger, webhooks). Read with `DECISIONS.md` section C rows B1 to B11 (B6 and B7 apply here) and section A (D1, D2, D4, D6, D11, D30, D35, D36, D39, D41).

Tests are black-box over HTTP in `tests/transfers/`, on the helper `tests/helpers/transfers.mjs`. Each file makes its own users, org, event and tickets and runs alone. No failure message prints a response body or a ticket code: statuses go through `brief(res)`, and codes are compared with `sameCode`, `differentCode` and `leaks`, which print nothing but a label.

Requirement ids: `T1` to `T24` are the sentences of part 4 in the order they appear, split where a sentence states two things. Origin: SPEC (the addendum's words), DECISION (a `DECISIONS.md` id), DERIVED (a usual check on a stated rule), ASSUMED (see the last section).

Left to other writers: the seat of a transferred ticket ("keeps its ... seat"), `refunded_cents` and fees and tax on a refunded ticket, promo codes.

## Status

Written before the code. On the stack at `http://localhost:8080` (no transfer routes yet) every file loads and fails on the missing routes: `GET /api/tickets/{id}` and `POST /api/tickets/{id}/transfer` answer 404 `not_found`, and `ticket.transferred` is refused at webhook registration.

Command, per file: `node --test --test-force-exit --test-timeout=60000 tests/transfers/<file>`.

| File | Tests | Result before the code |
|---|---|---|
| `routes.test.mjs` | 22 | 16 fail, 6 pass (unknown and malformed ids, and an imported ticket with no account, are 404 already) |
| `transfer.test.mjs` | 9 | 9 fail |
| `validation.test.mjs` | 31 | 31 fail (404 where 400 is expected) |
| `state.test.mjs` | 14 | 9 fail, 4 not run (their setup needs a transfer), 1 passes |
| `code.test.mjs` | 7 | 7 fail |
| `visibility.test.mjs` | 7 | 7 not run (setup needs a transfer) |
| `refunds.test.mjs` | 12 | 3 fail, 9 not run (setup needs a transfer) |
| `teams.test.mjs` | 3 | 3 fail |
| `races.test.mjs` | 5 | 5 fail |
| `webhook.delivery.test.mjs` | 11 | 6 always run (2 fail, 4 pass); 5 skip unless `WEBHOOK_TEST_HOST` is set |
| `webhook-leads.delivery.test.mjs` | 5 | skip unless `WEBHOOK_TEST_HOST` is set |

## Endpoints and who may call them

| Req | Statement | Origin | Test |
|---|---|---|---|
| T1 | `POST /api/tickets/{ticketId}/transfer`, the ticket's current holder, `to_email`, `200 {ticket}` | SPEC | routes: "T1: the holder transfers their ticket: 200 {ticket}"; transfer: "T11: 200 {ticket} ..." |
| T2 | `GET /api/tickets/{ticketId}`, the ticket's current holder, `200 {ticket}` | SPEC | routes: "T2: the holder reads their ticket ..." |
| T3 | "The current holder is the authenticated user whose email matches the ticket's `holder_email`, ignoring case." | SPEC, B6 | routes: "B6: the holder is matched ignoring case ...", "B6: a holder who registered with capital letters ..."; validation: "T8: after a transfer ..." (sent back in upper case) |
| T3 | B6: "That includes a person who registers later with an imported attendee's email." | DECISION B6 | routes: "B6: a person who registers with the imported email ...", "B6 D36: an imported ticket on a draft event ..."; transfer: "T9 T14 B6: a recipient who registers later ..." |
| T4 | "Anyone else gets 404 on both routes" : a stranger, the org owner, staff, another org's owner | SPEC | routes: "T4: a stranger ...", "T4: the org owner who is not the holder ...", "T4: a staff member who is not the holder ...", "T4: the owner of another org ..." |
| T4 | "... including the buyer once the ticket has been passed on." | SPEC | routes: "T4: the buyer gets 404 on both routes once the ticket has been passed on"; transfer: "T14: ..."; refunds: "T4: the buyer still gets 404 ... after the refund" |
| T4 | An unknown or malformed ticket id is 404 | DERIVED | routes: "T4: an unknown ticket id ...", "T4: the malformed ticket id ..." (4 ids) |
| T4 | An imported ticket whose holder has no account yet is 404 for everyone | DERIVED | routes: "T4: before its holder has an account ..." |
| - | No token, a token the server did not issue, a logged-out token: 401 `unauthenticated` on both routes; 401 before 404 | SPEC (status table), D1 | routes: "no token ...", "a token the server did not issue ...", "a logged-out holder ...", "D1: no token on an unknown ticket id ..." |
| - | An org member who holds a ticket is a holder like any other | DERIVED | routes: "a staff member who holds a ticket reads it like any holder" |
| - | Teams do not change the two routes: a holder keeps them on an event they cannot see; a lead, covering staff or an owner who is not the holder gets 404 | DECISION B7, Addendum A rules 8 and 9 | teams: "B7 rule 9: ...", "B7: a lead of the event ...", "B7 rule 8: ..." |

## Rules

| Req | Statement | Origin | Test |
|---|---|---|---|
| T5 | "Only a valid ticket can be transferred. A void ticket returns 409 `ticket_void`." | SPEC | state: "T5: a void ticket ..."; refunds: "T5: the new holder cannot transfer the void ticket ..." |
| T6 | "A checked-in ticket returns 409 `ticket_checked_in`." | SPEC | state: "T6: a checked-in ticket ..." |
| T7 | "Transfers are allowed only while the event is published and hasn't started. Otherwise 409 `transfer_closed`." Started: the start is moved into the past with a PATCH (D17) | SPEC | state: "T7: an event that has started ...", "T7: an event that is over ..." |
| T7 | Draft event (a ticket imported into a draft, D36) | SPEC, D36 | state: "T7 D36: a ticket imported into a draft event ..." |
| T7 | Cancelled event | SPEC, ASSUMED 1 | state: "T7 T5: a cancelled event: 409, as transfer_closed or as ticket_void ..." |
| T8 | "`to_email` must be a valid email ... otherwise 400" : not an address, empty, wrong types, missing, no body | SPEC, D6 | validation: "T8: to_email that is ..." (10 values), "T8: to_email missing ...", "T8 D6: no body at all ...", "D6: malformed JSON ...", "D6: a body that is ..., not an object" (3) |
| T8 | Spaces around the address, and more than 254 characters | DECISION D4, D11 | validation: "T8 D4: ...", "T8 D11: ..." |
| T8 | "... and different from the current holder's email, otherwise 400", in any letter case, also for a later holder | SPEC | validation: "T8: to_email equal to the holder's own email" (exact, upper case, mixed case), "T8: after a transfer, the new holder's own email is refused ..." |
| T8 | Unknown fields in the body are 400 | DECISION D2 | validation: "D2: the unknown field ... beside a good to_email" (5 fields), "D2: a body with only an unknown field" |
| T8 | A refused transfer changes nothing (holder, count, code, status) and is not counted | DERIVED | every validation case calls `untouched()`; validation: "a good transfer after refused ones still works and counts once"; code: "T13: a transfer that was refused leaves the code working" |
| T9 | "The recipient doesn't need an account." | SPEC | transfer: "T9: the recipient needs no account", "T9 T14 B6: a recipient who registers later ..." |
| T10 | "A ticket can be transferred at most 3 times. The fourth attempt returns 409 `transfer_limit_reached`." | SPEC | state: "T10: three transfers succeed and the fourth is 409 transfer_limit_reached", "T10: the limit is counted per ticket", "T10: at the limit the ticket is still valid and its code still checks in" |
| T11 | "A transfer sets `holder_email` to `to_email`, issues a new `code`, and adds 1 to the ticket's `transfer_count`." | SPEC | transfer: "T11: 200 {ticket}: holder_email becomes to_email and transfer_count goes from 0 to 1", "T11: a transfer issues a new code with at least 128 bits", "T9 T14 B6: ..." (count 2, another code), "a ticket can go back to an earlier holder ..." |
| T12 | "The ticket keeps its `id`, its order ... and everything it cost." Every key that ends in `_cents` is compared before and after, on the answer, the new holder's read and the attendee list | SPEC | transfer: "T12: the ticket keeps its id, its order, its ticket type and every amount", "T12: a transfer leaves the order and its other tickets as they were" |
| T13 | "The old code stops working at once. Checking in with it returns 404, like any unknown code." | SPEC | code: "T13: the old code stops working at once ...", "T13 T11: the new code checks the new holder in", "T13: after two transfers neither earlier code works ..." |
| T14 | "The new holder sees the ticket in `GET /api/me/tickets`. The previous holder no longer does." | SPEC | transfer: "T14: a recipient who already has an account sees the ticket at once; the previous holder no longer does", "T9 T14 B6: ..." |
| T15 | "A transfer fires a `ticket.transferred` webhook. Its `data` holds the ticket without its `code`, plus `from_email` and `to_email`." | SPEC | webhook.delivery: "T15: a transfer delivers ticket.transferred with {ticket, from_email, to_email} ...", "T15: a second transfer of the same ticket ..." |
| T15 | One delivery per transfer per subscribed webhook; none to a webhook without the type; none for a refused transfer | SPEC (delivery rules) | webhook.delivery: "T15: each transfer is delivered exactly once ...", "T15: a refused transfer delivers nothing" |
| T15 | Other orgs receive nothing | SPEC (tenancy) | webhook.delivery: "T15: other orgs receive nothing ..." |
| T15 | A lead's webhook receives it only for events they lead; an owner's receives all | SPEC (Addendum A "Leads"), A11 | webhook-leads.delivery: all 5 tests |
| T23 | New webhook event type `ticket.transferred` : accepted at registration, alone and with the older five; near misses still 400 | SPEC, D39 | webhook.delivery: "T23: ..." (2), "D39: the near miss ..." (4) |
| T24 | New 409 codes `transfer_closed`, `transfer_limit_reached` | SPEC | state: T7 and T10 tests |
| - | Check order 401, 404, 400, 409 (no 403 exists on these routes) | SPEC, D1 | state: "D1: a bad to_email on a void or checked-in ticket is 400 ...", "D1: someone who is not the holder ... gets 404 ...", "D1: no token ... is 401 ...", "D1: at the limit, a bad to_email is 400 and an earlier holder gets 404", and the 400 and 404 lines inside the T7 tests; validation: "D1: a caller who is not the holder gets 404 before the body is looked at", "D1: no token with a bad body is 401" |

## Who sees the code

| Req | Statement | Origin | Test |
|---|---|---|---|
| T16 | "after a transfer only the new holder and the org's owners and staff may see the new code" : the new holder, in the ticket read and in `/api/me/tickets` | SPEC | code: "T16: the new holder sees the new code in the ticket read and in /api/me/tickets" |
| T16 | The owner and staff, in the attendee list and the check-in answer | SPEC, D30 | code: "T16: the owner and staff see the new code in the attendee list and in the check-in answer"; teams: "B7 rule 8: ..." |
| T16 | Nobody else: the transfer answer to the previous holder, their 404s, their ticket list, a stranger | SPEC | transfer: "T16: the answer to the previous holder does not carry the new code"; code: "T16: nobody else sees the new code ..." |
| T17 | "`GET /api/orders/{orderId}` ... still show the buyer every ticket of their order, but without `code` for tickets someone else now holds. Their `holder_email` is shown." Kept tickets keep their code; a ticket that came back shows its new code | SPEC | visibility: "T17: GET /api/orders/{orderId} shows the buyer every ticket ..."; refunds: "T17: the buyer sees the refund on their order ..." |
| T17 | The same for `GET /api/me/orders` | SPEC, ASSUMED 3 | visibility: "T17: GET /api/me/orders never carries a code issued to someone else", "T17: GET /api/me/orders shows the buyer every ticket of the order, under the same rules" |
| T17 | The new holder does not get the buyer's order | SPEC (order routes) | visibility: "T17: the new holder is not shown the order of a ticket they were given" |
| T18 | "Attendee lists and CSV exports show the current holder." | SPEC | visibility: "T18: the attendee list shows the current holder of each ticket", "T18: ?q= finds a transferred ticket by its new holder and no longer by the old one", "T18 D30: the CSV export shows the current holder and no code, old or new" |

## Races (10 rounds each, `races.test.mjs`)

| Req | Statement | Origin | Test |
|---|---|---|---|
| T19 | "Transfer and check-in with the old code: either the ticket is checked in and the transfer gets 409 `ticket_checked_in`, or the ticket is transferred and the check-in gets 404." The state is read back from the holder and the attendee list each round | SPEC | "T19: a transfer racing a check-in with the old code: exactly one wins" |
| T20 | "Transfer and refund: either the ticket is void and the transfer gets 409 `ticket_void`, or the ticket is transferred and then refunded." The refund is 201 either way; the ledger has one refund per round on the buyer's order | SPEC | "T20: a transfer racing a refund ..." |
| T21 | "Two transfers of the same ticket: exactly one succeeds. The other gets 404, because its caller is no longer the holder." | SPEC | "T21: two transfers of the same ticket at once ...", "T21: eight transfers of the same ticket at once: one 200 and seven 404" |
| T20, T13 | A chain of up to three transfers per ticket with a refund sent together with one of the hops (ten chains, at least twelve transfers): the ticket ends void for its last holder, each ticket is paid back once, and no code it ever had checks in | DERIVED | "T20 T13: a chain of transfers racing a refund never leaves a void ticket with a code that works" |

## Refunds of transferred tickets

| Req | Statement | Origin | Test |
|---|---|---|---|
| T22 | "Refunds still go to the order's buyer, and work as before." 201 `{refund, order}`, the ticket's price, one `refund` ledger entry on the buyer's order, the order still the buyer's | SPEC | refunds: "T22: the owner refunds it through the order as before ...", "T22: the money is booked on the buyer's order ...", "T22: an order refunded in full, part of it passed on ..." |
| T22 | "A transferred ticket that is refunded becomes void for its new holder." | SPEC | refunds: "T22: the ticket becomes void for its new holder", "neither code of the refunded ticket lets anyone in ..." |
| T22 | As before: a second refund is 409 `already_refunded`; a checked-in ticket is 409 `ticket_checked_in`; only the owner refunds (the new holder and the buyer get 404, staff 403); an event cancellation refunds the order and voids the ticket for its new holder | SPEC (base rules), D31, D33 | refunds: "T22: refunding it again ...", "T22: a transferred ticket that was checked in ...", "T22: who may refund is unchanged ...", "T22: cancelling the event refunds the order ..." |

## What could not be tested

- Nothing could be run against working transfer code: it does not exist yet. Every file was run and fails on the missing routes, so a mistake in an assertion past the first transfer can only show once the code lands.
- The two `*.delivery.test.mjs` files skip on this stack: `WEBHOOK_TEST_HOST` is not set, and the running stack does not allow a receiver host. They were only checked to load and skip.
- "The old code stops working at once": tested with the next request after the transfer and with the same-instant race (T19). A window shorter than one request cannot be seen from outside.
- The seat of a transferred ticket, and `refunded_cents`, fees and tax on a refunded transferred ticket: left to the seats and pricing writers.
- That no webhook retry or restart repeats a `ticket.transferred` delivery: covered for every type by the existing delivery tests, not repeated here.

## ASSUMED: points the spec and `DECISIONS.md` do not settle

1. **A cancelled event.** Its tickets are void, so both "a void ticket returns 409 `ticket_void`" and "otherwise 409 `transfer_closed`" apply, and nothing says which 409 comes first. The test accepts either code. The brief asked for `transfer_closed`; D23 answers `ticket_void` for the similar check-in case. Needs a decision row.
2. **Order among the 409s** when several apply (void and at the limit, checked in and started, at the limit and started): not asserted anywhere.
3. **`GET /api/me/orders` items carry their tickets as `item.tickets`.** The addendum says this route "still" shows the buyer every ticket, but the list item was a bare order until now. The test "shows the buyer every ticket of the order" expects a `tickets` list on the order item. The other `/api/me/orders` test asserts only that no code issued to someone else is anywhere in the answer.
4. **"Without `code`" means the key is absent,** not null, on the buyer's order views (as the existing webhook tests read "without its code").
5. **The transfer answer does not carry the new code.** The caller is the previous holder by the time the answer is written, and "only the new holder and the org's owners and staff may see the new code". Asserted as: the code the new holder reads is nowhere in the answer. Whether the `code` key is left out or null is not asserted.
6. **`holder_name` after a transfer:** not asserted (the recipient may have no account and so no name).
7. **Letter case of `holder_email`** after a transfer to an address with capital letters: compared ignoring case. D4 would return it in lower case; no test pins that for `to_email`.
8. **`transfer_count` is on every ticket object** (ticket read, `/api/me/tickets`, order detail, attendee list, check-in answer, webhook) and is 0 for a ticket that was never passed on, imported tickets included.
9. **A ticket can go back to an earlier holder,** and that counts as one more transfer.
10. **A refused transfer (400, 404, 409) does not count** toward the limit of three.
11. **The holder can read a ticket in any state** (void, checked in, event started, draft or cancelled): the read has no state rule.
12. **Moving an event's start back into the future reopens transfers,** and publishing a draft opens them: the rule is read against the event as it is at the time of the call.
13. **The ticket in the webhook is the ticket after the transfer** (`holder_email` equal to `to_email`, `transfer_count` already raised).
14. **In the refund race the refund is 201 in both outcomes;** only the transfer can lose.
15. **Not asserted:** whether the owner and staff see the code on `GET /api/orders/{orderId}` after a transfer ("may see"), and whether `q=` on the attendee list matches a name for a transferred ticket.
