#!/usr/bin/env bash
# Land a builder's branch on main, or record main's own test results.
#
#   harness/scripts/land.sh              from a worktree on a build branch: test, then land
#   harness/scripts/land.sh --check      from a worktree: rebase, build, test and report only
#   harness/scripts/land.sh --baseline   from the main checkout: test main and record what is green
#   harness/scripts/land.sh --force      as the first form, without the regression check (lead only)
#   harness/scripts/land.sh --hold <command...>
#                                        from the main checkout on main: run the command under the
#                                        landing lock, for app code committed straight to main
#
# Landings queue: a landing takes the lock (<git common dir>/gate/lock) before its first
# rebase and holds it until it has pushed, so only one landing tests and lands at a time.
# A waiter waits up to 45 minutes and prints which branch holds the lock about once a
# minute. The lock records the holder's process id and branch; a lock whose process is no
# longer running is removed by the next waiter. A lock with no process id (left by an
# older copy of this script) is always treated as held. The lock is released on every
# exit, including termination, interrupt and hangup. A landing can take many minutes in
# the queue: run it in the background and read its output.
#
# Landing steps: rebase on main, rebuild this checkout's Docker stack, run every test
# file on its own, run the hold-expiry and webhook-delivery files against the same stack
# restarted with a short hold and an allowed webhook host, refuse if a test file that was
# green on main (same content) is now red, then fast-forward main, push, rebuild the
# integration stack, add a row to the landing log and start the review of what landed
# (harness/scripts/review.sh). If main moved during the tests (a direct commit), the
# branch is rebased again; the tests run again only if app code changed on main (src/,
# migrations/, Dockerfile, docker-compose.yml, package.json, package-lock.json,
# tsconfig.json), at most three test rounds.
#
# State lives in <git common dir>/gate/: green.txt (content hash and path of each test
# file that is green on main), landings.tsv (the landing log) and runs/<branch>/ (the
# output of each test file from the last run).
#
# Environment: LAND_JOBS (test files run at once, default 4). The port comes from
# GATEHOUSE_PORT in this checkout's .env, default 8080. LAND_TEST_STUB (testing this
# script only): a file sourced after the functions are defined, to replace them.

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

# Lock state and cleanup: the lock is released on every exit, signals included
have_lock=0
lock=""
release_lock() {
  [ "$have_lock" = 1 ] || return 0
  have_lock=0
  local holder
  holder="$(cat "$lock/pid" 2>/dev/null || true)"
  if [ -z "$holder" ] || [ "$holder" = "$$" ]; then rm -rf "$lock"; fi
}
kill_tree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null || true); do kill_tree "$c"; done
  kill -TERM "$1" 2>/dev/null || true
}
on_signal() {
  trap - INT TERM HUP
  local j
  for j in $(jobs -p); do kill_tree "$j"; done
  say "stopped by a signal"
  exit "$1"
}
trap 'release_lock; rm -f "$LAND_COPY"' EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM
trap 'on_signal 129' HUP

mode=land; force=0
case "${1:-}" in
  "") ;;
  --check) mode=check ;;
  --baseline) mode=baseline ;;
  --force) force=1 ;;
  --hold) mode=hold; shift; [ $# -gt 0 ] || die "--hold needs a command to run" ;;
  -h|--help) sed -n '2,38p' "${LAND_SELF:-$0}" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) die "unknown argument $1" ;;
esac

start_dir="$PWD"
top="$(git rev-parse --show-toplevel)"
cd "$top"
self="$top/harness/scripts/land.sh"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
primary="$(dirname "$common")"
branch="$(git branch --show-current)"
gate="$common/gate"
jobs="${LAND_JOBS:-4}"
lock="$gate/lock"

lock_holder() {
  local b
  b="$(cat "$lock/branch" 2>/dev/null || true)"
  [ -n "$b" ] || b="an older copy of land.sh (no branch recorded)"
  printf '%s' "$b"
}

# break_stale <pid>: remove the lock if it still records <pid>; one waiter at a time
break_stale() {
  local brk="$gate/lock.break"
  if ! mkdir "$brk" 2>/dev/null; then
    if [ -n "$(find "$brk" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then rmdir "$brk" 2>/dev/null || true; fi
    return 1
  fi
  if [ "$(cat "$lock/pid" 2>/dev/null || true)" = "$1" ]; then
    say "removing a stale landing lock held by $(lock_holder): process $1 is not running"
    rm -rf "$lock"
  fi
  rmdir "$brk" 2>/dev/null || true
  return 0
}

# acquire_lock <label>: wait up to 45 minutes for the lock, then record our process id and label
acquire_lock() {
  local deadline=$((SECONDS + 2700)) next=$SECONDS pid
  mkdir -p "$gate"
  until mkdir "$lock" 2>/dev/null; do
    pid="$(cat "$lock/pid" 2>/dev/null || true)"
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null && break_stale "$pid"; then continue; fi
    [ "$SECONDS" -lt "$deadline" ] || die "waited 45 minutes for the landing lock, held by $(lock_holder); if no landing is running, remove $lock"
    if [ "$SECONDS" -ge "$next" ]; then
      say "waiting for the landing lock, held by $(lock_holder) (waited $(( (SECONDS + 2700 - deadline) / 60 )) of 45 minutes)"
      next=$((SECONDS + 60))
    fi
    sleep 2 & wait $!
  done
  have_lock=1
  printf '%s\n' "$1" > "$lock/branch"
  printf '%s\n' "$$" > "$lock/pid.tmp"
  mv "$lock/pid.tmp" "$lock/pid"
  say "took the landing lock"
}

if [ "$mode" = hold ]; then
  [ "$top" = "$primary" ] && [ "$branch" = main ] || die "--hold runs only in the main checkout on branch main"
  acquire_lock "main (--hold $*)"
  cd "$start_dir"
  exec 3<&0
  status=0
  "$@" <&3 & wait $! || status=$?
  release_lock
  say "released the landing lock; the command exited with $status"
  exit "$status"
fi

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
  env "$@" docker compose up -d --wait --build >"$run/compose.log" 2>&1 &
  if ! wait $!; then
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
  local list="$1" out="$2" par="$3" first="$2.first" f
  : > "$first"
  [ -s "$list" ] || { : > "$out"; return 0; }
  LAND_RUN="$run" BASE_URL="$base" xargs -P "$par" -n 1 "$self" --run-one < "$list" >> "$first" &
  wait $!
  grep '^pass ' "$first" > "$out" || true
  { grep '^fail ' "$first" || true; } | cut -d' ' -f2- > "$first.retry"
  while read -r f; do
    LAND_RUN="$run" BASE_URL="$base" "$self" --run-one "$f" >> "$out" &
    wait $!
  done < "$first.retry"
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

rebuild_integration() {
  (cd "$primary" && docker compose up -d --wait --build >"$run/integration.log" 2>&1) &
  wait $! || say "warning: the integration stack on main did not rebuild; see $run/integration.log"
}

start_review() {
  # Every landing is reviewed by a second model; see harness/workflows/review-after-change.md
  if command -v codex >/dev/null; then
    (cd "$primary" && nohup harness/scripts/review.sh "$1" "$2" >/dev/null 2>&1 &)
    say "review started for $1..$2; the report will be in $gate/reviews/"
  else
    say "warning: codex is not installed, so no review was started; tell the lead"
  fi
}

if [ -n "${LAND_TEST_STUB:-}" ]; then
  # shellcheck source=/dev/null
  . "$LAND_TEST_STUB"
fi

# Any file recorded green on main, with the same content now, that is red in this run
regressions() {
  [ -f "$gate/green.txt" ] || return 0
  while read -r blob path; do
    [ -n "$path" ] && [ -f "$path" ] || continue
    [ "$(git hash-object "$path")" = "$blob" ] || continue
    if grep -qxF "fail $path" "$run/results.txt"; then printf '%s\n' "$path"; fi
  done < "$gate/green.txt"
}

# Content hash and path of each green file, taken right after the tests ran
hash_green() {
  { grep '^pass ' "$run/results.txt" || true; } | cut -d' ' -f2- | while read -r p; do
    printf '%s %s\n' "$(git hash-object "$p")" "$p"
  done > "$run/green.new"
}

record() {
  cp "$run/green.new" "$gate/green.tmp"
  mv "$gate/green.tmp" "$gate/green.txt"
  printf '%s\t%s\t%s\t%s\t%s/%s\n' "$(date '+%H:%M')" "$1" "$branch" "$(git rev-parse --short HEAD)" "$green" "$total" >> "$gate/landings.tsv"
}

if [ "$mode" = baseline ]; then
  test_all
  hash_green
  record baseline
  say "recorded main at $(git rev-parse --short HEAD)"
  exit 0
fi

[ "$(git -C "$primary" branch --show-current)" = main ] || die "the main checkout is not on main"

[ "$mode" = check ] || acquire_lock "$branch"

app_code='^(src/|migrations/|Dockerfile$|docker-compose\.yml$|package\.json$|package-lock\.json$|tsconfig\.json$)'
attempt=0
tested_on=""
while :; do
  onto="$(git rev-parse main)"
  if ! git rebase "$onto" >"$run/rebase.log" 2>&1; then
    git rebase --abort >/dev/null 2>&1 || true
    tail -15 "$run/rebase.log" >&2
    die "the rebase on main hit conflicts; run 'git rebase main', resolve them, then run land.sh again"
  fi
  if [ -z "$tested_on" ]; then
    attempt=$((attempt + 1))
    [ "$attempt" -le 3 ] || die "app code on main changed three times while testing; try again"
    test_all
    hash_green
    tested_on="$onto"
    bad="$(regressions)"
    if [ -n "$bad" ]; then
      say "these files are green on main and red here:"
      printf '%s\n' "$bad" | sed 's/^/  /'
      [ "$force" = 1 ] || die "not landed; fix the regression, or report the test if you think it misreads the spec"
      say "--force given, landing anyway"
    fi
    [ "$mode" = check ] && { say "check only, nothing landed"; exit 0; }
  fi

  if ! git merge-base --is-ancestor main HEAD; then
    changed="$(git diff --name-only "$tested_on" main | grep -E "$app_code" || true)"
    if [ -n "$changed" ]; then
      say "app code on main changed while testing ($(printf '%s' "$changed" | tr '\n' ' ')); rebasing and testing again"
      tested_on=""
    else
      say "main moved while testing, but no app code changed; rebasing and landing without testing again"
    fi
    continue
  fi

  before="$(git -C "$primary" rev-parse --short main)"
  git -C "$primary" merge --ff-only "$branch" >"$run/merge.log" 2>&1 || { cat "$run/merge.log" >&2; die "could not fast-forward main"; }
  git -C "$primary" push origin main >"$run/push.log" 2>&1 || say "warning: the push failed; see $run/push.log"
  after="$(git rev-parse --short HEAD)"
  record landed
  rebuild_integration
  release_lock
  say "landed $branch on main at $(git rev-parse --short HEAD)"
  start_review "$before" "$after"
  exit 0
done
