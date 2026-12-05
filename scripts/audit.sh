#!/usr/bin/env bash
# Runs the two pre-deploy checks (known vulnerabilities, package provenance) in a throwaway Node container, so the server needs neither
# Node nor pnpm. Usage, from anywhere:   scripts/audit.sh          (both)
#                                        scripts/audit.sh deps     (vulnerabilities only)
#                                        scripts/audit.sh provenance
# The Node image is the one the Dockerfile builds with (BUILD_IMAGE), read from there so it can never drift. The repository is mounted
# read-only and nothing is installed. Needs outbound HTTPS to registry.npmjs.org and api.osv.dev (only package names and versions
# are sent).
# Exit status: 0 = both clean, otherwise the first failing script's status (see scripts/qa/README.md).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # the repository root
image="$(sed -n 's/^ARG BUILD_IMAGE=//p' "$here/Dockerfile" | head -n1)"
if [[ -z "$image" ]]; then echo "Could not read BUILD_IMAGE from $here/Dockerfile" >&2; exit 2; fi

run() { # $1 = script name under scripts/qa
  echo "== $1 =="
  docker run --rm -v "$here":/app:ro -w /app "$image" node "scripts/qa/$1"
}

what="${1:-all}"
status=0
case "$what" in
  all)        run audit.mjs || status=$?; run provenance.mjs || { s=$?; [[ $status -eq 0 ]] && status=$s; } ;;
  deps)       run audit.mjs || status=$? ;;
  provenance) run provenance.mjs || status=$? ;;
  *)          echo "Usage: $0 [all|deps|provenance]" >&2; exit 2 ;;
esac
if [[ $status -eq 0 ]]; then if [[ $what == all ]]; then echo "Both checks passed."; else echo "The check passed."; fi; else echo "A check did not pass: read its output above before deploying." >&2; fi
exit $status
