#!/usr/bin/env bash
# Scans the built FoodTracker image for known vulnerabilities in its OS packages and Node runtime with Trivy (free, no account),
# the way DEPLOYMENT-CHECKLIST.md describes: the image is saved to a tar file and scanned from there, so the Docker socket is never
# handed to the scanner. Usage, on the server after ./deploy.sh:
#
#   scripts/trivy.sh                  # scans the newest foodtracker-web image
#   scripts/trivy.sh <tag>            # a specific tag (deploy.sh tags with the git commit)
#   SEVERITY=HIGH,CRITICAL,MEDIUM scripts/trivy.sh
#
# The Trivy image is pinned by version AND digest. NEVER use aquasec/trivy:latest or any unpinned tag: in March 2026 that tag and versions
# 0.69.4-0.69.6 were replaced with credential-stealing images (CVE-2026-33634, GHSA-69fq-xp46-6x23). Bump version and digest together,
# after comparing the digest with a second source (the same tag on ghcr.io/aquasecurity/trivy).
# It downloads its own vulnerability database (a few hundred MB) and uses memory: run it when the app is quiet.
# Exit status: 0 = nothing found at the chosen severities (unfixed ones are ignored), 1 = something found, 2 = could not run.
set -euo pipefail

TRIVY='aquasec/trivy:0.76.0@sha256:2416d1f74045b57274df1a340eee6b510cacd73c66a6ccb8da092b117eb7d222'
SEVERITY="${SEVERITY:-HIGH,CRITICAL}"

tag="${1:-}"
if [[ -z "$tag" ]]; then
  tag="$(docker image ls foodtracker-web --format '{{.Tag}}' | grep -v '^<none>$' | head -n1 || true)"
fi
if [[ -z "$tag" ]]; then echo "No foodtracker-web image found: run ./deploy.sh first." >&2; exit 2; fi
image="foodtracker-web:$tag"
docker image inspect "$image" >/dev/null 2>&1 || { echo "No such image: $image" >&2; exit 2; }

# The image tar is several hundred MB: keep it on disk (/var/tmp), not in /tmp, which Debian 13 keeps in memory. TMPDIR overrides.
work="$(mktemp -d -p "${TMPDIR:-/var/tmp}")"
trap 'rm -rf "$work"' EXIT
echo "Saving $image ..."
docker save "$image" -o "$work/image.tar"
echo "Scanning $image for $SEVERITY (unfixed vulnerabilities are ignored) ..."
docker run --rm -v "$work":/work:ro -v trivy-cache:/root/.cache "$TRIVY" image --input /work/image.tar --severity "$SEVERITY" --ignore-unfixed --exit-code 1
echo "Trivy found nothing at $SEVERITY in $image."
