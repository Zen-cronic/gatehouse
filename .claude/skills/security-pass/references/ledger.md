# Ledger checklist

Load this whenever the app keeps money itself: wallets, balances, transfers between accounts, holds and captures, refunds, currency conversion, or a ledger of entries. `payments.md` covers a payment provider (charges, webhooks, provider keys); this file covers the money your own database moves. Walk every item. Each one says what to look for and how to prove it. No test or probe means a finding.

The two items marked **found in practice** are bugs that passed several hundred tests, hidden tests included, and were caught only by a short fresh-context review. Check those two by hand.

## Money values

- **Integers in minor units, end to end.** `BIGINT` (or an exact decimal) in the database, an integer in the code, an integer in JSON. Never a float, not even in a test helper. Know what your database driver returns for a big integer (node-postgres returns `BIGINT` as a string) and convert it explicitly in one place.
- **Serialize big integers without rewriting the JSON text.** *Found in practice.* A serializer that writes each big integer as a placeholder string (`"__bigint__42__"`) and then turns the placeholders back into numbers with a regex over the whole output also rewrites user text that looks like a placeholder: a memo of `__bigint__42__` came back as the number 42, and a memo that opened a placeholder without closing it produced invalid JSON. Where that JSON is stored (an idempotency replay, an append-only history), one 1-cent transfer broke another user's history for good. Convert big integers to numbers or strings field by field before serializing (a replacer function, or a typed response mapper). Test: a memo or description field containing the placeholder text, a lone quote and a backslash, round-tripped through every route that echoes it, and through the replay of a stored response.
- **Amount validation:** a JSON integer inside stated bounds. Reject `0`, negatives, `10.5`, `"100"`, `null`, `true`, `[]`, `1e20`, `1e309`. JSON parsing cannot tell `10.0` from `10`: decide whether it is accepted and write the decision down.
- **Balances beyond 32 bits are returned exactly.** Test: deposit the maximum amount 25 times and read the balance back.

## Balances and locking

- **No negative balance.** A guarded update (`UPDATE ... SET balance = balance - $1 WHERE id = $2 AND balance >= $1`) or a row lock, inside one transaction, plus a database `CHECK (balance >= 0)` as the backstop (`CHECK (balance - held >= 0)` when there are holds).
- **Locks in a fixed order.** Lock accounts sorted by id, and a hold row before its accounts, so two transfers in opposite directions cannot deadlock. Test: 200 concurrent transfers each way between the same two accounts; every request ends with a defined status and the totals add up.
- **Exact totals under concurrency.** Test: N concurrent transfers from one balance that can cover only some of them; exactly the affordable number succeed, the rest get the insufficient-funds error, and the final balance is exact.

## Double entry

- Every transaction writes entries that sum to zero per currency.
- Ledger rows are append-only: a trigger that rejects `UPDATE` and `DELETE`, or no grant for them. A correction is a new entry.
- A verify route or script: totals are zero per currency, and each account balance equals the sum of its entries. Run it after the load test.

## Idempotency

- The key is scoped per user.
- A fingerprint of the method, the path and the canonical body (sorted keys) is stored with the key. The same key with a different request is a 409.
- The key is claimed inside the same transaction as the money movement, so a crash between them cannot move money twice or lose the claim.
- A repeat replays the stored status and body, with a header that says it is a replay.
- Decide whether failed requests are stored, and write it down.
- Test: 30 identical requests at once move money once and all return the same body.

## Ownership and errors

- The actor comes from the token only, never from the body.
- Every route that names an account checks ownership in SQL (`WHERE id = $1 AND owner_id = $2`). Another user's object is a 404, not a 403, so the response does not reveal that it exists. Admin routes return 403 to everyone else.
- Implement the spec's error order literally. Where it is silent, write your order down (a state error needs the object found first; validation usually comes before lookups).

## Currency conversion and rounding

- Rates as exact decimals or integer fractions parsed from strings, never floats.
- Convert between major and minor units with each currency's exponent (JPY has 0, most have 2, some have 3).
- Apply the stated rounding. Half to even and half up differ at exactly .5: test the half-way cases by hand.
- Reject a conversion whose result rounds to 0.

## State machines (holds, captures, refunds)

- List every disallowed transition (capture after release, release after capture, double capture, refund above the captured amount) and test each one twice.
- Races between two transitions have exactly one winner: lock the row and check its status in the same transaction. Test: capture and release at the same moment, many times.
- Freezes and limits apply on every money path (deposit, send, receive, hold, capture), at a stated place in the error order.

## Authentication throttling

- **Never lock an account on the email alone.** *Found in practice.* A failed-login limit keyed on the email and checked before the password lets anyone lock any user out, including a published default admin, by sending a few bad passwords for that email. It was introduced by a fix for a missing rate limit, because the fix was briefed as a design ("per email, never per IP") instead of a finding. Key the limit on the account plus the client address, so the owner logging in from elsewhere still gets in. Test: after the limit is hit from one address, a correct password from another address still works.
- Cap the limiter's memory: limit the email length at login and evict old keys, so unknown emails cannot grow it without bound.
- Do not trust `X-Forwarded-For` unless the app sits behind a known proxy that sets it.
- Re-review any fix to authentication or throttling code: the fix is where this bug came from.

## Containers and logs

- The database port is not published in the compose file; every compose variable has a default.
- Scan every image in the compose file, the database image included (see `tools.md`).
- App logs carry no tokens, passwords or request bodies.
