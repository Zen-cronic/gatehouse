#!/usr/bin/env bash
# Land a builder's branch on main, or record main's own test results.
#
#   harness/scripts/land.sh              from a worktree on a build branch: test, then land
#   harness/scripts/land.sh --check      from a worktree: rebase, build, test and report only
#   harness/scripts/land.sh --baseline   from the main checkout: test main and record what is green
#   harness/scripts/land.sh --force      as the first form, without the regression check (lead only)
#
# Landing steps: rebase on main, rebuild this checkout's Docker stack, run every test
# file on its own, run the hold-expiry and webhook-delivery files against the same stack
# restarted with a short hold and an allowed webhook host, refuse if a test file that was
# green on main (same content) is now red, then fast-forward main under a lock, push,
# rebuild the integration stack, add a row to the landing log and start the review of
# what landed (harness/scripts/review.sh).
#
# State lives in <git common dir>/gate/: green.txt (content hash and path of each test
# file that is green on main), landings.tsv (the landing log) and runs/<branch>/ (the
# output of each test file from the last run).
#
# Environment: LAND_JOBS (test files run at once, default 4). The port comes from
# GATEHOUSE_PORT in this checkout's .env, default 8080.

set -euo pipefail

say() { printf 'land: %s\n' "$*"; }
die() { printf 'land: %s\n' "$*" >&2; exit 1; }

# Internal: run one test file and print "pass <file>" or "fail <file>"
if [ "${1:-}" = "--run-one" ]; then
  f="$2"
  log="$LAND_RUN/$(printf '%s' "$f" | tr '/' '_').log"
  if node --test --test-force-exit --test-timeout=60000 "$f" >"$log" 2>&1; then
    printf 'pass %s\n' "$f"
  else
    printf 'fail %s\n' "$f"
  fi
  exit 0
fi

# Run from a private copy, so a rebase that changes this file cannot change a run in progress
if [ -z "${LAND_COPY:-}" ]; then
  copy="$(mktemp "${TMPDIR:-/tmp}/land.XXXXXX")"
  cp "$0" "$copy"
  LAND_COPY="$copy" LAND_SELF="$0" exec bash "$copy" "$@"
fi
trap 'rm -f "$LAND_COPY"' EXIT

mode=land; force=0
case "${1:-}" in
  "") ;;
  --check) mode=check ;;
  --baseline) mode=baseline ;;
  --force) force=1 ;;
  -h|--help) sed -n '2,22p' "${LAND_SELF:-$0}" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) die "unknown argument $1" ;;
esac

top="$(git rev-parse --show-toplevel)"
cd "$top"
self="$top/harness/scripts/land.sh"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
primary="$(dirname "$common")"
branch="$(git branch --show-current)"
gate="$common/gate"
jobs="${LAND_JOBS:-4}"

if [ "$mode" = baseline ]; then
  [ "$branch" = main ] || die "--baseline runs on main"
else
  [ -n "$branch" ] && [ "$branch" != main ] || die "run from a worktree on a build branch, not from main"
  [ "$top" != "$primary" ] || die "run from a worktree, not from the main checkout"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || die "commit your changes first: tracked files are modified"
  untracked="$(git status --porcelain | grep '^??' || true)"
  [ -z "$untracked" ] || say "note: untracked files are not part of this landing:"$'\n'"$untracked"
fi

port=8080
[ -f .env ] && port="$(grep -E '^GATEHOUSE_PORT=' .env | tail -1 | cut -d= -f2 || true)"
[ -n "$port" ] || port=8080
base="http://localhost:$port"
run="$gate/runs/$(printf '%s' "$branch" | tr '/' '_')"
mkdir -p "$run"

stack_up() {
  if ! env "$@" docker compose up -d --wait --build >"$run/compose.log" 2>&1; then
    tail -30 "$run/compose.log" >&2
    die "the stack did not start; full output in $run/compose.log"
  fi
  local i=0
  until curl -fsS "$base/api/health" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -le 60 ] || die "health did not answer at $base"
    sleep 1
  done
}

# run_files <list file> <results file> <parallel jobs>: runs each file, retries failures once, one at a time
run_files() {
  local list="$1" out="$2" par="$3" first="$2.first"
  : > "$first"
  [ -s "$list" ] || { : > "$out"; return 0; }
  LAND_RUN="$run" BASE_URL="$base" xargs -P "$par" -n 1 "$self" --run-one < "$list" >> "$first"
  grep '^pass ' "$first" > "$out" || true
  { grep '^fail ' "$first" || true; } | cut -d' ' -f2- | while read -r f; do
    LAND_RUN="$run" BASE_URL="$base" "$self" --run-one "$f" >> "$out"
  done
}

test_all() {
  find tests -name '*.test.mjs' 2>/dev/null | sort > "$run/all.txt" || true
  grep -E '\.(expiry|delivery)\.test\.mjs$' "$run/all.txt" > "$run/gated.txt" || true
  grep -vE '\.(expiry|delivery)\.test\.mjs$' "$run/all.txt" > "$run/plain.txt" || true

  say "starting the stack on port $port with default settings"
  stack_up
  say "running $(wc -l < "$run/plain.txt" | tr -d ' ') test files, $jobs at a time"
  run_files "$run/plain.txt" "$run/plain.results" "$jobs"

  : > "$run/gated.results"
  if [ -s "$run/gated.txt" ]; then
    say "restarting with a 3 second hold and an allowed webhook host for $(wc -l < "$run/gated.txt" | tr -d ' ') timing files"
    stack_up ORDER_HOLD_SECONDS=3 WEBHOOK_RETRY_BASE_SECONDS=1 WEBHOOK_ALLOWED_HOSTS=host.docker.internal
    export ORDER_HOLD_SECONDS=3 WEBHOOK_RETRY_BASE_SECONDS=1 WEBHOOK_TEST_HOST=host.docker.internal
    run_files "$run/gated.txt" "$run/gated.results" 2
    unset ORDER_HOLD_SECONDS WEBHOOK_RETRY_BASE_SECONDS WEBHOOK_TEST_HOST
    stack_up
  fi
  cat "$run/plain.results" "$run/gated.results" | sort -k2 > "$run/results.txt"
  green="$(grep -c '^pass ' "$run/results.txt" || true)"
  total="$(wc -l < "$run/results.txt" | tr -d ' ')"
  say "$green of $total test files are green"
  if grep -q '^fail ' "$run/results.txt"; then
    say "red files (output of each in $run/):"
    grep '^fail ' "$run/results.txt" | cut -d' ' -f2- | sed 's/^/  /'
  fi
}

# Any file recorded green on main, with the same content now, that is red in this run
regressions() {
  [ -f "$gate/green.txt" ] || return 0
  while read -r blob path; do
    [ -n "$path" ] && [ -f "$path" ] || continue
    [ "$(git hash-object "$path")" = "$blob" ] || continue
    if grep -qxF "fail $path" "$run/results.txt"; then printf '%s\n' "$path"; fi
  done < "$gate/green.txt"
}

record() {
  { grep '^pass ' "$run/results.txt" || true; } | cut -d' ' -f2- | while read -r p; do
    printf '%s %s\n' "$(git hash-object "$p")" "$p"
  done > "$gate/green.tmp"
  mv "$gate/green.tmp" "$gate/green.txt"
  printf '%s\t%s\t%s\t%s\t%s/%s\n' "$(date '+%H:%M')" "$1" "$branch" "$(git rev-parse --short HEAD)" "$green" "$total" >> "$gate/landings.tsv"
}

if [ "$mode" = baseline ]; then
  test_all
  record baseline
  say "recorded main at $(git rev-parse --short HEAD)"
  exit 0
fi

[ "$(git -C "$primary" branch --show-current)" = main ] || die "the main checkout is not on main"

attempt=0
while :; do
  attempt=$((attempt + 1))
  [ "$attempt" -le 3 ] || die "main moved three times while testing; try again"
  if ! git rebase main >"$run/rebase.log" 2>&1; then
    git rebase --abort >/dev/null 2>&1 || true
    tail -15 "$run/rebase.log" >&2
    die "the rebase on main hit conflicts; run 'git rebase main', resolve them, then run land.sh again"
  fi
  test_all
  bad="$(regressions)"
  if [ -n "$bad" ]; then
    say "these files are green on main and red here:"
    printf '%s\n' "$bad" | sed 's/^/  /'
    [ "$force" = 1 ] || die "not landed; fix the regression, or report the test if you think it misreads the spec"
    say "--force given, landing anyway"
  fi
  [ "$mode" = check ] && { say "check only, nothing landed"; exit 0; }

  lock="$gate/lock"; n=0
  until mkdir "$lock" 2>/dev/null; do
    n=$((n + 1))
    [ "$n" -le 150 ] || die "the landing lock is held; if no landing is running, remove $lock"
    sleep 2
  done
  if ! git merge-base --is-ancestor main HEAD; then
    rmdir "$lock"
    say "main moved while testing; rebasing and testing again"
    continue
  fi
  trap 'rmdir "$lock" 2>/dev/null || true; rm -f "$LAND_COPY"' EXIT
  before="$(git -C "$primary" rev-parse --short main)"
  git -C "$primary" merge --ff-only "$branch" >"$run/merge.log" 2>&1 || { cat "$run/merge.log" >&2; die "could not fast-forward main"; }
  git -C "$primary" push origin main >"$run/push.log" 2>&1 || say "warning: the push failed; see $run/push.log"
  after="$(git rev-parse --short HEAD)"
  record landed
  (cd "$primary" && docker compose up -d --wait --build >"$run/integration.log" 2>&1) || say "warning: the integration stack on main did not rebuild; see $run/integration.log"
  rmdir "$lock" 2>/dev/null || true
  trap 'rm -f "$LAND_COPY"' EXIT
  say "landed $branch on main at $(git rev-parse --short HEAD)"
  # Every landing is reviewed by a second model; see harness/workflows/review-after-change.md
  if command -v codex >/dev/null; then
    (cd "$primary" && nohup harness/scripts/review.sh "$before" "$after" >/dev/null 2>&1 &)
    say "review started for $before..$after; the report will be in $gate/reviews/"
  else
    say "warning: codex is not installed, so no review was started; tell the lead"
  fi
  exit 0
done
