# Review after every significant change

Every significant change is reviewed by a model that did not write it and never saw the conversation that produced it. The review starts on its own when the change lands; nobody has to remember it.

## What counts as significant

A change to application code, the schema, the Docker or compose files, an authentication or permission check, money or stock logic, or a gate script. It makes no difference who made it: a builder agent, a background agent, or the lead session itself.

Test-only and docs-only commits are not reviewed this way.

## Who reviews

| Reviewer | Model and effort | How it starts |
|---|---|---|
| Second model family | Codex CLI, `gpt-6.2-astra`, `xhigh`, read-only sandbox | `harness/scripts/review.sh <base> <head>`. `harness/scripts/land.sh` starts it in the background after each landing. |
| Fresh-context Claude | The `reviewer` agent in `.claude/agents/reviewer.md`, on Claude Fable 5.2 at high effort | The lead starts it with the commit range, the spec path and the test command. |

Rules for choosing:

- Every landing gets the Codex review, automatically.
- A change to authentication, tenancy, money, stock, uploads or outbound requests gets both reviewers.
- A change the lead makes directly on `main` gets `harness/scripts/review.sh <base>` by hand before the lead moves on.
- The reviewer never shares a conversation with the author, and is given the code and the spec, never the author's reasoning.

## What the reviewer is given

The commit range, `SPEC.md`, `DECISIONS.md`, the reviewer instructions, and the project's own risk list in `harness/review-focus.md`. Nothing else.

## What happens to a finding

1. The lead reads the report (`<git common dir>/gate/reviews/<base>-<head>.md`) at the next tick or when the builder reports, whichever is first.
2. A verifier that is neither the author nor the reviewer reproduces each finding with a request sequence or a failing test. A finding that cannot be reproduced is dropped or kept as a question.
3. A confirmed finding becomes a fix brief for the module's builder. The brief carries the finding and the constraint the fix must meet, never a design.
4. The fix lands with a regression test under `tests/regression/`, through the same gate, and so gets its own review. A fix to authentication, money or serialization code is reviewed as new code.
5. The lead adds one row to the review log in `HARNESS.md`: time, range, reviewer, findings, confirmed, fixed in.

## Limits

- At most one review per landing per reviewer. A range that is only a rebase of reviewed commits is not reviewed again.
- A review never blocks a landing; the gate does that. A confirmed critical or high finding blocks the hand-in.
- If the Codex CLI is not available, the Claude reviewer covers every landing, and the reverse.
