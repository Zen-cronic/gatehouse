#!/usr/bin/env bash
# Export Claude Code or Codex session transcripts for the current project, scrubbed.
#
#   export-logs.sh list [--tool claude|codex|all]
#   export-logs.sh export [--tool claude|codex|all] [--session ID|latest|all] [--include-subagents] --out DIR
#   export-logs.sh export --tool all --session all --include-subagents --out logs   (everything into logs/)
#   export-logs.sh audit DIR_OR_FILE...
#
# A thin wrapper around the log-scrub skill's scrub_logs.py: Markdown only, audit, rewrite, re-sweep.
# Exits 1 if the re-sweep still finds secrets, emails, home paths, private terms or instruction files.

set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scrubber=""
for candidate in "$here/scrub_logs.py" "$here/../skills/log-scrub/scripts/scrub_logs.py"; do
  if [ -f "$candidate" ]; then scrubber="$candidate"; break; fi
done
[ -n "$scrubber" ] || { echo "export-logs: scrub_logs.py not found next to this script or in skills/log-scrub/scripts" >&2; exit 2; }

case "${1:-}" in
  list|export|audit|scrub) ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac

project="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cmd="$1"; shift
exec python3 -I "$scrubber" "$cmd" --project "$project" "$@"
