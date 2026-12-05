#!/usr/bin/env bash
# Review a range of commits with a second model family through the Codex CLI.
#
#   harness/scripts/review.sh <base> [<head>]   review base..head (head defaults to HEAD)
#   harness/scripts/review.sh --full            review the whole tree at HEAD
#
# The reviewer runs in a read-only sandbox with no view of the conversation that produced
# the change. It follows .claude/agents/reviewer.md, reads the spec and the decisions
# file, and adds the project's own risk list from harness/review-focus.md when that file
# exists. The report goes to <git common dir>/gate/reviews/<head>.md and one row is added
# to <git common dir>/gate/reviews/log.tsv. The script prints the report path when done.
#
# Environment: REVIEW_MODEL (default gpt-6.2-astra), REVIEW_EFFORT (default xhigh).
# See harness/workflows/review-after-change.md for when to run it and what to do next.

set -euo pipefail

case "${1:-}" in
  -h|--help|"") sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
esac
command -v codex >/dev/null || { echo "review: the codex CLI is not installed" >&2; exit 2; }

top="$(git rev-parse --show-toplevel)"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
model="${REVIEW_MODEL:-gpt-6.2-astra}"
effort="${REVIEW_EFFORT:-xhigh}"
out="$common/gate/reviews"
mkdir -p "$out"

if [ "$1" = "--full" ]; then
  head="$(git rev-parse --short HEAD)"
  label="full-$head"
  scope="Review the whole application at commit $head: every file under src/ and migrations/, the Dockerfile and the compose file."
else
  base="$(git rev-parse --short "$1")"
  head="$(git rev-parse --short "${2:-HEAD}")"
  label="$base-$head"
  scope="Review the change from $base to $head. Run 'git log --oneline $base..$head' and 'git diff $base..$head' (leave out tests/ and docs/ unless they matter to a finding), then read the surrounding code of every changed function and its callers."
fi

focus=""
[ -f "$top/harness/review-focus.md" ] && focus="$(cat "$top/harness/review-focus.md")"

brief="You are an independent code reviewer. You did not write this code and have not seen the conversation that produced it. Read-only: never edit, commit or push.

Follow the review instructions in .claude/agents/reviewer.md (what to look for, how to work, the output format). Read the spec first (SPEC.md when present) and the decisions file (DECISIONS.md when present): a call recorded there is intended, but say so when one contradicts the spec.

$scope

Report each finding with its severity, file and line, what is wrong, a concrete sequence of requests or inputs that shows it, and the smallest constraint a fix must meet (not a design). Put anything you could not show under questions. Do not report style.

$focus"

report="$out/$label.md"
status=ok
codex exec -m "$model" -c "model_reasoning_effort=\"$effort\"" -s read-only -C "$top" -o "$report" "$brief" >"$out/$label.log" 2>&1 || status=failed
[ -s "$report" ] || status=failed
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(date '+%H:%M')" "$label" "$model" "$effort" "$status" "$report" >> "$out/log.tsv"
echo "$report ($status)"
[ "$status" = ok ]
