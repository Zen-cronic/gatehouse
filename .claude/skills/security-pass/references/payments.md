# Payments checklist

Load this whenever a change touches payments: checkout, charges, captures, refunds, saved payment methods, payouts, subscription billing, a payment provider's webhooks, or its keys. Walk every item. Each one has a one-line why, what to look for in the code, and a test idea. No test means a finding.

The end-to-end part of each test runs through the `e2e-browser` skill: its scripted Playwright layer and its `flow-checker` agent, against the provider's sandbox only. Provider facts below were checked on 2026-11-29 against the linked docs.

## 1. The amount and currency come from the server, never the client

**Why:** a client can edit any request, so a price the browser sends is a price the buyer picks.

**Look for:** the charge, PaymentIntent, Checkout Session or PayPal order is built on the server from the server's cart, a price id or a database row. No `amount`, `price`, `currency` or `total` field from the request body, query string or a hidden form field reaches the provider call. Discounts and shipping are computed on the server too.

**Test idea:**
- API test: send the create-checkout request with `amount: 1` and a different `currency` in the body (and a tampered line price). Expect the charge at the server's price in the server's currency, or a 400 or 422. Never a charge for 1.
- End to end (`e2e-browser`): in the Playwright spec, use `page.route()` to rewrite the amount in the checkout request before it leaves the browser, finish the payment, then run `reconcile.mjs`. The record must show the server's amount, and the receipt must match it.

## 2. Every charge carries an idempotency key

**Why:** networks retry and people double-click. Without a key the provider sees two charges and takes the money twice.

**Look for:** every call that creates or moves money (create a PaymentIntent or charge, capture, refund, create a PayPal order with a payment source, capture an order) sends a key. The key comes from a stable id for that one intent, such as the order id plus the attempt number, stored before the call. A fresh random value per HTTP retry defeats the point. Keys stay inside the provider's limit: hash long inputs rather than joining them.

- Stripe: header `Idempotency-Key`, up to 255 characters, on POST requests. Stripe compares the parameters of a repeat with the original and errors when they differ. Keys can be pruned once they are at least 24 hours old (https://docs.stripe.com/api/idempotent_requests).
- PayPal: header `PayPal-Request-Id`. The Orders v2 spec allows up to 10,000 characters, stores keys for 6 hours (up to 72 on request) and makes the header mandatory for single-step create-order calls that carry a payment source (https://github.com/paypal/paypal-rest-api-specifications/blob/main/openapi/checkout_orders_v2.json). Not every PayPal API supports it, so check each API's reference (https://developer.paypal.com/api/rest/reference/idempotency/).
- A UUID (36 characters) fits both.

**Test idea:**
- Unit test: the key builder gives the same key for the same order and attempt, a new key for a new attempt, and never more characters than the strictest provider limit in use, even for the longest ids.
- API test: send the same pay request twice at once (`Promise.all`). Expect one charge in the sandbox and one paid order row.
- End to end (`e2e-browser`): double-click the pay button (`dblclick()`) in the Playwright spec, then reconcile. Exactly one paid payment for the order.

## 3. Webhooks are verified on the raw body, and an event counts as handled only after its effect is saved

**Why:** anyone can POST to a webhook URL, and providers retry and repeat events. A handler that trusts unsigned events or marks an event done before saving its effect either takes forged events or drops real ones.

**Look for:**
- The route reads the **raw** request body and verifies the signature with the provider's library before parsing. Stripe: "Stripe requires the raw body of the request to perform signature verification", and any change to the body, such as a framework parsing JSON first, makes it fail. Its libraries allow 5 minutes between the signed timestamp and now by default (https://docs.stripe.com/webhooks). PayPal: verify with the verify-webhook-signature API using the `PAYPAL-TRANSMISSION-ID`, `PAYPAL-TRANSMISSION-SIG`, `PAYPAL-CERT-URL`, `PAYPAL-AUTH-ALGO` and `PAYPAL-TRANSMISSION-TIME` headers, or verify it yourself with a CRC32 of the original raw body, never a re-serialized one (https://developer.paypal.com/api/rest/webhooks/rest/).
- A bad signature returns 400 and changes nothing.
- Durable before 2xx: the handler stores the event (its id and payload) and only then returns 2xx. Stripe asks for a fast 2xx before any slow work, so the slow work runs from the stored event.
- Handled only with its effect: the event is marked handled in the same database transaction that saves its effect (order paid, refund recorded). A repeat or a retry finds it handled and does nothing. Stripe can send the same event more than once, and sometimes two Event objects for one change, so dedupe on the event id and also on the object id plus the event type. Stripe retries for up to three days in live mode, and three times over a few hours in a sandbox. PayPal retries up to 25 times over 3 days.

**Test idea:**
- API test: post a payload with a wrong signature. Expect 400 and no change. Post one with a valid signature but a body changed by one byte. Expect 400.
- API test: post the same signed event twice. Expect one effect. Make the effect step throw after the event is stored, then deliver it again. Expect the effect exactly once.
- Sandbox: trigger real events from the provider (for Stripe, the Stripe CLI's `stripe listen` and `stripe trigger`) against a local endpoint, and check the app's records with `reconcile.mjs --fetch app`.

## 4. Declined captures and refunds roll state back cleanly

**Why:** a half-written order after a failure (marked paid, stock held, receipt sent) is a support ticket at best and free goods at worst.

**Look for:** order state changes only on a confirmed result from the provider, read from its response or a verified webhook. On a decline the order stays unpaid, held stock is released, no receipt goes out, and the user can try again with the cart intact. A capture that fails after an authorization voids or releases it. A refund that fails later (asynchronously) moves the order back from refunded to a clear refund-failed state, and nothing else (stock, credits, emails) assumes it went through.

**Test idea:**
- End to end (`e2e-browser`), decline then recovery: Stripe `4000 0000 0000 0002` or PayPal with the name `CCREJECT-REFUSED`. The screen shows the decline, no receipt, the cart kept, and the record shows the order unpaid. Then pay with the success card: exactly one paid payment.
- Refund failure: Stripe `4000 0000 0000 5126` succeeds as a charge, its refund starts as `succeeded` and turns `failed` with a `refund.failed` event a few minutes later. The app must end in refund-failed, not refunded. Reconcile the refund state.
- Unit test: each failure branch of the payment service leaves the order, stock and outbox as they were before the attempt.

Cards and triggers: `skills/e2e-browser/references/sandbox-cards.md`.

## 5. The server issues login sessions, so a client cannot make one up

**Why:** if a client can set its own user id or sign its own token, it can buy as someone else, use someone else's saved card, or send a refund to itself.

**Look for:** session ids and tokens are created on the server after authentication, signed or stored with a server-only secret, and sent in an `HttpOnly`, `Secure`, `SameSite` cookie or a server-issued token. Token checks pin the algorithm and reject unsigned tokens (`alg: none`) and tokens signed with the wrong key. The customer, the saved payment method and the order owner are taken from the server session, never from a `userId` or `customerId` in the body, query or local storage.

**Test idea:**
- API test: call checkout with a made-up session cookie, an unsigned token and a token signed with another key. Expect 401 each time.
- API test: logged in as user A, send user B's `customerId`, saved payment method id or order id. Expect 403 or 404, never a charge on B's card or a refund to B's order.
- End to end (`e2e-browser`): with two sandbox test users, set user B's id in local storage while logged in as A and reload checkout. The saved cards shown must still be A's.

## 6. No secrets or card data reach the logs

**Why:** logs are copied to more places, with weaker access, than the database. A key in a log is a leaked key, and card data in a log puts every system that stores logs in scope for card-data rules.

**Look for:** payment routes and webhook handlers never log full request bodies, raw webhook payloads, `Authorization` or signature headers, provider secret keys, card numbers or CVCs. Card entry uses the provider's hosted fields (Stripe Elements or Checkout, PayPal card fields), so raw card data never reaches the app's server. The logger redacts known fields, and error reporters (Sentry and the like) scrub request bodies and headers.

**Test idea:**
- Run the sandbox flow with canary values: a sandbox secret in its variable and a known test card. Then search the app's logs, the error reporter's captured events and `e2e-artifacts/` for the canary, the card number's digits, `Authorization:` and `Stripe-Signature`. Any hit is a finding.
- `gitleaks dir --redact -v <log folder>` on the captured logs.
- Unit test: the logger's redaction drops each sensitive field name and any value that looks like a key or a 13 to 19 digit card number.

## When a new failure mode turns up

Payments bugs repeat across projects, so each new one should make this list stronger. Follow the lesson ladder in `AGENTS.md` (the hard rule that starts "When a fix lands") and in `skills/attempts-log/SKILL.md`:

1. **In the project first.** Record it in the project's own memory: an `ATTEMPTS.md` block with a stable key (for example `payments-double-refund`), the failing check, and what fixed it. Keep the lesson in the strongest cheap form: a regression test first (often an `e2e-browser` path or a webhook test), then a lint, hook or CI rule, then a hard rule. Write the rung on the block's `Lesson kept as:` line.
2. **Promote it here** when it could happen in any payments build, not only in that project's code. Add one item in the same shape: a title that says what must be true, a one-line why, what to look for, and a concrete test idea, provider-neutral with provider notes. Name no project, client or person. Check any provider fact against its docs and give the link and the date. Run `scripts/check-clean.sh --history` before the commit.
3. **Climb further when a tool can catch it.** A pattern a scanner can see belongs in the hooks' secret patterns, a semgrep rule or CI, not only in this list. A path a browser can walk belongs in the `e2e-browser` worked example.

When the same payments key shows up in two projects' attempts logs, that is the signal to promote it.
