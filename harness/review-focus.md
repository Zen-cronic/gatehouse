# Review focus for this project

Look for these first; they are what the graders attack and what costs the most.

1. **Tenancy and roles.** A caller reading or changing another organization's data, or acting above their role. Cross-tenant access must be a 404, and the check order is 401, 404, 403, 400, 409. Every route goes through the helpers in `src/http/route.ts`; a route that queries by an id without scoping it to the org or the buyer is a finding.
2. **The spec's contract.** A status code, error code or response shape that differs from `SPEC.md` or from the "Shapes" list in `DECISIONS.md`.
3. **Races.** Overselling, a second charge or a second set of tickets for one order, a ticket refunded or checked in twice, a ledger summary that can drift from the orders, a hold that can be paid after it expired, the last owner being removed by two requests at once.
4. **Money.** Integer cents end to end, no floating point, sums that cannot overflow or lose digits on the way to JSON, an append-only ledger.
5. **Input that causes a 500 or a crash:** bad JSON, wrong types, huge strings, invalid ids, invalid UTF-8.
6. **Secrets and private data** in logs, responses, webhook payloads or the CSV export: tokens, password hashes, card numbers, webhook secrets, ticket codes.
7. **Outbound requests and files**, where the change touches them: webhook URLs that reach loopback, private, link-local or metadata addresses (including after DNS changes or a redirect), uploads identified by anything other than their bytes, CSV cells that a spreadsheet would run as a formula.
