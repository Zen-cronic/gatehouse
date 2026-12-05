#!/usr/bin/env bash
# P7 on a stack that carries a backlog of lapsed holds, against the same stack
# once the sweeper has cleared it.
#   1. A fresh probe stack with ORDER_HOLD_SECONDS=3 and the base seed.
#   2. Order creation (the P7 script) until at least TARGET unpaid orders have
#      lapsed and not been expired by the sweeper yet.
#   3. The API restarted with the default hold (600 s), the data kept.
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

note "fresh stack at $COMMIT with a 3 s hold"
(cd "$PROBE_DIR" && docker compose down -v >/dev/null 2>&1 && ORDER_HOLD_SECONDS=3 docker compose up -d --wait >/dev/null 2>&1) || { echo "stack failed"; exit 1; }
node "$REPO/load/seed.mjs" | grep made: || exit 1

n=0
while [ "$(lapsed)" -lt "$TARGET" ] && [ $n -lt 6 ]; do
  n=$((n + 1))
  docker run --rm -i --add-host=host.docker.internal:host-gateway -v "$REPO/load:/load:ro" \
    -e BASE_URL="http://host.docker.internal:${BASE_URL##*:}" grafana/k6 run --quiet --no-summary /load/k6/p7.js >/dev/null 2>&1
  note "order creation run $n done, lapsed pending orders: $(lapsed)"
done

note "restarting the API with the default 600 s hold, data kept"
(cd "$PROBE_DIR" && docker compose up -d --wait >/dev/null 2>&1)
note "lapsed pending orders after the restart: $(lapsed)"

note "P7 with the backlog"
r="$(cd "$REPO" && STACK_MODE="defaults (600 s hold) on a stack carrying a backlog of lapsed holds made with a 3 s hold" NOTE="backlog run: see $(basename "$OUT")" load/run.sh P7 | grep -E "report|^pass" | tr '\n' ' ')"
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
  echo "Probe stack, fresh volumes, base seed. The backlog was made with ORDER_HOLD_SECONDS=3 and the P7 script, then the API was restarted with the default hold. The two P7 runs have their own reports, named in the timeline; each records the lapsed count before it ran."
  echo
  echo "## Timeline"
  echo
  printf '%s\n' "${LOG[@]}"
} > "$OUT"
echo "report: $OUT"
