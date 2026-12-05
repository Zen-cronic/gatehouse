# Black-box contract suite written by a second tool

`contract.mjs` was written by the Codex CLI from `SPEC.md` alone (no access to the source or the tests), as an independent acceptance suite: every route in the spec's route tables, documented fields and formats, error codes and statuses, the order of 401, 404, 403, 400 and 409, pagination, idempotency, CSV formats and the defaults when the addenda's features are unused. `questions.md` lists the readings Codex found ambiguous.

Run against the integration stack at `98d2a6f` (the last application commit):

| Run | Checks | Pass | Fail |
|---|---|---|---|
| 1 | 165 | 157 | 8 |
| 2 | 165 | 165 | 0 |

The 8 failures in run 1 were the script's own webhook fixture: it registered the API's localhost address as the callback, which the API refuses by design (callback addresses must not be private, loopback or reserved). Run 2 set `WEBHOOK_RECEIVER_URL` to a public address; nothing else changed.

To run: `WEBHOOK_RECEIVER_URL=https://1.1.1.1/hook BASE_URL=http://localhost:8080 node reports/contract/codex-blackbox/contract.mjs`
