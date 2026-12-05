#!/usr/bin/env bash
# Runs the load and correctness scenarios against the probe stack and writes
# reports/load/<HHMM>-<short commit>.md.
#
#   load/run.sh                 every scenario (P1 to P10, C1 to C13)
#   load/run.sh P1 P2 C11       only these (CANCEL times one event cancellation)
#   RESEED=1 load/run.sh        reset the probe stack (down -v, up) and seed first
#   SEED_TEAMS=1 load/run.sh    add the Addendum A team tree and staff to the seed first (after RESEED)
#
# Environment:
#   PROBE_DIR        the probe worktree (default ../gatehouse-worktrees/probe from the repo root)
#   COMPOSE_PROJECT  default gatehouse-probe
#   BASE_URL         default http://localhost:8186 (k6 uses host.docker.internal on the same port)
#   STACK_MODE       a label for the report, e.g. "defaults" or "hold 3 s, webhooks allowed"
#   NOTE             a line added to the report (e.g. other traffic on the stack)
# A scenario that needs a route answering 404 not_found, or a stack setting it
# does not have, reports itself as skipped.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PROBE_DIR="${PROBE_DIR:-$REPO/../gatehouse-worktrees/probe}"
export COMPOSE_PROJECT="${COMPOSE_PROJECT:-gatehouse-probe}"
export BASE_URL="${BASE_URL:-http://localhost:8186}"
PORT="${BASE_URL##*:}"
K6_BASE="http://host.docker.internal:${PORT}"
OUT="$(mktemp -d)"
COMMIT="$(git -C "$PROBE_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
REPORT="$REPO/reports/load/$(date +%H%M)-${COMMIT}.md"

ALL=(P1 P2 P3 P4 P5 P6 P7 P8 P9 P10 C1 C2 C3 C4 C5 C6 C7 C8 C9 C10 C11 C12 C13)
IDS=("$@")
[ ${#IDS[@]} -eq 0 ] && IDS=("${ALL[@]}")

cfile() {
  case "$1" in
    C1) echo c01-oversell ;; C2) echo c02-oversell-mixed ;; C3) echo c03-double-pay ;; C4) echo c04-same-key ;;
    C5) echo c05-pay-races ;; C6) echo c06-double-checkin ;; C7) echo c07-refund-races ;; C8) echo c08-ledger-balance ;;
    C9) echo c09-waitlist ;; C10) echo c10-expiry ;; C11) echo c11-last-owner ;; C12) echo c12-restart ;; C13) echo c13-webhooks ;;
    C14) echo c14-last-team ;; C15) echo c15-tree ;; C16) echo c16-lead-refund-removal ;; C17) echo c17-moving-events ;;
    R1) echo r1-leads-add-each-other ;; R2) echo r2-edit-under-checkin ;;
    C21) echo promo-p1-exhaust ;; C22) echo promo-p2-same-user ;; C23) echo promo-p3-lapse ;; C24) echo promo-p4-lower-max ;;
    MIX) echo mixed-all ;;
    C18) echo c18-ledger-per-lead ;; C19) echo c19-webhook-scope ;; C20) echo c20-first-team ;;
    CANCEL) echo cancel-timing ;; DBRESTART) echo db-restart ;;
  esac
}

stats() {
  # The probe containers, and the rest of the machine as one total (other stacks are not named).
  docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null | awk -F'|' -v p="$COMPOSE_PROJECT-" '
    index($1, p) == 1 { printf "%s cpu %s mem %s; ", $1, $2, $3; next }
    { gsub("%", "", $2); n++; cpu += $2 }
    END { printf "other containers: %d, total cpu %.0f%%", n, cpu }'
  printf '; machine load average %s' "$(uptime | sed 's/.*load averages*: //')"
}

api_started() { docker inspect -f '{{.State.StartedAt}} restarts={{.RestartCount}}' "${COMPOSE_PROJECT}-api-1" 2>/dev/null; }

if [ "${RESEED:-0}" = 1 ]; then
  echo "resetting $COMPOSE_PROJECT and seeding"
  (cd "$PROBE_DIR" && docker compose down -v >/dev/null 2>&1 && docker compose up -d --wait >/dev/null 2>&1)
  node "$REPO/load/seed.mjs" | tee "$OUT/seed.log" || { echo "seed failed"; exit 1; }
fi
if [ "${SEED_TEAMS:-0}" = 1 ]; then
  node "$REPO/load/seed-teams.mjs" | tee -a "$OUT/seed.log" || { echo "team seed failed"; exit 1; }
fi

lapsed() {
  docker compose -p "$COMPOSE_PROJECT" exec -T db psql -U gatehouse -d gatehouse -tAc \
    "select count(*) from orders where status = 'pending' and expires_at < now()" 2>/dev/null | tr -d '[:space:]'
}

for id in "${IDS[@]}"; do
  echo "running $id"
  lapsed > "$OUT/$id.lapsed"
  if [[ $id == P* ]]; then
    file="$(echo "$id" | tr 'P' 'p').js"
    before="$(api_started)"
    (sleep 40; stats > "$OUT/$id.stats") &
    docker run --rm -i --add-host=host.docker.internal:host-gateway \
      -v "$REPO/load:/load:ro" -v "$OUT:/out" -e BASE_URL="$K6_BASE" \
      grafana/k6 run --quiet --summary-trend-stats 'med,p(95),p(99),max' --summary-export "/out/$id.json" "/load/k6/$file" > "$OUT/$id.log" 2>&1
    echo $? > "$OUT/$id.exit"
    wait
    after="$(api_started)"
    [ "$before" != "$after" ] && echo "api container restarted during the run: before $before, after $after" > "$OUT/$id.restart"
    tail -3 "$OUT/$id.log"
  else
    node "$REPO/load/scenarios/$(cfile "$id").mjs" > "$OUT/$id.log" 2>&1
    echo $? > "$OUT/$id.exit"
    stats > "$OUT/$id.stats"
    grep '^RESULT' "$OUT/$id.log" | tail -1 | cut -c1-300
  fi
done

node "$REPO/load/report.mjs" "$OUT" "$REPORT" "$COMMIT" "${IDS[*]}"
echo "report: $REPORT"
