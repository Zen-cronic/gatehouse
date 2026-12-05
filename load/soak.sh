#!/usr/bin/env bash
# Soak: the combined workload (load/scenarios/mixed-all.mjs) at CLIENTS clients
# (default 20) for SECONDS (default 300), on a stack that already holds the base
# and team seed. Every 15 s it samples the API container's memory, the
# database connections in use, and the lapsed pending orders, and writes them
# with the workload's own report to reports/load/<HHMM>-<commit>-soak.md.
#
#   CLIENTS=20 SECONDS=300 load/soak.sh
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PROBE_DIR="${PROBE_DIR:-$REPO/../gatehouse-worktrees/probe}"
export COMPOSE_PROJECT="${COMPOSE_PROJECT:-gatehouse-probe}"
export CLIENTS="${CLIENTS:-20}" SECONDS_RUN="${SECONDS:-300}"
COMMIT="$(git -C "$PROBE_DIR" rev-parse --short HEAD)"
OUT="$REPO/reports/load/$(date +%H%M)-${COMMIT}-soak.md"
SAMPLES="$(mktemp)"
q() { docker compose -p "$COMPOSE_PROJECT" exec -T db psql -U gatehouse -d gatehouse -tAc "$1" 2>/dev/null | tr -d '[:space:]'; }

sample() {
  while :; do
    mem="$(docker stats --no-stream --format '{{.MemUsage}}' "${COMPOSE_PROJECT}-api-1" 2>/dev/null | cut -d/ -f1 | tr -d ' ')"
    conns="$(q "select count(*) from pg_stat_activity where datname = 'gatehouse' and state <> 'idle'")"
    total="$(q "select count(*) from pg_stat_activity where datname = 'gatehouse'")"
    lapsed="$(q "select count(*) from orders where status = 'pending' and expires_at < now()")"
    echo "| $(date +%H:%M:%S) | ${mem} | ${conns} | ${total} | ${lapsed} | $(uptime | sed 's/.*load averages*: //') |" >> "$SAMPLES"
    sleep 15
  done
}

sample &
SAMPLER=$!
RES="$(SECONDS="$SECONDS_RUN" node "$REPO/load/scenarios/mixed-all.mjs" 2>&1)"
STATUS=$?
kill "$SAMPLER" 2>/dev/null
wait "$SAMPLER" 2>/dev/null

{
  echo "# Soak: the combined workload at ${CLIENTS} clients for ${SECONDS_RUN} s, commit ${COMMIT}"
  echo
  echo "Probe stack ${BASE_URL:-http://localhost:8186}, with the base and team seed. Samples every 15 s: the API container's memory, database connections (active, and all), lapsed pending orders, and the machine's load average."
  echo
  echo "| Time | API memory | DB connections active | DB connections all | Lapsed pending orders | Load average |"
  echo "|---|---|---|---|---|---|"
  cat "$SAMPLES"
  echo
  echo "## The workload and its invariants (exit ${STATUS})"
  echo
  echo '```'
  echo "$RES" | grep -E '^(ok|BROKEN|setup)'
  echo '```'
  echo
  echo '```'
  echo "$RES" | grep '^RESULT' | cut -c1-3000
  echo '```'
} > "$OUT"
rm -f "$SAMPLES"
echo "report: $OUT"
exit $STATUS
