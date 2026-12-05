# Security pass: promo codes (Addendum B, section 1)

Date: 2026-12-05. Black-box over HTTP against http://localhost:8192 (ORDER_HOLD_SECONDS=3), measured against SPEC.md only (Addendum B section 1, Addendum A team rules, the runtime contract). No source, migrations or decision records were read. Section 2 (fees and tax, the order money fields) is not deployed on this stack, so discount amounts are not observable.

Scope of the security-pass skill used: the black-box authorization, input-validation and ledger-style count checks. The repo-wide scanners (gitleaks, semgrep, npm audit, trivy) were not re-run, by instruction.

## Result

| Scenario | Script | PASS | FAIL | NOT OBSERVABLE | Verdict |
|---|---|---|---|---|---|
| S-P1 cross-event and cross-org codes | security/promo-authz.mjs | 35 | 0 | 0 | PASS |
| S-P2 team rules on the promo routes | security/promo-authz.mjs | 34 | 0 | 0 | PASS |
| S-P3 guessing codes (sameness, timing, nothing held) | security/promo-guess.mjs | 17 | 0 | 0 | PASS |
| S-P4 mass assignment on POST and PATCH | security/promo-mass-assign.mjs | 31 | 0 | 0 | PASS |
| S-P5 discount bounds, totals never negative | security/promo-input.mjs | 19 | 0 | 3 | PARTIAL: input bounds and totals PASS; discount amounts NOT OBSERVABLE |
| S-P6 redemption count races | security/promo-count-races.mjs | 34 | 0 | 0 | PASS |
| S-P7 callers, code strings, cursors | security/promo-input.mjs | 56 | 0 | 0 | PASS |
| Total | | 226 | 0 | 3 | |

No finding of severity critical, high, medium or low. Observations below are informational.

## Findings

None failed. The three NOT OBSERVABLE checks:

| Check | Spec sentence | Observed | Expected once section 2 is deployed |
|---|---|---|---|
| percent 100 on a mixed order (1500 + 4000) | "A promo discount per ticket is floor(price_cents × discount_value / 100) for percent, and min(discount_value, price_cents) for amount." | 201, total_cents 5500, no subtotal/discount fields | total 0 (order created as paid) |
| amount 2^31 on the same order | same | 201, total_cents 5500 | total 0, never negative |
| 50 % code limited to ticket type 2, mixed order | "It only applies to tickets of eligible ticket types." | 201, total_cents 5500 | total 3500 |

Reproduce: `node security/promo-input.mjs` (the S-P5 section). The checks already branch on the presence of subtotal_cents/discount_cents/fees_cents and will turn into PASS/FAIL once those fields appear.

## Informational observations (no spec rule broken)

1. No throttle on promo-code guessing. One buyer sent 366 refused orders with codes in under 5 s without a 429. The spec sets no limit here ("More than 10 failed logins..." covers login only), so this is not a failure; with 4 to 32 character codes, short human-chosen codes are guessable by volume. Suggest a per-user limit on invalid_promo_code if the product wants one. Reproduce: `node security/promo-guess.mjs 60`.
2. Timing: medians over 60 interleaved requests per case, last run: unknown 6.93 ms, inactive 6.70, future 7.10, past 7.51, not_applicable 7.29, malformed 6.88. Spread 0.81 ms, under the 1 ms threshold (max of 1 ms and 15 % of the smallest median); the p10 values are within 0.25 ms of each other. An earlier run gave a spread of 0.18 ms. No usable oracle at this sample size; the threshold is close enough that a much larger sample could still separate cases by a fraction of a millisecond.
3. A malformed code ("a!") answers exactly like the four invalid cases (400 invalid_promo_code, same message), which is stricter than needed.
4. `promo_code: null` on an order answers 400 validation_error ("promo_code must be a string"); the spec does not say whether null means "no code".
5. discount_value for amount is accepted up to Number.MAX_SAFE_INTEGER; 2^53+2 and 1e20 are refused with 400. The spec gives no upper bound, and the discount is capped at the price by the section 2 formula.
6. PATCH with `ends_at` in the past (no starts_at) answers 200 (it disables the code by time); PATCH `{}` answers 200 and changes nothing.
7. Once section 2 lands, a percent-100 code makes the order free, and free orders are "created directly as paid" with no card. That is the spec's intent; max_redemptions and one-per-user are then the only guards, and both held under burst (S-P6 f).

## What each scenario covered

- S-P1: org A codes on org A's other event and on org B's event, and the reverse: 400 invalid_promo_code, nothing held, nothing counted. 22 path probes (owner A, staff A, owner B, a non-member) mixing org ids, event ids and promo ids across orgs and across events of one org: all 404 not_found, and a bad body on a foreign path is 404 before 400. ticket_type_ids naming another org's or another event's ticket type: 400. No promo changed or landed afterwards.
- S-P2: staff member and lead of team Music on an event of team Sports: 404 on list, create and patch, also with bad bodies (404 before 400) and with the Sports promo id under a Music event path. The same users on the Music event and on a no-team event: 200/201/200. Staff in no team and the owner: allowed on Sports, and a bad body gives them 400.
- S-P3: the four invalid cases plus malformed compared on status, error code, message, body shape and length, and every response header except date/content-length/request id: identical. Remaining stock, redemptions of each refused code and the buyer's order list unchanged after 366 refused requests; the valid code in lower case still works afterwards.
- S-P4: POST with redemptions, id, event_id (another org's event), created_at, org_id, used/uses/redemption_count, Redemptions, REDEMPTIONS, nested promo_code{...}, and a raw `__proto__` key: all 400 "X is not a known field". PATCH with each non-editable field, cased variants of editable fields, nested objects, valid+forbidden mixes, `__proto__`, string booleans, max_redemptions 0 and -1, an array body: all 400 and the stored code is byte-for-byte unchanged (no partial apply).
- S-P5: percent 0, 101, -5, 12.5, "50", 1e300; amount 0, -1, 2^53+2, 1e20; unknown discount_type; missing or null discount_value: all 400. Percent 100 and amount 2^31 accepted (201). Orders using them: 201, total_cents a non-negative integer.
- S-P6: (a) 25 concurrent cancels of one order: one 200, count 0. (b) 12 orders cancelled 3 times each at expires_at while the list is read: count never below 0, ends 0, code reusable. (c) 25 concurrent replays of one key: one order, count 1; later replay counts nothing; same key without the code is 409 idempotency_conflict; replays after cancel keep count 0. (d) pay and cancel twice each, at once, on 20 orders: each ends paid xor cancelled and count equals paid count (6 paid in the last run). (e) 6 paid orders, 12 concurrent refunds (6 duplicated, one partial): exactly 6 succeed, count unchanged, buyers of refunded and partially refunded orders get 409 promo_code_already_used, cancel of a refunded order 409. (f) 25 buyers at once on max_redemptions 3: exactly 3 orders, rest 409 promo_code_exhausted; one user with 15 keys at once: one order, rest promo_code_already_used; lowering max below used 409 max_redemptions_below_used; one cancel racing 4 new orders frees at most one slot, count never above 3. (g) expired orders hit with late pay, cancel and reads: count 0, all expired.
- S-P7: no token and malformed token on all three routes: 401; non-member: 404; no token on an unknown org: 401 before 404; order with a code and no token: 401. Codes on create: 3 and 33 chars, underscore, %, spaces, É, quote, NUL, number, array, `{$ne:null}`, null, 100 KB: 400 in under 1 s; 4 and 32 chars: 201, returned upper case; same code in another case on the same event: 409 promo_code_taken; same code on another event: 201. Codes on orders: lower case matches; LIKE wildcards % and _, regex `.*`, SQL quote, trailing space, full-width letters, dotless i, Kelvin sign, dotted capital I, number, object, array, boolean, empty, 100 KB: all 400 (wildcards as invalid_promo_code), no 5xx. Cursors: org A's cursor used by org B's owner on their own event: 400; on another org's event: no org A items; by a non-member: 404; garbage and SQL cursors: 400; limit=0: 400; limit=100000 capped; a limit=2 walk returns each code once.

## Commands run and output tails

All from the promo builder's worktree, BASE_URL defaulting to http://localhost:8192, final run of each, exit code 0 for all.

```
node security/promo-authz.mjs
S-P1 cross-event and cross-org: PASS 35, FAIL 0, NOT OBSERVABLE 0
S-P2 team rules: PASS 34, FAIL 0, NOT OBSERVABLE 0
TOTAL: 69 checks, 0 FAIL

node security/promo-guess.mjs        (60 rounds per case)
  unknown         n=60 median=6.93ms p10=5.03 p90=12.08
  inactive        n=60 median=6.70ms p10=5.23 p90=11.44
  future          n=60 median=7.10ms p10=5.22 p90=11.36
  past            n=60 median=7.51ms p10=5.16 p90=14.01
  not_applicable  n=60 median=7.29ms p10=5.25 p90=14.26
  malformed       n=60 median=6.88ms p10=5.06 p90=11.55
PASS  median spread across the five refusals 0.81 ms is under 1.00 ms
S-P3 guessing codes: PASS 17, FAIL 0, NOT OBSERVABLE 0

node security/promo-mass-assign.mjs
S-P4 mass assignment: PASS 31, FAIL 0, NOT OBSERVABLE 0

node security/promo-count-races.mjs  (about 30 s, waits for expiry)
  d) paid 6, cancelled 14
S-P6 redemption count races: PASS 34, FAIL 0, NOT OBSERVABLE 0

node security/promo-input.mjs
NOT OBSERVABLE  percent 100: discount amount (want total 0)  [order has no subtotal/discount fields; total_cents 5500 (undiscounted 5500)]
NOT OBSERVABLE  amount > price: discount amount (want total 0)  [...]
NOT OBSERVABLE  type-2-only 50%: discount amount (want total 3500)  [...]
S-P5 discount bounds and totals: PASS 19, FAIL 0, NOT OBSERVABLE 3
S-P7 callers, code strings, cursors: PASS 56, FAIL 0, NOT OBSERVABLE 0
```

Two script bugs were fixed during the pass, not product bugs: the first refund check in promo-count-races.mjs assumed 6 orders won the pay-versus-cancel race (it depends on timing; the refund part now uses its own 6 paid orders), and two mislabelled Unicode probes in promo-input.mjs were replaced by explicit dotless-i, Kelvin-sign and dotted-I checks.

## Not tested, and why

- Discount amounts, fees untouched by discounts, and totals with tax: section 2 is not deployed (no subtotal_cents, discount_cents, fees_cents, tax_cents). total_cents equals the undiscounted price for every promo order, so no discount is applied yet at all.
- Waitlist promotions never using promo codes: needs a sold-out ticket type and a waitlist promotion flow; not done in the time box.
- Event cancellation with pending promo orders (does the count drop when pending orders are cancelled by an event cancel): not run.
- Promo code changes by a member removed from the org or moved between teams mid-request (time-of-check races on authorization): not run.
- Timing with a much larger sample (thousands per case) or from a remote network: only 60 per case locally.
- Repo-wide scanners (gitleaks, semgrep, npm audit, trivy): out of scope by instruction.

## Files

- security/promo-env.mjs, security/promo-lib.mjs (shared reporter, re-exports tests/helpers)
- security/promo-authz.mjs (S-P1, S-P2)
- security/promo-guess.mjs (S-P3; optional argument: rounds per case)
- security/promo-mass-assign.mjs (S-P4)
- security/promo-count-races.mjs (S-P6)
- security/promo-input.mjs (S-P5, S-P7)

## Updated 2026-12-05 14:23: S-P5 with fees and tax deployed

Rerun by the promo builder after the rebase on fees and tax and the discount wiring (`5214824`): `node security/promo-input.mjs` reports S-P5 PASS 22, FAIL 0, NOT OBSERVABLE 0 and S-P7 PASS 56. The three checks that waited now pass: percent 100 on a mixed order gives total 0 and a paid order, an amount above the price stops at the price, and a code limited to one ticket type discounts only that one. Total for the pass: 229 of 229.

Rulings on the observations: no limit on wrong codes per buyer is kept (PR23 in `docs/decisions/promo.md`); `promo_code: null` is 400 (PR10); no upper bound on an amount code (PR4); `PATCH {}` is 200 (PR7).
