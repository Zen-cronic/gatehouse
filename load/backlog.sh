#!/usr/bin/env bash
# P7 on a stack that carries a backlog of lapsed holds, against the same stack
# once the sweeper has cleared it.
#   1. A fresh probe stack with the default hold (600 s) and the base seed.
#   2. One run of order creation (the P7 script), its orders left unpaid.
#   3. Their holds moved into the past (the last 60 s) in this stack's own
#      database: the state ten minutes after such a run.
#   4. P7 with the backlog (run.sh writes its report, with the lapsed count).
#   5. The lapsed count every 5 s until it is 0: how long the sweeper takes.
#   6. P7 again without the backlog.
# Writes reports/load/<HHMM>-<commit>-backlog.md with the timeline, next to the
# two run.sh reports.
#
#   load/backlog.sh            TARGET=50000 by default
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PROBE_DIR="${PROBE_DIR:-$REPO/../gatehouse-worktrees/probe}"
export COMPOSE_PROJECT="${COMPOSE_PROJECT:-gatehouse-probe}"
export BASE_URL="${BASE_URL:-http://localhost:8186}"
TARGET="${TARGET:-50000}"
COMMIT="$(git -C "$PROBE_DIR" rev-parse --short HEAD)"
OUT="$REPO/reports/load/$(date +%H%M)-${COMMIT}-backlog.md"
LOG=()
note() { echo "$(date +%H:%M:%S) $*"; LOG+=("- $(date +%H:%M:%S) $*"); }
lapsed() {
  docker compose -p "$COMPOSE_PROJECT" exec -T db psql -U gatehouse -d gatehouse -tAc \
    "select count(*) from orders where status = 'pending' and expires_at < now()" | tr -d '[:space:]'
}

note "fresh stack at $COMMIT with the default 600 s hold"
(cd "$PROBE_DIR" && docker compose down -v >/dev/null 2>&1 && docker compose up -d --wait >/dev/null 2>&1) || { echo "stack failed"; exit 1; }
node "$REPO/load/seed.mjs" | grep made: || exit 1

# A P7 run leaves its orders unpaid and pending. Waiting out the 600 s hold is
# simulated by moving each pending order's expires_at to a point in the last
# 60 s, in this stack's own database: the state the stack is in ten minutes
# after such a run. (A 3 s hold does not build a backlog: the sweeper keeps up.)
docker run --rm -i --add-host=host.docker.internal:host-gateway -v "$REPO/load:/load:ro" \
  -e BASE_URL="http://host.docker.internal:${BASE_URL##*:}" grafana/k6 run --quiet /load/k6/p7.js >/dev/null 2>&1
note "order creation run done, pending orders: $(docker compose -p "$COMPOSE_PROJECT" exec -T db psql -U gatehouse -d gatehouse -tAc "select count(*) from orders where status = 'pending'" | tr -d '[:space:]')"
docker compose -p "$COMPOSE_PROJECT" exec -T db psql -U gatehouse -d gatehouse -qtAc \
  "update orders set expires_at = date_trunc('second', now()) - (floor(random() * 60) || ' seconds')::interval where status = 'pending'" >/dev/null
note "holds moved into the past; lapsed pending orders: $(lapsed)"

note "P7 with the backlog"
r="$(cd "$REPO" && STACK_MODE="defaults (600 s hold) on a stack carrying a backlog of lapsed holds" NOTE="backlog run: see $(basename "$OUT")" load/run.sh P7 | grep -E "report|^pass" | tr '\n' ' ')"
note "$r"

start=$(date +%s)
while :; do
  c=$(lapsed)
  [ "$c" = 0 ] && break
  [ $(( $(date +%s) - start )) -gt 1800 ] && { note "backlog not cleared after 30 minutes: $c left"; break; }
  sleep 5
done
note "lapsed pending orders reached $(lapsed) after $(( $(date +%s) - start )) s of waiting (from the end of the backlog P7 run)"

note "P7 without the backlog"
r="$(cd "$REPO" && STACK_MODE="defaults (600 s hold), same stack after the sweeper cleared the backlog" NOTE="backlog run: see $(basename "$OUT")" load/run.sh P7 | grep -E "report|^pass" | tr '\n' ' ')"
note "$r"

{
  echo "# P7 with and without a backlog of lapsed holds, commit $COMMIT"
  echo
  echo "Probe stack, fresh volumes, base seed, default hold. The backlog is one P7 run of unpaid orders whose holds were then moved into the past in the stack's own database (the state ten minutes after the run). The two P7 runs have their own reports, named in the timeline; each records the lapsed count before it ran."
  echo
  echo "## Timeline"
  echo
  printf '%s\n' "${LOG[@]}"
} > "$OUT"
echo "report: $OUT"
