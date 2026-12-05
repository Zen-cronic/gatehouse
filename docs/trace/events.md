# Trace: events, time zones, ticket types, publishing and the public routes

Spec: `SPEC.md` ("API: events and ticket types", the runtime contract, the permissions table), and `DECISIONS.md` section A (D1, D2, D3, D5, D6, D7, D8, D16 to D23, and the event and ticket type shapes). Tests are black-box over HTTP and use only the shared helpers plus `tests/helpers/events.mjs`.

Origin: SPEC (written in the spec), DECISION (pinned by a `DECISIONS.md` id, which the test title carries), DERIVED (a usual hidden check), ASSUMED (spec and decisions both silent; nothing is asserted).

Updated 2026-12-05: local times are echoed exactly as sent (D18, TZ8), every PATCH on a cancelled event is 409 (D22, CA8), `event_cancelled` comes before every other 409 (D23, CA9), and cursors are bound to the list that issued them (D7, PG5, PG6). The former ASSUMED rows A3, A4 and A11 are now tested.

Status is `failing` until the routes land: the tests were written before the app and only checked with `node --check`. Test files are under `tests/events/`; the Test column gives the file and the start of the test title.

## Events: create, read, edit

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| EV1 | Owner or staff create an event: `201 {event}`, status `draft`, every shape field, `cover_url` null | SPEC, D10 | events-create: "an owner creates an event", "a new event has no cover", "a staff member creates" | failing |
| EV2 | Timestamps are UTC, whole seconds, `Z` | SPEC, D3 | events-create: "D3: created_at" | failing |
| EV3 | `description` is optional, default empty string, at most 10,000 characters | D16 | events-create: "D16: description is optional", "D16: a description of 10,000", "D16: description is 10,001" | failing |
| EV4 | `title` is 1 to 200 characters | D16 | events-create: "D16: a title of 200", "D16: title is an empty string", "D16: title is 201" | failing |
| EV5 | Missing or wrong-type fields are 400 `validation_error` | SPEC | events-create: "create returns 400 validation_error when ..." (20 cases) | failing |
| EV6 | `ends_at` must be after `starts_at`, otherwise 400 | SPEC | events-create: "ends_at equals starts_at", "ends_at is before starts_at"; timezone-input: "ends_at is compared with starts_at as instants" | failing |
| EV7 | Unknown body fields are 400, including `status` and `org_id` | D2 | events-create: "D2: ..."; events-update: "D2: ..." | failing |
| EV8 | A body that is not an object, or malformed JSON, is 400 | D6 | events-create: "D6: ..." | failing |
| EV9 | Events in the past are allowed and stay editable | D17 | events-create: "D17"; events-update: "D17: ..." (2); publish: "D17" | failing |
| EV10 | A failed create or edit leaves nothing behind | DERIVED | events-create: "a rejected create leaves no event"; events-update: every 400 case re-reads the event | failing |
| EV11 | Member list: `200 {items, next_cursor}`, all statuses, this org only, oldest first, empty org gives `[]` | SPEC | events-read: "the org list ...", "an org with no events" | failing |
| EV12 | Member detail: `200 {event, ticket_types}` in any status | SPEC, D23 | events-read: "the detail of a draft", "... published", "D23: ... cancelled", "an event with no ticket types", "lists every ticket type" | failing |
| EV13 | Drafts are invisible outside the org: 404 on the org route for outsiders and on the public routes for everyone, the owner included | SPEC | events-read: "a draft is 404 ..." (3), "drafts and cancelled events are not in the public list" | failing |
| EV14 | Unknown or malformed ids are 404, never 400 or 500 | SPEC | events-read: "an unknown event id", "an event id that is not an id", "an unknown org id" | failing |
| EV15 | `PATCH` changes only the fields sent and returns `200 {event}` | SPEC | events-update: "PATCH with a new title", "... description", "... starts_at_local", "... ends_at_local", "... every create field", "a PATCH is saved" | failing |
| EV16 | `PATCH {}` on an event that is not cancelled is 200 and changes nothing | D22 | events-update: "D22: PATCH {}" | failing |
| EV17 | `PATCH` validates the merged result | D22 | events-update: "D22: PATCH validates the merged result" (2), "D22: a new start and end sent together"; timezones: "D22: ..." (2) | failing |
| EV18 | A published event can be edited and stays published | DERIVED | events-update: "a published event can be edited" | failing |
| EV19 | There is no route to delete an event | SPEC, D5 | events-update: "D5: there is no route to delete an event" | failing |

## Time zones

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| TZ1 | Responses carry the local times and `starts_at`, `ends_at` in UTC | SPEC | timezones: 16 conversion cases (Toronto, London, Sydney, Kolkata, Kathmandu, St John's, Chatham, Lord Howe) | failing |
| TZ2 | A local time in a spring-forward gap is 400 `invalid_local_time`, for the start, the end and on PATCH | SPEC | timezones: "spring forward: ..." (9 cases, 5 zones) | failing |
| TZ3 | The minute before and the minute after a gap are valid | DERIVED | timezones: conversion cases marked "either side of the ... gap" | failing |
| TZ4 | A local time in a fall-back overlap takes the earlier occurrence | SPEC | timezones: "fall back: ..." (6 cases, 4 zones, one with a 30 minute shift) | failing |
| TZ5 | Unknown zones are 400 `validation_error`, on create and on PATCH | SPEC | timezone-input: "an unknown zone ..." (6) | failing |
| TZ6 | Raw offsets are rejected as zones | D19 | timezone-input: "D19: the raw offset ..." (6) | failing |
| TZ7 | Alias zone names are accepted and returned as sent | D19 | timezone-input: "D19: an alias zone name" | failing |
| TZ8 | Local times: `HH:mm` or `HH:mm:ss` in, returned exactly as sent, each field in its own form, also on PATCH | D18 | timezone-input: "D18: a local time with seconds is returned exactly as sent", "D18: a local time without seconds", "D18: each local time keeps its own form", "D18: seconds that are not zero", "D18: a PATCH with seconds" | failing |
| TZ9 | A local time with an offset, an impossible date or another format is 400 `validation_error` | D18 | timezone-input: "starts_at_local that ..." (17), "D18: ends_at_local ..." (2) | failing |
| TZ10 | A PATCH of the zone alone keeps the local times and recomputes UTC; a gap that results is `invalid_local_time` | D22 | timezones: "D22: a PATCH of the zone alone", "D22: a PATCH of the zone that puts" | failing |

## Ticket types

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| TT1 | Owner or staff create a ticket type: `201 {ticket_type}` with every shape field | SPEC, D10 | ticket-types-create: "an owner creates a ticket type", "a staff member creates" | failing |
| TT2 | `max_per_order` defaults to 10 | SPEC | ticket-types-create: "max_per_order defaults to 10" | failing |
| TT3 | `price_cents` 0 to 100,000,000, `quantity` 1 to 1,000,000, `max_per_order` 1 to 1,000, integers only | SPEC | ticket-types-create: "create accepts ..." (6), "create returns 400 ..." (17); ticket-types-update: "PATCH with ... returns 400" | failing |
| TT4 | `name` is 1 to 200 characters | D16 | ticket-types-create and ticket-types-update: "D16: ..." | failing |
| TT5 | Names need not be unique in an event | D21 | ticket-types-create: "D21"; ticket-types-update: "D21" | failing |
| TT6 | Unknown fields are 400, including `remaining` and `event_id` | D2 | ticket-types-create and ticket-types-update: "D2: ..." | failing |
| TT7 | `remaining` is quantity minus sold minus held, on the member and the public detail | SPEC | ticket-types-create: "remaining equals quantity"; ticket-types-stock: "remaining ..." (4), "the public event detail shows the same remaining" | failing |
| TT8 | Lowering `quantity` below sold plus held is 409 `quantity_below_sold`; exactly sold plus held is allowed | SPEC | ticket-types-stock: "lowering quantity ..." (4), "a rejected quantity change", "quantity_below_sold with a second valid field" | failing |
| TT9 | Raising `quantity` raises `remaining` | DERIVED | ticket-types-stock: "raising quantity"; ticket-types-update: "PATCH with a new quantity" | failing |
| TT10 | `PATCH` changes only the fields sent; `{}` changes nothing | SPEC, D22 | ticket-types-update: "PATCH with a new ..." (5), "D22: PATCH {}" | failing |
| TT11 | A ticket type under the wrong event, or unknown, is 404 | SPEC | ticket-types-update: "PATCH on an unknown ticket type", "... unknown event", "a ticket type reached through another event" | failing |
| TT12 | A ticket type can be added to a published event and shows on the public detail | DERIVED | ticket-types-create: "a ticket type can be added to a published event" | failing |
| TT13 | Sales times are UTC timestamps; either can be omitted (then null) | SPEC | ticket-types-create: "sales_start and sales_end can be left out"; ticket-types-sales-window: "D3: ...", "sales_start alone or sales_end alone" | failing |
| TT14 | Sales times need a `Z` or an offset; `sales_end` must be after `sales_start`; `null` clears on PATCH | D20 | ticket-types-sales-window: "D20: ..." (8), "D22: PATCH checks a new sales_end" | failing |
| TT15 | Ordering outside the window is 409 `sales_closed`; inside it is accepted | SPEC | ticket-types-sales-window: "an order inside the sales window", "... before sales_start", "... after sales_end" | failing |
| TT16 | Without `sales_end` sales stay open until the event starts; sales always close at the start | SPEC | ticket-types-sales-window: "without sales_end", "sales close when the event starts" (2) | failing |
| TT17 | There is no route to delete a ticket type | D5 | ticket-types-create: "D5" | failing |

## Publishing and cancelling

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| PB1 | Publishing needs at least one ticket type, otherwise 409 `no_ticket_types`, and the event stays a draft | SPEC | publish: "publishing an event with no ticket types", "an event refused for no_ticket_types" | failing |
| PB2 | Publish returns `200 {event}` with status `published`; owner and staff | SPEC | publish: "publishing an event with one ticket type", "a staff member can publish", "a published event is saved" | failing |
| PB3 | Publishing twice returns 200 and changes nothing, also at the same moment | SPEC | publish: "publishing an event that is already published", "two publishes at the same moment" | failing |
| PB4 | A published event appears on the public routes | SPEC | publish: "a published event appears" | failing |
| PB5 | `status` cannot be set through PATCH, and there is no unpublish route | D2, D5 | publish: "D2: status cannot be changed", "D5: there is no unpublish route" | failing |
| CA1 | The owner cancels a draft, a published event or one that has started: `200 {event}`, status `cancelled` | SPEC | cancel: "an owner cancels a draft", "a draft with no ticket types", "an owner cancels a published event", "an event that has already started" | failing |
| CA2 | Staff cannot cancel: 403 `forbidden` | SPEC | cancel: "a staff member cannot cancel" | failing |
| CA3 | A cancelled event refuses edit, publish, cancel, new ticket types and ticket type edits with 409 `event_cancelled` | SPEC | cancel: "cancelling a cancelled event", "editing a cancelled event", "publishing a cancelled event", "adding a ticket type", "editing a ticket type"; publish: "publishing a cancelled event" | failing |
| CA4 | A cancelled event refuses a cover upload and an attendee import with 409 `event_cancelled` | D23 | cancel: "D23: uploading a cover", "D23: importing attendees" | failing |
| CA5 | Members can still read a cancelled event and its ticket types | D23 | cancel: "cancelling is saved", "D23: a cancelled event still shows its ticket types" | failing |
| CA6 | A cancelled event is 404 on the public routes | SPEC | cancel: "an owner cancels a published event"; public: "a cancelled event returns 404" | failing |
| CA7 | Two cancels at once: one 200, one 409 | DERIVED | cancel: "two cancels at the same moment" | failing |
| CA8 | Every PATCH on a cancelled event or on its ticket types is 409 `event_cancelled`, `{}` and unchanged values included | SPEC, D22 | cancel: "D22: PATCH {} on a cancelled event", "D22: PATCH {} on a ticket type of a cancelled event", "D22: a PATCH that repeats the stored values" | failing |
| CA9 | `event_cancelled` comes before every other 409: a cancelled event with no ticket types is `event_cancelled` on publish | D23 | publish: "D23: publishing a cancelled event with no ticket types" | failing |

## Public routes and pagination

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| PU1 | `GET /api/events` needs no token and lists published events only | SPEC | public: "the public list needs no token", "every event in the public list is published" | failing |
| PU2 | `?org={slug}` limits the list to one org; an unknown slug gives an empty list | SPEC | public: "?org={slug} limits", "?org with an unknown slug", "?org for an org that has only drafts" | failing |
| PU3 | `GET /api/events/{id}`: `200 {event, ticket_types}` for published events, with the same objects members see | SPEC, D10 | public: "the public detail ..." (4), "the public list item is the event object members see" | failing |
| PU4 | Draft, cancelled and unknown events are 404 on the public detail | SPEC | public: "a draft returns 404", "a cancelled event returns 404", "an unknown event returns 404" | failing |
| PU5 | Unknown query parameters are ignored | D2 | public: "D2: an unknown query parameter" | failing |
| PU6 | The public routes take no writes | D5 | public: "D5: the public routes are read-only" | failing |
| PG1 | Default limit 50, max 100, a limit over 100 is treated as 100 | SPEC | pagination: "the default limit is 50", "limit=100", "a limit of 101/1000/1000000 is treated as 100", "the unfiltered public list" | failing |
| PG2 | Items come back oldest first, and the cursors walk every item once | SPEC, D7 | pagination: "limit=1", "following next_cursor", "the page after the first 100", "the public list pages the same way" | failing |
| PG3 | A limit under 1, a decimal or a non-number is 400 | SPEC, D8 | pagination: "a limit of ... returns 400" (10, both lists) | failing |
| PG4 | A cursor the server did not issue, a changed cursor, or a cursor from another route is 400 | SPEC, D7 | pagination: "a cursor the server did not issue", "D7: a cursor that was changed", "D7: a cursor from the public list is refused by the org list" | failing |
| PG5 | A cursor is bound to its list: another org's event list, a different `?org=` filter, or a filter added or dropped, is 400 | D7 | pagination: "D7: a cursor from one org's event list", "D7: a public-list cursor is refused with a different ?org= filter", "D7: a cursor from the unfiltered public list" | failing |
| PG6 | The same cursor works with a different `limit` | D7 | pagination: "D7: a cursor can be used with a different limit" | failing |

## Tenancy and precedence

| Req | Statement | Origin | Test | Status |
|---|---|---|---|---|
| TN1 | Each of the 8 org routes: no token or a bad token is 401 `unauthenticated` | SPEC | tenancy: "<route>: no token", "<route>: a token the server never issued" | failing |
| TN2 | Each route: a non-member and the owner of another org get 404, never 403 | SPEC | tenancy: "<route>: a user who is not a member", "<route>: the owner of another org" | failing |
| TN3 | An event or ticket type cannot be reached through another org's or another event's path | SPEC | tenancy: "<route>: another org's event under the caller's own org path", "<route>: the caller's own event under another org's path", "another org's ticket type"; events-read: "an event read through another org's path" | failing |
| TN4 | Staff may do everything in this area except cancel (403); owners may do everything | SPEC | tenancy: "<route>: staff get ...", "<route>: an owner gets ..." | failing |
| TN5 | A removed member loses access with 404 | DERIVED | tenancy: "a user removed from the org" | failing |
| TN6 | Refused calls change nothing | DERIVED | tenancy: "the refused calls changed nothing"; precedence: "none of the refused requests changed anything" | failing |
| PR1 | 401 before 404, 400 and 409 | D1 | precedence: "D1: 401 before ..." (4) | failing |
| PR2 | 404 before 403, 400 and 409 | D1 | precedence: "D1: 404 before ..." (8); ticket-types-update: "D1: a wrong event in the path"; pagination: "D1: a bad limit" | failing |
| PR3 | 403 before 409 | D1 | precedence: "D1: 403 before 409"; cancel: "D1: a staff member cancelling a cancelled event" | failing |
| PR4 | 400 before 409 | D1 | precedence: "D1: 400 before 409" (2), "D1: 400 invalid_local_time before 409"; cancel: "D1: an invalid edit"; ticket-types-stock: "D1: an out-of-range quantity" | failing |
| PR5 | Every error body is `{error: {code, message}}` as JSON | SPEC | precedence: "every error in this area has the body" | failing |

## Not tested here, and why

| Requirement | Why |
|---|---|
| D20: the window is inclusive at `sales_start` and exclusive at the end | Needs a request at an exact instant; no sleeps are allowed |
| Sales closing at the moment a future event starts | Same; started events are covered with events created in the past (D17) |
| Effects of cancelling on orders, refunds, the ledger, the waitlist and webhooks | Covered by the refunds test writer |
| `cover_url` after an upload, the cover route | Covered by the door test writer |
| Expired and logged-out tokens, JSON bodies over 1 MB, a missing `Content-Type` | Covered by the identity and platform tests |
| p95 latency of the public list and detail | Covered by the load pass |
| D34: a quantity increase serves the waitlist first | Covered by the refunds test writer |

## ASSUMED: spec and decisions are both silent, nothing is asserted

| Id | Open point | What the tests do |
|---|---|---|
| A1 | A title or ticket type name made only of spaces | No test |
| A2 | `description: null` on create or PATCH; `max_per_order: null` or a `null` sales time on create | No test |
| A5 | Which 400 code wins when a body has a gap time and another invalid field | No test; each gap test sends an otherwise valid body |
| A6 | Zone names in the wrong case (`america/toronto`) and abbreviations such as `EST` | No test |
| A7 | The order of `ticket_types` in an event detail | Compared as sets, or with a single ticket type |
| A8 | Whether items of the event lists carry their ticket types | Only the event shape fields are checked |
| A9 | A `sales_end` after the event start, or a window that is already over when it is set | No test on acceptance; ordering then returns `sales_closed` |
| A10 | Fractions of a second in a sales time: cut or rounded | Only the output format is checked |
| A12 | `?limit=` or `?org=` with an empty value; the case of the slug in `?org=` | No test |
| A13 | An invalid token on a public route: 401 or ignored | No test; public routes are called with no token or a valid one |
| A14 | A body sent to publish or cancel | No test |
| A15 | `next_cursor` when a page ends exactly at the end of the list: null, or a cursor to an empty page | The walking tests accept both; pages that end short must have `next_cursor: null` |
| A16 | Lowering `max_per_order` or changing a price when orders already exist | No test here |
