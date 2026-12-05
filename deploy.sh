#!/usr/bin/env bash
# Deploy the current commit on the server:  git pull -> build (tagged with the commit) -> up -d.
# Run it from anywhere inside the repository on the server, as a user who may run docker.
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
# The image tag is the git commit, so the previous version is still on the server afterwards and rolling
# back needs no rebuild; the command to do it is printed at the end. Nothing here runs npm on the host:
# installing and building happen inside the Docker build (see Dockerfile).
set -euo pipefail
# this script's own absolute path, taken before changing directory: it starts itself again after the pull
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$SELF")"

die() { echo "deploy: $*" >&2; exit 1; }
# A command to print for the user: complete (it changes to this checkout first, quoted for pasting), so it works from any folder.
here_cmd() { printf 'cd %q && %s' "$PWD" "$1"; }

# --- env_file_value: identical in deploy.sh and scripts/install-units.sh (a test compares them) ---
# A value from a .env file, read the way Docker Compose reads it, never executed: the last NAME=... line; quotes around the value
# are removed; an unquoted value ends where whitespace and a '#' start a comment, and loses surrounding spaces.
env_file_value() { # $1 = the .env file, $2 = the name
  local line value
  line="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n1)" || true
  value="${line#*=}"
  case "$value" in
    \"*\"*) value="${value#\"}"; value="${value%%\"*}" ;;
    \'*\'*) value="${value#\'}"; value="${value%%\'*}" ;;
    *)      value="$(printf '%s' "$value" | sed -e 's/[[:space:]]#.*$//' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')" ;;
  esac
  printf '%s\n' "$value"
}
# --- end env_file_value ---

SCAN=yes
START=yes
PULLED=no
for arg in "$@"; do
  case "$arg" in
    --pulled)    PULLED=yes ;;   # internal: this run already updated the code (see below)
    --no-scan)   SCAN=no ;;
    --scan-only) START=no ;;
    -h|--help)   sed -n '2,/^set -euo/p' "$SELF" | sed '$d'; exit 0 ;;
    *)           die "unknown option '$arg' (use --scan-only or --no-scan)" ;;
  esac
done

[[ -f .env ]] || die "no .env. Copy .env.example to .env and fill it in (see DEPLOYMENT-CHECKLIST.md)."
# .env is READ, never executed (independent audit 2026-12-01: sourcing it ran whatever it contained as this user). Docker Compose
# parses it itself; this script needs only TLS_CERT_DIR. A .env that other users can change is refused: it decides what runs.
env_mode="$(stat -c '%a' .env)"
if (( (8#$env_mode & 8#022) != 0 )); then die ".env can be changed by other users (mode $env_mode). Run:  $(here_cmd 'chmod 600 .env')"; fi
TLS_CERT_DIR="$(env_file_value .env TLS_CERT_DIR)"
[[ -r "${TLS_CERT_DIR:-/nonexistent}/app.crt" ]] || die "TLS_CERT_DIR must contain app.crt and app.key (checked: ${TLS_CERT_DIR:-unset}/app.crt)."
[[ -e "${TLS_CERT_DIR}/app.key" ]] || die "missing ${TLS_CERT_DIR}/app.key"

if [[ "$PULLED" == no ]]; then
  echo "== Updating the code"
  git pull --ff-only
  # Bash reads a script as it runs, so a pull that changed this very file could leave a mix of old and new lines running:
  # start again from the updated file instead (it skips the pull this time).
  exec bash "$SELF" --pulled "$@"
fi

# The firewall service runs a root-owned COPY of scripts/firewall.sh (scripts/install-units.sh). Say so if this pull changed the script.
if [[ -f /usr/local/sbin/foodtracker-firewall ]] && ! cmp -s scripts/firewall.sh /usr/local/sbin/foodtracker-firewall; then
  echo "note: scripts/firewall.sh differs from the installed copy the firewall service runs. Update it with:  $(here_cmd 'sudo scripts/install-units.sh firewall')" >&2
fi
# The firewall also keeps the gateway address and port it was installed with (a systemd drop-in): say so if .env now differs, because
# until it is reinstalled the new gateway is blocked. (SYSTEMD_DIR is the same testing hook as in scripts/install-units.sh.)
# A firewall that was disabled (systemctl disable --now) is ignored even if its files are still there; without systemctl, assume it is on.
firewall_dropin="${SYSTEMD_DIR:-/etc/systemd/system}/foodtracker-firewall.service.d/10-foodtracker.conf"
firewall_on() { ! command -v systemctl >/dev/null 2>&1 || systemctl is-enabled --quiet foodtracker-firewall 2>/dev/null; }
if [[ -e "$firewall_dropin" && ! -r "$firewall_dropin" ]] || [[ -d "$(dirname "$firewall_dropin")" && ! -x "$(dirname "$firewall_dropin")" ]]; then
  echo "note: cannot read the firewall's settings ($firewall_dropin) to check them against .env. If you changed GATEWAY_IP or APP_PORT, run:  $(here_cmd 'sudo scripts/install-units.sh firewall')" >&2
elif [[ -r "$firewall_dropin" ]] && firewall_on; then
  installed_gateway="$(sed -n 's/^Environment=GATEWAY_IP=//p' "$firewall_dropin" | tail -n1)"
  installed_port="$(sed -n 's/^Environment=APP_PORT=//p' "$firewall_dropin" | tail -n1)"
  env_gateway="$(env_file_value .env GATEWAY_IP)"
  env_port="$(env_file_value .env APP_PORT)"
  if [[ -z "$env_gateway" || "$env_gateway" == none ]]; then
    # The installer refuses to install the firewall without a gateway: the way out is to switch it off.
    echo "note: the firewall is installed for gateway ${installed_gateway:-?}, but .env has no gateway (GATEWAY_IP=${env_gateway:-}), so people connect directly and the firewall drops them. Switch it off with:  sudo systemctl disable --now foodtracker-firewall  (this also removes its rules)." >&2
  elif [[ "$installed_gateway" != "$env_gateway" || "${installed_port:-8443}" != "${env_port:-8443}" ]]; then
    echo "note: the firewall lets in gateway ${installed_gateway:-?} on port ${installed_port:-8443}, but .env now says ${env_gateway} on port ${env_port:-8443}. Until you run  $(here_cmd 'sudo scripts/install-units.sh firewall')  requests through the new gateway are dropped." >&2
  fi
fi

TAG="$(git rev-parse --short=12 HEAD)"
if [[ -n "$(git status --porcelain -- .)" ]]; then
  TAG="${TAG}-dirty"
  echo "warning: the checkout has uncommitted changes; the image is tagged ${TAG}." >&2
fi
if [[ "$SCAN" == yes ]]; then
  echo "== Checking the npm packages (known vulnerabilities, provenance)"
  scripts/audit.sh || die "the package checks did not pass, so nothing was built or started. Read the output above (the running version is untouched). To deploy anyway, knowing the risk:  $(here_cmd './deploy.sh --no-scan')"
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
  scripts/trivy.sh "$TAG" || die "the image scan did not pass, so the new version was NOT started (the running version is untouched). Read the output above. To deploy anyway, knowing the risk:  $(here_cmd './deploy.sh --no-scan')"
fi
if [[ "$START" == no ]]; then
  echo "== Built and checked foodtracker-web:${TAG}; not started (--scan-only). Start it with:  $(here_cmd "IMAGE_TAG=${TAG} docker compose up -d --no-build")"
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
    echo "    $(here_cmd "IMAGE_TAG=${PREVIOUS} docker compose up -d --no-build")"
  elif [[ "$PREVIOUS" == "$TAG" && "$TAG" == *-dirty ]]; then
    # Two -dirty builds of one commit share a tag: this build replaced the image that was running, code changes included.
    echo "This -dirty build replaced the -dirty image of the same commit that was running, so there is no earlier image to go back to. Undo the uncommitted changes (or commit the ones you want) and run:  $(here_cmd './deploy.sh')"
  elif [[ "$PREVIOUS" == "$TAG" ]]; then
    echo "The same version was running before; only settings (.env) can have changed. To undo, put the old values back in .env and run:  $(here_cmd './deploy.sh')"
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
