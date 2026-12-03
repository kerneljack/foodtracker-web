#!/usr/bin/env bash
# Deploy the current commit on the Raspberry Pi:  git pull -> build (tagged with the commit) -> up -d.
# Run it from anywhere inside the repository on the Pi, as a user who may run docker.
#
#   deploy.sh              # the checks, then build, then (only if they passed) start
#   deploy.sh --scan-only  # the checks and the build, but do NOT start: for looking at the results first
#   deploy.sh --no-scan    # skip the checks (an emergency only: you are deploying unchecked code and an unscanned image)
#
# The checks are the gate, in this order, and a failure stops the deploy with the running version untouched:
#   1. scripts/audit.sh   known vulnerabilities and package provenance of the npm packages (BEFORE anything is built)
#   2. the Docker build   type check, tests and bundle, inside the image build
#   3. scripts/trivy.sh   the built image's OS packages and Node runtime (BEFORE the container is started or replaced)
#
# The image tag is the git commit, so the previous version is still on the Pi afterwards and rolling
# back needs no rebuild; the command to do it is printed at the end. Nothing here runs npm on the host:
# installing and building happen inside the Docker build (see Dockerfile).
set -euo pipefail
cd "$(dirname "$0")"

die() { echo "deploy: $*" >&2; exit 1; }

SCAN=yes
START=yes
for arg in "$@"; do
  case "$arg" in
    --no-scan)   SCAN=no ;;
    --scan-only) START=no ;;
    -h|--help)   sed -n '2,15p' "$0"; exit 0 ;;
    *)           die "unknown option '$arg' (use --scan-only or --no-scan)" ;;
  esac
done

[[ -f .env ]] || die "no .env. Copy .env.example to .env and fill it in (see DEPLOYMENT-CHECKLIST.md)."
# .env is READ, never executed (independent audit 2026-12-01: sourcing it ran whatever it contained as this user). Docker Compose
# parses it itself; this script needs only TLS_CERT_DIR. A .env that other users can change is refused: it decides what runs.
env_mode="$(stat -c '%a' .env)"
if (( (8#$env_mode & 8#022) != 0 )); then die ".env can be changed by other users (mode $env_mode). Run: chmod 600 .env"; fi
TLS_CERT_DIR="$(sed -n 's/^TLS_CERT_DIR=//p' .env | tail -n1 | sed -e 's/^["'"'"']//' -e 's/["'"'"']$//')"
[[ -r "${TLS_CERT_DIR:-/nonexistent}/app.crt" ]] || die "TLS_CERT_DIR must contain app.crt and app.key (checked: ${TLS_CERT_DIR:-unset}/app.crt)."
[[ -e "${TLS_CERT_DIR}/app.key" ]] || die "missing ${TLS_CERT_DIR}/app.key"

echo "== Updating the code"
git pull --ff-only

# The firewall service runs a root-owned COPY of scripts/firewall.sh (scripts/install-units.sh). Say so if this pull changed the script.
if [[ -f /usr/local/sbin/foodtracker-firewall ]] && ! cmp -s scripts/firewall.sh /usr/local/sbin/foodtracker-firewall; then
  echo "note: scripts/firewall.sh differs from the installed copy the firewall service runs. Update it with:  sudo scripts/install-units.sh firewall" >&2
fi

TAG="$(git rev-parse --short=12 HEAD)"
if [[ -n "$(git status --porcelain -- .)" ]]; then
  TAG="${TAG}-dirty"
  echo "warning:  has uncommitted changes; the image is tagged ${TAG}." >&2
fi
if [[ "$SCAN" == yes ]]; then
  echo "== Checking the npm packages (known vulnerabilities, provenance)"
  scripts/audit.sh || die "the package checks did not pass, so nothing was built or started. Read the output above (the running version is untouched). To deploy anyway, knowing the risk: ./deploy.sh --no-scan"
else
  echo "warning: --no-scan: the package checks and the image scan are being SKIPPED." >&2
fi
PREVIOUS="$(docker inspect --format '{{.Config.Image}}' foodtracker 2>/dev/null | sed 's/^.*://' || true)"
export IMAGE_TAG="$TAG"

echo "== Building foodtracker-web:${TAG} (type check, tests and build run inside the image build)"
# --pull: fetch the current copy of the base image TAG. It does not move to a newer Node: the tag names one Node version (see
# BUILD_IMAGE/RUNTIME_IMAGE in the Dockerfile), and a superseded patch tag may no longer be rebuilt, so bump it after each Node security release.
# Without --pull Docker keeps reusing the copy cached on this machine.
docker compose build --pull

if [[ "$SCAN" == yes ]]; then
  echo "== Scanning the built image (Trivy)"
  scripts/trivy.sh "$TAG" || die "the image scan did not pass, so the new version was NOT started (the running version is untouched). Read the output above. To deploy anyway, knowing the risk: ./deploy.sh --no-scan"
fi
if [[ "$START" == no ]]; then
  echo "== Built and checked foodtracker-web:${TAG}; not started (--scan-only). Start it with:  IMAGE_TAG=${TAG} docker compose up -d --no-build"
  exit 0
fi

echo "== Starting it"
docker compose up -d

echo "== Waiting for it to report healthy"
status=starting
for _ in $(seq 1 45); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' foodtracker 2>/dev/null || echo missing)"
  [[ "$status" == "healthy" ]] && break
  [[ "$status" == "unhealthy" ]] && break
  sleep 2
done

rollback() {
  if [[ -n "$PREVIOUS" && "$PREVIOUS" != "$TAG" ]]; then
    echo "Roll back to the previous version (no rebuild):"
    echo "    cd $(pwd) && IMAGE_TAG=${PREVIOUS} docker compose up -d --no-build"
  else
    echo "There was no earlier version running, so there is nothing to roll back to."
  fi
}

if [[ "$status" != "healthy" ]]; then
  echo "deploy: the container is '$status'. Last log lines:" >&2
  docker compose logs --tail 30 app >&2 || true
  echo "(A permission error on /certs/app.key means the key is not readable by user 10001: chown root:10001, chmod 640.)" >&2
  rollback >&2
  exit 1
fi

echo "== Deployed foodtracker-web:${TAG}"
docker compose ps
rollback
