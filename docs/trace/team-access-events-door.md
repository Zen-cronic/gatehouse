# Trace: teams on the event routes and the door routes

Spec: `SPEC.md` "Addendum A: Teams" (the `team_id` sentence under "New endpoints", "Words used below", rules 2 to 9, "Managing teams", "Events and teams"), read with `DECISIONS.md` section C (A6, A7, A8, A13, A14) and section A (D1, D8, D22). The seven team routes are traced in `docs/trace/teams.md`; orders, refunds, the ledger and webhooks in `docs/trace/team-access-money-webhooks.md`.

Tests are black-box over HTTP. They are built on the shared fixture `tests/helpers/teams.mjs` (tree Toronto > Music > Jazz, Toronto > Sports, and a second root Ottawa; nine users; one published event with tickets on each team and one with no team; a second org with its own owner, team and event) and on `tests/helpers/team-access.mjs`. Every file sits in `tests/team-access/` and runs alone.

Origin: SPEC (the addendum's words), DECISION (pinned by a `DECISIONS.md` id, which the test title carries), DERIVED (follows from the spec, a usual hidden check), ASSUMED (both documents are silent: nothing is asserted).

Status on 2026-12-05: `failing`. Against the stack on `http://localhost:8080` every file fails in setup, because `POST /api/orgs/{orgId}/teams` answers 404: the team code is not built yet. To check the tests themselves for typos, all 13 files (413 tests) were also run once through a throwaway stand-in placed in front of the running API, which added a rough in-memory reading of the addendum; all 413 passed there. The stand-in is not in the repo and proves nothing about the app.

| File | Tests |
|---|---|
| `visibility-matrix.test.mjs` | 62 |
| `event-list.test.mjs` | 21 |
| `deep-tree.test.mjs` | 5 |
| `event-routes-hidden.test.mjs` | 53 |
| `event-routes-covered.test.mjs` | 15 |
| `create-team-id.test.mjs` | 45 |
| `update-team-id.test.mjs` | 31 |
| `update-team-id-staff.test.mjs` | 30 |
| `public-routes.test.mjs` | 16 |
| `door-hidden.test.mjs` | 44 |
| `door-covered.test.mjs` | 63 |
| `changes-at-once.test.mjs` | 8 |
| `buyers.test.mjs` | 20 |

## The fixture

`setupTeamOrg({ tickets, quantity, price_cents })` returns `{ org, owner, teams, users, events, buyer, other }`. The exported maps `SEES` and `LEADS` say which fixture events each fixture user sees and leads; the matrix tests read them.

| User key | Org role | Teams | Sees |
|---|---|---|---|
| `owner` | owner | none | all six events |
| `ownerInSports` | owner | member of Sports | all six |
| `leadToronto` | staff | lead of Toronto | Toronto, Music, Sports, Jazz, no team |
| `leadMusic` | staff | lead of Music | Music, Jazz, no team |
| `memberMusic` | staff | member of Music | Music, Jazz, no team |
| `memberSports` | staff | member of Sports | Sports, no team |
| `memberJazz` | staff | member of Jazz | Jazz, no team |
| `staffNoTeam` | staff | none | all six |
| `leadOttawaMemberMusic` | staff | lead of Ottawa, member of Music | Ottawa, Music, Jazz, no team |

## Who sees which event

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| V1 | "A user covers an event if the event has no team, or if its team is in the subtree of any team the user belongs to." | SPEC | visibility-matrix: one test for each of the 9 users on each of the 6 events (54), "covers: an event with no team is seen by every member of the org", "covers: a user in two teams sees the events of both subtrees and nothing else", "covers: a second root is a separate tree"; deep-tree: "covers: a member of the root sees the events of all five levels" |
| V2 | "A team's subtree is the team itself plus all of its descendants." | SPEC | visibility-matrix: `leadToronto` and `memberMusic` rows; deep-tree: all four visibility tests |
| V3 | Rule 2: "Org owners keep full access to everything, as before. Owners can also belong to teams, which changes nothing for them." | SPEC | visibility-matrix: `owner` and `ownerInSports` rows; event-routes-covered: "rule 2: an owner who is a member of Sports edits and cancels an event of another root"; door-covered: `ownerInSports` at ottawa, `owner` at toronto; create-team-id and update-team-id: the `ownerInSports` cases |
| V4 | Rule 3: "Org staff who belong to no team keep their current access to every event in the org." | SPEC | visibility-matrix: `staffNoTeam` rows; event-list: `staffNoTeam`; event-routes-covered and door-covered: `staffNoTeam` cases |
| V5 | Rule 4: "Org staff who belong to at least one team can only see and manage events they cover." | SPEC | visibility-matrix; event-routes-hidden (48 route cases); event-routes-covered |
| V6 | Rule 6: "A team member has the same event access as org staff, limited by rule 4." | SPEC | event-routes-covered: update, ticket types and publish answer 2xx and cancel stays 403 for six user and event pairs; "rule 6: a member takes a draft on a team they cover from creation to published" |
| V7 | Rule 7: "Access never flows up or sideways. A member of Toronto > Music cannot see events owned by Toronto or Toronto > Sports." | SPEC | visibility-matrix: "rule 7: the member of Music sees the Music and Jazz events, not the Toronto or Sports events"; deep-tree: "rule 7: a member of level 3 ...", "rule 7: a member of level 5 ...", "rule 7: a lead of level 4 ..." |
| V8 | A hidden event answers exactly like one that does not exist (same status, code and message) | DERIVED | visibility-matrix: "a hidden event answers exactly like an event that does not exist"; event-routes-hidden: "rule 8: a hidden event answers like one that does not exist, on a write route too" |
| V9 | Tenancy is unchanged: another org and non-members still get 404; no token still gets 401 | DERIVED | visibility-matrix: the two "tenancy is unchanged" tests and "no token: 401 unauthenticated before any team rule" |
| V10 | The role in a team does not change what is seen (a lead of Jazz sees what a member of Jazz sees) | DERIVED | changes-at-once: "covers: the role in a team does not widen what is seen" |

## The org event list

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| L1 | Rule 8: "Event lists, attendee lists, order lists, the ledger and CSV exports are all filtered by the same rule." (event lists) | SPEC | event-list: "rule 8: <user> lists exactly the events they can see ..., oldest first" for each of the 9 users; "the list never holds an event of another org, for any user" |
| L2 | The list pages over the filtered set: no short or empty page before the end, `next_cursor` null at the end | DERIVED | event-list: "rule 8: <user> pages over the filtered list one event at a time" (4 users), "a page is filled from the visible events only (limit=2 ...: 2, 2, 1)", "the first page of a restricted member starts at their first visible event", "when every visible event fits on one page, next_cursor is null" |
| L3 | Drafts follow the same rule | DERIVED | event-list: "rule 8: drafts follow the same rule" |
| L4 | `limit` under 1 is still a 400 for a restricted member; a non-member still gets 404 | D8, DERIVED | event-list: "D8: a limit under 1 ...", "a user who is not a member still gets 404 not_found on the list" |

## Hidden events on the org event routes

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| H1 | Rule 8: "Events a staff member can't see are 404 for them, not 403, on every route that takes an event or something inside it" (detail, update, publish, cancel, ticket type create and update) | SPEC | event-routes-hidden: 8 user and event pairs on 6 routes (48 tests) |
| H2 | Nothing changes on the event after the refused calls | DERIVED | event-routes-hidden: "rule 8: nothing changed on the hidden events" |
| H3 | 404 comes before 400 and before 403 | D1 | event-routes-hidden: "D1: 404 comes before 400 ...", "rule 8: 404 comes before 403: a staff member cancelling a hidden event gets 404, and 403 on one they can see" |
| H4 | A ticket type of a hidden event is 404 under a visible event | DERIVED | event-routes-hidden: "rule 8: a ticket type of a hidden event is 404 under an event the caller can see" |
| H5 | Rule 5 gives leads refunds, the ledger and webhooks only: cancel stays with owners | SPEC | event-routes-covered: "rule 5 gives leads refunds, the ledger and webhooks, not cancel" |

## `team_id` on create

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| C1 | "Events gain an optional `team_id`, settable on create and update" | SPEC | create-team-id: every 201 case; "<user> creates an event with no team_id in the body: 201 with team_id null" (6 users) |
| C2 | "A null `team_id` means the event belongs to no team." | SPEC | create-team-id: "<user> creates an event with team_id null: 201 with team_id null" (3 users); "an event a member creates with no team is seen by every member" |
| C3 | "`team_id` must be a team of the same org, otherwise 404." | SPEC, A6 | create-team-id: "A6: <user> sets a team of another org: 404" and "A6: <user> sets a team that does not exist: 404" for owner, ownerInSports, staffNoTeam, memberMusic, leadToronto; "the other org cannot use this org's team either" |
| C4 | "On create, staff in teams can set `team_id` to no team or to any team whose events they would cover." | SPEC | create-team-id: the 201 rows of the case table (own team, a team down the tree, a user in two teams) |
| C5 | Staff in teams naming a team they do not cover get 403, and nothing is created | A6 | create-team-id: the 403 rows of the case table (parent, sibling, another root, for members and leads) |
| C6 | "Staff in no team can set any team of the org." | SPEC | create-team-id: "staff in no team sets any team of the org (<team>): 201" for all five teams |
| C7 | A new event is seen at once by those who cover its team and by nobody outside it | DERIVED | create-team-id: "a new event is seen at once by those who cover its team, and by nobody outside it" |
| C8 | A `team_id` that is not a string is refused with a 4xx (400 or 404 accepted) and creates nothing | DERIVED | create-team-id: "a team_id that is not a string is refused with a 4xx and creates nothing" |

## `team_id` on update

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| U1 | "Changing an existing event's `team_id` needs one of these: the org owner role" | SPEC | update-team-id: the `owner` and `ownerInSports` rows (sibling team, another root, to no team, from no team) |
| U2 | "or leading the event's current team and the new team" | SPEC | update-team-id: the `leadToronto` and `leadMusic` 200 rows; "a lead who moves an event inside their subtree changes the team and the other fields sent with it" |
| U3 | A lead of only one of the two teams gets 403 | SPEC, A8 | update-team-id: six 403 rows (lead of the current team only; lead of the new team only; lead of the current team who is a member of, or only covers, the new one) |
| U4 | "Leads can't move an event to no team." | SPEC, A8 | update-team-id: "A8: a lead moves an event to no team" (3 rows) |
| U5 | "Nobody leads an event that has no team": only an owner gives a team to an event that has none | SPEC, A8 | update-team-id: "A8: a lead gives their team to an event that has none" (2 rows); update-team-id-staff: the three "gives ... to an event that has none" rows |
| U6 | "Anyone else gets 403 if they can see the event." | SPEC, A8 | update-team-id-staff: ten 403 rows for members and staff in no team, each with a check that the team and the title did not change |
| U7 | A member or lead who cannot see the event gets 404 | SPEC rule 8, A8 | update-team-id-staff: five "rule 8: ..." rows; update-team-id: "rule 8: a lead changing the team of an event they cannot see gets 404, also when the new team is one they lead" |
| U8 | Sending the event's current `team_id` is not a change | A7 | update-team-id-staff: "A7: sending the current team_id is not a change" (10 rows: members, leads, staff in no team, the owner, with a team and with null), "A7: the current team_id sent with other fields saves those fields", "A7 holds only for those who may update the event" |
| U9 | The new team must be one of the same org, otherwise 404 (asserted for the owner) | SPEC | update-team-id: "the owner sets a team of another org, or one that does not exist: 404" |
| U10 | A refused change saves none of the other fields sent with it; an update without `team_id` keeps the team | DERIVED | update-team-id: "a refused move changes none of the other fields sent with it", "PATCH changes only the fields sent"; update-team-id-staff: "a refused team change saves none of the other fields sent with it" |
| U11 | A move takes effect at once for the old and the new team | DERIVED | update-team-id: "a move takes effect at once", "taking the team away shows the event to every member; giving one hides it from those outside", "a published event can be moved by the owner" |
| U12 | Changing the team of a cancelled event is 409 `event_cancelled` | D22 | update-team-id: "D22: changing the team of a cancelled event is 409 event_cancelled, for the owner too" |

## `team_id` on event objects, and the public routes

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| P1 | "returned on every event object" (create, detail, list, update, publish, cancel answers) | SPEC | public-routes: "team_id is on the event in the create, detail, update, publish and cancel answers", "team_id is null, not missing, on an event with no team"; event-list: "every item carries team_id"; visibility-matrix: each 200 case checks `team_id` |
| P2 | `team_id` is on the public event objects too | A13 | public-routes: "A13: the public detail of the <event> event carries team_id" (6), "A13: every item of the public list carries team_id" |
| P3 | Rule 9: "Public routes ... are not affected by teams." | SPEC | public-routes: "rule 9: <user> reads the public detail of the <event> event, which they cannot see as staff: 200" (4), "rule 9: the public list holds every published event of the org for a restricted staff member", "rule 9: the public cover of an event is served to anyone, also to staff who cannot see the event", "rule 9: a draft stays 404 on the public routes for everyone" |

## The door routes

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| G1 | Rule 8: hidden events are 404 on "check-in, attendees, CSV, covers" | SPEC | door-hidden: 7 user and event pairs on 5 routes (35 tests); the check-in uses a real, valid code of the hidden event |
| G2 | Nothing happens at a hidden door: no check-in, no imported guest, no cover, no CSV in the answer | DERIVED | door-hidden: "rule 8: nothing happened at the hidden doors", "the export of a hidden event holds no CSV", "the tickets whose codes were tried are still valid" |
| G3 | 404 comes before 400 at a hidden door | D1 | door-hidden: "D1: 404 comes before 400 at a hidden door" |
| G4 | A check-in by code of a ticket of a hidden event answers the same as an unknown code (status, code, message) | DERIVED from rule 8 | door-hidden: "a code of a hidden event answers like an unknown code, at a door the caller can use", "... at the door of the event with no team", "at a hidden door, a valid code, an unknown code and an unknown event all answer the same 404" |
| G5 | Rule 8: "attendee lists ... and CSV exports are all filtered by the same rule" | SPEC | door-hidden: the attendee list and export rows, "a search on the attendee list of a hidden event is 404 too"; door-covered: "the export of a covered event holds only that event's tickets, none of a hidden event" |
| G6 | Rules 2, 3, 4 and 6: the door routes still work for those who cover the event | SPEC | door-covered: 12 user and event pairs on 5 routes (60 tests): check-in 200, attendee list, CSV import, CSV export, cover upload |
| G7 | The door rules themselves are unchanged for a member who covers the event | DERIVED | door-covered: "a second scan is 409 already_checked_in", "a code of another event they cover is still 404 at this door" |
| G8 | Rule 9: the public cover fetch is not affected | SPEC | public-routes: "rule 9: the public cover of an event is served to anyone, also to staff who cannot see the event" |

## Changes take effect at once

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| X1 | "When a staff member leaves their last team, rule 3 applies again and they can see every event in the org. This is intended" | SPEC | changes-at-once: "rule 3, stated as intended: a member removed from their only team by an owner sees every event again" |
| X2 | Rule 4 applies from the first team on | SPEC | changes-at-once: "rule 4: a staff member added to their first team loses sight of the events outside it" (detail, list, a door route and an update) |
| X3 | "A user can belong to several teams" | SPEC | changes-at-once: "covers: a second team adds its subtree, and leaving it takes that subtree away again" |
| X4 | An owner demoted to staff while in a team is restricted from that moment, and unrestricted again when promoted | A14 | changes-at-once: "A14: an owner in a team sees everything; demoted to staff they are restricted from that moment; promoted again they see everything" |
| X5 | "Removing a user from the org removes them from all its teams." | SPEC | changes-at-once: "a user removed from the org loses their team memberships: added back as staff, they are in no team and see every event" (also reads the two teams' member lists as the owner) |
| X6 | "Deleting a team removes its memberships." | SPEC | changes-at-once: "deleting a team removes its memberships: its only member is in no team again and sees every event" |
| X7 | Moving a team changes what its members and its old and new ancestors see | DERIVED from "subtree" | changes-at-once: "covers: moving a team moves what its members and its old and new ancestors see, at once" |

## Buyers

| Req | Addendum sentence | Origin | Test |
|---|---|---|---|
| B1 | Rule 9: "buyers' access to their own orders and tickets, are not affected by teams" | SPEC | buyers: for 4 restricted staff members, each on an event they cannot see as staff: "still reads their own order for it: 200 with the tickets", "finds that order in their own order list", "finds those tickets in their own ticket list" |
| B2 | A restricted staff member can order, pay, be declined and cancel for an event they cannot see | SPEC rule 9 | buyers: "rule 9: a restricted staff member pays, is declined on, and cancels their own pending orders for an event they cannot see" |
| B3 | A ticket held by email (CSV import) is in the holder's own ticket list, whatever the event's team | SPEC rule 9 | buyers: "rule 9: a ticket imported for a restricted staff member on an event they cannot see is in their own ticket list" |
| B4 | Holding a ticket gives no door access | DERIVED from rule 8 | buyers: "rule 8: holding a ticket gives <user> no door access" (4) |
| B5 | A buyer in no org is unaffected | SPEC rule 9 | buyers: "rule 9: a buyer who is in no org reads their own order and tickets for every event, whatever its team" |

## Not tested, and why

| Point | Why |
|---|---|
| On update, a caller who is not an owner names a team of another org or a team that does not exist: 403 or 404 | ASSUMED. The addendum gives 404 for the team and 403 for the right, and neither it nor A8 says which comes first for a lead or a member. Only the owner's 404 is asserted. |
| On create, a body that is invalid and also names a team the caller does not cover: 400 or 403 | ASSUMED. D1 puts the role before the body, but this right depends on a lookup the body names. Nothing is asserted. |
| A `team_id` string that is not shaped like an id | ASSUMED. It could be a 400 or a 404. Only non-string values are sent, and either status is accepted. |
| A request already in flight when a team membership changes (for example an upload that finishes after the caller is added to their first team) | It needs a paused request, and the rule that tests do not sleep leaves no way to hold one. The checks here are on the next request after the change. |
| Membership changes made by a lead (adding and removing inside their subtree) and their effect on visibility | The fixture changes teams as the owner only. A lead's rights on the team routes are traced in `docs/trace/teams.md`. |
| The waitlist routes for a restricted staff member on a hidden event | They are public routes like ordering, which is tested; a waitlist needs a sold-out ticket type, and the case adds no new rule. |
| Order lists, order detail as staff, refunds, the ledger and webhooks | Traced in `docs/trace/team-access-money-webhooks.md`. |
