# Trace: teams and money (org orders, refunds, ledger, webhooks)

Spec: `SPEC.md` "Addendum A: Teams" (rules 2 to 9, "Leads"), read with `DECISIONS.md` section C (A9 to A12) and section A (D1, D7, D26, D33). Tests are black-box over HTTP, built on the shared fixture `tests/helpers/teams.mjs` (tree Toronto > Music > Jazz, Toronto > Sports, Ottawa; one published event per team and one with no team; a second org) and `tests/helpers/team-money.mjs`.

Origin: SPEC (the addendum's words), DECISION (pinned by a `DECISIONS.md` id), DERIVED (a usual hidden check).

Status: the non-delivery files pass against the running API (2026-12-05). Delivery files skip unless `WEBHOOK_TEST_HOST` is set.

Updated 2026-12-05: ledger summaries are checked with `assertSummary` (`tests/helpers/team-money.mjs`): `gross_cents`, `refunded_cents` and `net_cents` exactly; `fees_cents` and `tax_cents` (Addendum B) may be absent, else the integer 0; no other key. Four audit gaps added (marked below). No test here pins the D31 order changed at 14:05.

## Org orders and order detail

| Statement | Origin | Test |
|---|---|---|
| Rule 8: order lists are filtered by what the caller can see; checked for each of the 9 fixture users against the fixture's `SEES` map | SPEC | tests/team-access/org-orders.test.mjs: "rule 8: <user> lists exactly the orders of ..." |
| Rule 7: access never flows up or sideways (Music member lists no Toronto, Sports or Ottawa order) | SPEC | org-orders: "rule 7: a member of Music lists no order ..." |
| The filtered list paginates over the filtered set only, oldest first, no repeats | DERIVED, D7 | org-orders: "rule 8 D7: limit=1 ...", "limit=2 ..." |
| Rule 8: an order of an event the caller cannot see is 404 on `GET /api/orders/{id}`, 200 otherwise (each user x each event) | SPEC | tests/team-access/order-detail.test.mjs: "rule 8: <user> gets 200 ... and 404 ..." |
| Rule 8 with the original "paying or cancelling one that isn't theirs is a 403": 404 when the member cannot see the event, 403 when they can | SPEC, D1 | order-detail: "rule 8: paying a pending order of an event a member cannot see ...", "... sees but did not buy is still 403" |
| Rule 9: buyers' access to their own orders and tickets is unchanged (read, pay, cancel, `/api/me/orders`, `/api/me/tickets`), even on events the buyer cannot see as staff | SPEC | order-detail: "rule 9: ..." (5 tests) |
| Cross-tenant: another org's owner gets 404 | SPEC | org-orders: "cross-tenant ..." |

## Refunds

| Statement | Origin | Test |
|---|---|---|
| Rule 2: owners refund anything, also an owner who is in a team | SPEC | tests/team-access/refunds.test.mjs: "rule 2: ..." |
| "A lead can refund orders for events they lead": Music lead on Music and Jazz (subtree); Toronto lead on Toronto, Music, Jazz, Sports | SPEC | refunds: "A10: refunds an order of ..." |
| A10: a lead on an event they see but do not lead is 403 (event with no team; Music for the Ottawa lead who is a Music member) | DECISION A10 | refunds: "A10: 403 on ..." |
| A10 + rule 8: a lead on an event they cannot see is 404 (parent, sibling, other root) | DECISION A10 | refunds: "A10 rule 7: 404 on ..." |
| A member who leads nothing is 403 on a covered event, 404 on an uncovered one | SPEC rule 5, rule 8 | refunds: "team members and staff who lead nothing" |
| Rule 3: staff in no team are 403, as before | SPEC | refunds: "rule 3: staff in no team get 403 ..." |
| A refused refund changes neither the order nor its tickets | DERIVED | every `refused(...)` case checks the order as the owner sees it |
| Check order: 404 before 400, 403 before 400 for a lead | D1 | refunds: "D1: ..." (3 tests) |
| A replay of a lead refund after the event moves to a team the lead does not cover is 404, and there is still one refund entry (audit gap) | D26, SPEC rule 8 | refunds: "D26 rule 8: a replay after the lead loses sight ..." |
| Idempotency on a lead refund: replay returns the same refund and writes one entry; other tickets with the same key is 409 `idempotency_conflict`; a 403 does not use up the key | D26 | refunds: "D26: ..." (3 tests) |

## Ledger

| Statement | Origin | Test |
|---|---|---|
| Owners see every entry and a whole-org summary (numbers computed from the orders the test paid and refunded) | SPEC rule 2 | tests/team-access/ledger.test.mjs: "A9 rule 2: ...", "A9: the owner summary has the numbers ..." |
| "It only contains entries for events they lead, and `summary` covers the same entries", for each lead | SPEC, A9 | ledger: "A9: <lead> sees exactly the entries of ...", "A9: the lead of Music has the Music and Jazz numbers only" |
| Covered but not led is hidden (Ottawa lead who is a Music member) | SPEC, A9 | ledger: "A9: the lead of Ottawa who is a member of Music ..." |
| No lead sees the event with no team ("Nobody leads an event that has no team") | SPEC | ledger: "A9: nobody but the owners sees entries of the event with no team" |
| A lead of a team with no events: 200, no entries, zero summary | DECISION A9 | ledger: "A9: a lead of a team with no events ..." |
| The lead ledger paginates over its own entries, the lead summary on every page, oldest first | DERIVED, D7 | ledger: "A9 D7: ..." (2 tests) |
| A cursor from the owner's ledger leaks nothing on a lead's ledger (400, or a page with only the lead's entries) | DERIVED, D7 | ledger: "D7: a cursor from the owner ledger ..." |
| Overlapping lead roles: the Music lead also made lead of Jazz sees each Jazz entry once and the same totals (audit gap) | SPEC "subtree", A9 | ledger: "A9: the Music lead also made lead of Jazz ..." |
| Staff who lead nothing get 403 | DECISION A9 | ledger: "A9: <user>, who leads nothing, gets 403" |
| A lead removed from their team gets 403 (also one still a member of another team) | DECISION A9 | ledger: "A9: the lead of Music removed ...", "A9: the lead of Ottawa removed ..." |

## Webhook routes

| Statement | Origin | Test |
|---|---|---|
| "A lead can create, list and delete webhooks, using the existing webhook routes" | SPEC, A11 | tests/team-access/webhook-routes.test.mjs: "A11: <lead> creates ...", "A11: a lead deletes ...", "A11: a lead reads the deliveries ..." |
| Staff who lead nothing get 403 on every webhook route; 403 before 400 | DECISION A11, D1 | webhook-routes: "A11: <user> gets 403 ...", "D1: ..." |
| "The lead only sees and deletes their own webhooks": owner's and another lead's are not listed, and are 404 on delete and deliveries | SPEC, A11 | webhook-routes: "A11: the lead of Music lists ...", "A11: a webhook of ... is 404 ..." |
| Owners list, read and delete every webhook, leads' included | DECISION A11 | webhook-routes: "A11: the owner lists ...", "A11: the owner reads ... and deletes ..." |
| "A lead whose team membership is removed keeps their webhooks": 403 on the routes, the owner still lists the webhook | SPEC, A12 | webhook-routes: "A12: ..." (2 tests) |

## Webhook deliveries (`*.delivery.test.mjs`)

| Statement | Origin | Test |
|---|---|---|
| "Webhooks created by an org owner receive everything, as before": `order.paid`, `order.refunded`, `ticket.checked_in`, `event.cancelled` on all 6 events | SPEC | tests/team-access/lead-webhooks.delivery.test.mjs: "A11 rule 2: ..." |
| "It only receives events for events the lead leads": Music lead gets Music and Jazz only; nothing from parent, sibling, other root or no team | SPEC, A11 | lead-webhooks.delivery: "A11: the Music lead webhook ...", "A11 rule 7: ..." |
| Toronto lead gets the whole Toronto subtree | SPEC | lead-webhooks.delivery: "A11: the Toronto lead webhook ..." |
| A lead who covers but does not lead an event receives nothing for it | SPEC | lead-webhooks.delivery: "A11: a lead of Ottawa who is a member of Music ..." |
| Cancellation refunds reach the lead of the cancelled event (D33) | SPEC, D33 | the expected sets in lead-webhooks.delivery |
| A member of another team joins a sold-out Music event's waitlist as a buyer (201, position 1) and is promoted on release; one `waitlist.promoted` reaches the Music lead and the owner, none the Ottawa lead (audit gap) | SPEC rule 9, A11 | lead-webhooks.delivery: "A11 rule 9: a waitlist promotion ..." |
| Nothing reaches the second org's webhook | SPEC | lead-webhooks.delivery: "cross-tenant: ..." |
| "...which receive nothing until they lead events again": nothing while removed, new events after being made lead again, nothing sent late | SPEC, A12 | tests/team-access/lead-membership.delivery.test.mjs: "A12: removed from the team ..." |
| A lead demoted to member receives nothing | SPEC | lead-membership.delivery: "A12: demoted to member ..." |
| "...when the event fires": an event moved away stops reaching the old lead and still reaches the Toronto lead | SPEC | lead-membership.delivery: "A11: an event moved from Jazz to Sports ..." |

## One identity in two orgs

| Statement | Origin | Test |
|---|---|---|
| A lead in org A who is staff in no team in org B sees B's team-owned event (rule 3), gets 403 on B's ledger and webhooks, keeps A's ledger and A's limits (audit gap) | SPEC rules 3, 4, 5 | tests/team-access/two-orgs.test.mjs (4 tests) |

## Changes mid-way

| Statement | Origin | Test |
|---|---|---|
| A lead demoted to member gets 403 on a refund and the ledger at once, and still sees the order | SPEC rule 5, 6 | tests/team-access/changes.test.mjs: "A10: a lead demoted to member ..." |
| A member made lead refunds at once | SPEC | changes: "A10: a member made lead ..." |
| An event moved Music to Sports leaves the Music lead's ledger, order list, order detail and refunds; stays with the Toronto lead; moves between member lists | SPEC rule 8, A9 | changes: "A9 rule 8: an event moved ...", "A10: after the move ..." |

## Not tested, and why

- `waitlist.promoted` is tested on the Music event only, not on every team event.
- Concurrency (a lead refunding while being removed, A19): the addendum defines no outcome for the race beyond the final state, so there is nothing exact to assert.
- The webhook `scope` field and `created_by` (A11, stored data): not part of any response shape in `DECISIONS.md`, so nothing is asserted about them.
- A lead's webhook created while a lead, then the lead's team is deleted: deleting a team needs it empty of events (409 `team_not_empty`), which the team-route writer covers.
- Event moves by a lead (leading both teams) and their effect on money: the move rules belong to the events writer; only owner moves are used here.
