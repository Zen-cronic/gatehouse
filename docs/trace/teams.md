# Trace: team routes (Addendum A)

Spec: `SPEC.md` "Addendum A: Teams" (the seven new team routes only) and `DECISIONS.md` section C, calls A1 to A20, as of 2026-12-05.
Test files are under `tests/teams/`, with shared helpers in `tests/teams/_teams.mjs`. How teams change the existing routes is traced by the `tests/team-access/` writers, not here.

Status at commit time: every file fails with `404 not_found` on the first team route, because the routes are not built yet.

| Req | Addendum sentence or call | Origin | Test |
|---|---|---|---|
| T1 | `POST /api/orgs/{orgId}/teams` with `name`, `parent_team_id` (optional) returns `201 {team}` | SPEC, A15 | create: "owner creates a root team...", "owner creates a child team..." |
| T2 | Team shape `{id, name, parent_team_id, created_at}` | A15 | `assertTeam` in `_teams.mjs`, used by create, depth-cycles, list, update |
| T3 | Team names: required, trimmed, 1 to 200 characters, not unique | A2 | create: "A2: team names are not unique", "A2: the name is trimmed...", "A2: a missing, empty, blank..."; update: "A2: a renamed name is trimmed", "A2: an empty, blank..." |
| T4 | Only org owners can create root teams | SPEC, A16 | create: "A16: a lead cannot create a root team", "plain staff cannot create a root or a child team" |
| T5 | The lead of a team, or of any of its ancestors, can create child teams under it | SPEC, A16 | create: "a lead creates a child under the team they lead", "...under a descendant of their team"; members-add: "a lead can add another lead" (the new lead creates a child) |
| T6 | A lead cannot create under a team outside their subtree; a plain member cannot create | A16 | create: "A16: ...sibling team", "A16: ...parent of their team", "a team member (not lead) cannot create..." |
| T7 | Teams of other orgs are 404 | SPEC | create: "a parent from another org is 404..." (owner and lead); depth-cycles: "moving under a team of another org"; list, update, delete, members-add, members-remove: "another org's team..." tests |
| T8 | Staff without the right to manage a team get 403 | SPEC | create, update, delete, members-add, members-remove: plain staff, member and lead 403 tests |
| T9 | A non-member gets 404 for anything inside an org (original spec) | SPEC | every file: "a non-member gets 404" / "a user who is not an org member gets 404" |
| T10 | Unknown body fields and non-object bodies are 400 | D2, D6 | create: "D2: unknown fields...", "D6: a body that is not a JSON object..."; update: "D2: unknown fields..."; members-add: "a missing or non-string user_id, or an unknown field..." |
| T11 | A root team is level 1; teams nest up to 5 levels | SPEC | depth-cycles: "five levels are allowed" |
| T12 | Creating a team deeper than level 5 returns 400 `team_too_deep` | SPEC | depth-cycles: "a sixth level is 400 team_too_deep...", "a lead also gets 400 team_too_deep..." |
| T13 | Moving a team so that any team would be deeper returns 400 `team_too_deep`, checked against the deepest descendant | SPEC, A4 | depth-cycles: "A4: moving a team so its deepest descendant reaches level 5 is allowed", "...passes level 5 is 400", "A4: moving a leaf under a level-5 team..." |
| T14 | A parent that is the team itself or one of its descendants returns 400 `team_cycle` | SPEC | depth-cycles: "setting a team as its own parent...", "setting a child as the parent...", "setting a deeper descendant..." |
| T15 | `team_cycle` is checked before depth | A4 | depth-cycles: "A4: team_cycle is checked before depth" |
| T16 | `parent_team_id: null` on PATCH makes a root; a PATCH with neither field is 400 | A4 | depth-cycles: "A4: parent_team_id null on PATCH makes the team a root", "A4: a PATCH with neither name nor parent_team_id..." |
| T17 | `GET /api/orgs/{orgId}/teams`: any org member, paginated list of teams with `id`, `name`, `parent_team_id` | SPEC, A3 | list: "A3: staff in no team list every team...", "A3: owners, leads and team members see the same full list", "an org with no teams..." |
| T18 | Pagination: `limit` default and cap, under 1 is 400, a cursor the server did not issue is 400, oldest first | SPEC, D7, D8 | list: "pagination: limit=2 walks...", "D8: a limit over 100...", "D8: a limit under 1...", "D7: a cursor the server did not issue...", "D7: a cursor from another org's team list...", "D7: a cursor from a team member list...", "team members page with limit and cursor", "D7: a cursor from one team's member list..." |
| T19 | `GET /api/orgs/{orgId}/teams/{teamId}/members`: any org member, paginated `{user, role}`; `user` has `id`, `email`, `name` and equals the org members list user (also in the add answer) | SPEC, A3, A15 | list: "A15: team members list {user, role} with the org members list user, oldest first", "a team with no members...", "the member list matches..."; members-add: `assertTeamUser` in the 201 tests |
| T20 | `PATCH /api/orgs/{orgId}/teams/{teamId}`: org owner, `name`, `parent_team_id` (either, or both), `200 {team}` | SPEC | update: "owner renames a team...", "owner renames and moves in one PATCH", "a move alone keeps the name"; depth-cycles: "A4: a root can be moved under another team" |
| T21 | Only the owner renames or moves: staff, leads of the team or of its parent, members get 403 | SPEC | update: "plain staff cannot...", "the lead of the team cannot...", "the lead of the parent team cannot...", "a team member cannot rename", "after the refused attempts the team is unchanged" |
| T22 | `DELETE /api/orgs/{orgId}/teams/{teamId}`: org owner, `204` | SPEC | delete: "owner deletes an empty team: 204 with no body, then it is 404 everywhere", "a deleted team cannot be used as a parent" |
| T23 | Only the owner deletes | SPEC | delete: "plain staff cannot delete...", "a lead cannot delete their team or a child of it" |
| T24 | Deleting a team with child teams returns 409 `team_not_empty` | SPEC | delete: "a team with a child team is 409 team_not_empty..." |
| T25 | Deleting a team with events returns 409 `team_not_empty`, whatever the event status | SPEC, A5 | delete: "a team with an event is 409...", "A5: a cancelled event still blocks...", "an event moved off the team no longer blocks the delete" |
| T26 | Deleting a team removes its memberships | SPEC | delete: "deleting a team removes its memberships" (seen through the first-team rule) |
| T27 | `POST .../members` with `user_id`, `role` (`lead` or `member`) returns `201 {team_id, user, role}` | SPEC, A15 | members-add: "owner adds staff in no team...", "owner adds a lead to any team...", "a role other than lead or member is 400" |
| T28 | A user must already be an org member to join a team, otherwise 404 | SPEC rule 1 | members-add: "rule 1: a user who is not an org member is 404" |
| T29 | Owners can belong to teams | SPEC rule 2 | members-add: "rule 2: an owner can also join a team" |
| T30 | A user can belong to several teams, with one role in each | SPEC | members-add: "a user may belong to several teams with one role in each" |
| T31 | Adding someone already in that team returns 409 `already_member`, whatever the role | SPEC | members-add: "adding someone already in the team is 409..."; races: "the same user added to the same team 10 times at once..." |
| T32 | Org owners can add and remove team members anywhere | SPEC | members-add: "owner adds..."; members-remove: "owner removes a member...", "owner removes a user's last team" |
| T33 | A lead can add members and leads in any team in their subtree, but only users already in a team of that subtree | SPEC, A17 | members-add: "A17: a lead adds a user who is already in a team of their subtree", "A17: a lead adds a subtree user to a descendant team", "a lead can add another lead", "A17: ...only in a team outside their subtree", "A17: a lead of a child team cannot add a user who is only in the parent team" |
| T34 | A lead cannot act on a team outside their subtree (sibling, parent) | SPEC | members-add: "a lead cannot add to the parent or a sibling..."; members-remove: "a lead cannot remove from the parent or a sibling..." |
| T35 | Only an org owner can add a user to their first team; a lead gets 403 | SPEC, A18 | members-add: "A18: a lead cannot add a user's first team...", members-remove: "removing a user from the org..." (re-added user) |
| T36 | Only an org owner can remove a user from their last team, counted over every team of the org; a lead gets 403, themselves included | SPEC, A18 | members-remove: "A18: a lead removing a user's last team gets 403...", "A18: a lead removing their own last team gets 403", "A18: the other team that keeps the user may be outside the lead's subtree", "a lead may remove themselves when they keep another team" |
| T37 | A lead can remove members and leads in their subtree | SPEC | members-remove: "a lead removes a member from a team in their subtree...", "a lead removes another lead from their subtree" |
| T38 | Removing someone who isn't in the team returns 404 | SPEC | members-remove: "removing a user who is not in the team is 404", "removing twice: the second is 404" |
| T39 | Removing a user from the org removes them from all its teams | SPEC | members-remove: "removing a user from the org removes them from all its teams" |
| T40 | Check order on team routes: 401, 404, 403, 400, 409; on the add-member route a well-formed `user_id` who is not an org member is 404 for every caller, before their 403 and a bad `role` (a malformed or missing one is 400); removing someone not in the team is 404 before 403; otherwise a caller who may not manage the team gets 403 before the rest of the body | A1, D1, D1a | create: "A1: plain staff with a bad body gets 403 before 400", "A1: a non-member with a bad body gets 404 before 400", "no token is 401"; update: "D1: 403 comes before 400, team_cycle included", "a non-member gets 404, also with a bad body"; delete: "D1: 403 comes before 409 team_not_empty"; members-add: "A1: plain staff with a bad body...", "A1: a target user who is not an org member is 404 before a lead's 403", "A1, D1a: a well-formed user_id who is not an org member is 404 before a bad role", "A1, D1a: ...404 for every caller, before their own 403", "A1, D1a: a malformed or missing user_id is still 400", "A1: plain staff adding a user who is an org member is still 403", "A1: 400 comes before 409 already_member", "A1: a lead outside the team gets 403 before 400 and before 409"; members-remove: "A1: a lead removing someone who is not in a team outside their subtree gets 404 before 403" |
| T41 | Two leads removing a user's last two teams at once: at most one succeeds and the user keeps a team | A19 | races: "A19: two leads removing a user's last two teams at once..." (10 rounds) |
| T42 | Creating and moving teams see a settled tree: concurrent moves never leave a cycle or a team below level 5 | A19 | races: "A19: two moves at once that would together make a cycle...", "A19: two moves at once that would together pass level 5..." (10 rounds each) |
| T43 | A failed request changes nothing | DERIVED | create: "a failed create leaves no team behind"; depth-cycles: "a sixth level ... nothing is created", "...the tree is unchanged"; members-add: "A18: ... nothing is added"; members-remove: "...the user stays"; update: "after the refused attempts..." |
| T44 | "Last team" is counted per org: a team in another org does not keep the user | A18 | members-remove: "A18: last team is counted per org..." |
| T45 | Team leads gain no org-level rights: a lead cannot make themselves org owner (403, role unchanged) | DERIVED | members-add: "a lead cannot make themselves org owner..." |
| T46 | Changing an event's team needs leading the current team and the new one, even when they are two separate roots | SPEC | team-access/lead-two-roots: "a lead of two separate root teams moves an event..." |

## Judgment calls made here (ASSUMED)

- A `parent_team_id` that does not exist in any org is 404, like one of another org (create and PATCH).
- In the depth race, exactly one of the two moves succeeds, since either order makes the second too deep.
- The cycle race allows zero or one success; only the tree's validity is pinned.

## Sentences not tested here, and why

- Permission rules 3 to 9, "Events and teams" and "Leads": how teams change event, order, door, refund, ledger and webhook access. They belong to the `tests/team-access/` writers.
- "Owners can also belong to teams, which changes nothing for them": only joining is tested here; the "changes nothing" part is about event access (team-access).
- "When a staff member leaves their last team, rule 3 applies again": an event-visibility effect (team-access). Here only the owner-only rule for that removal is tested.
- "Removing a user from the org doesn't count, since they lose all access anyway": the membership cleanup is tested; the lost access is identity and team-access scope.
- A14 (owner demoted while in teams) and A6 to A13: team-access scope.
- A19's locks themselves: only their visible outcome can be tested, and a race test can pass by luck on a given run.
- D8's cap of 100 is only checked with a short list (a `limit` above 100 is accepted); a list longer than 100 teams is not built.
