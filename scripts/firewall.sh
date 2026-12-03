#!/usr/bin/env bash
# Firewall rules for the FoodTracker container on the Raspberry Pi (DEPLOYMENT-CHECKLIST.md,
# docs/adr/0009 "Network topology"). Docker's own rules bypass ufw, so these go in the DOCKER-USER
# chain, which Docker consults first and never rewrites.
#
#   sudo GATEWAY_IP=192.168.1.10 scripts/firewall.sh apply     # install (safe to repeat)
#   sudo scripts/firewall.sh remove                            # take the rules out again
#   sudo scripts/firewall.sh status                            # show them
#   GATEWAY_IP=192.168.1.10 DRY_RUN=1 scripts/firewall.sh apply   # print what it would do, change nothing
#
# What "apply" enforces, in one chain (FOODTRACKER) that DOCKER-USER jumps to first:
#   1. replies to connections that are already open are let through,
#   2. traffic inside the app's own network is let through,
#   3. OUTBOUND: anything else leaving the app's network is dropped. The server never calls out: the barcode lookup is made
#      by the BROWSER, straight to world.openfoodfacts.org (docs/adr/0010), so no exception is needed here.
#   4. INBOUND: new connections to the app port are accepted only from the gateway,
#   5. anything else trying to enter the app's network is dropped (other LAN hosts, other ports).
# Connections from the Pi itself (e.g. `curl https://<pi-ip>:8443/api/health` to test) do not pass
# through this chain and keep working.
#
# Install as a service so the rules survive reboots and Docker restarts: deploy/foodtracker-firewall.service.
set -euo pipefail

CHAIN="FOODTRACKER"
BRIDGE="${BRIDGE:-br-foodtracker}"   # fixed in docker-compose.yml (networks.foodtracker.driver_opts)
PORT="${APP_PORT:-8443}"
GATEWAY_IP="${GATEWAY_IP:-}"
DRY_RUN="${DRY_RUN:-}"

run() {
  if [[ -n "$DRY_RUN" ]]; then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}

# Quiet check: does this iptables rule already exist?
exists() {
  if [[ -n "$DRY_RUN" ]]; then return 1; fi
  iptables -C "$@" 2>/dev/null
}

need_gateway() {
  if [[ -z "$GATEWAY_IP" ]]; then
    echo "Set GATEWAY_IP to the Nginx gateway's LAN address, e.g.  GATEWAY_IP=192.168.1.10 $0 apply" >&2
    exit 2
  fi
  # a plain IPv4 address: the chain compares it as the connection's source
  if ! [[ "$GATEWAY_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
    echo "GATEWAY_IP must be an IPv4 address (got '$GATEWAY_IP')." >&2
    exit 2
  fi
  if ! [[ "$PORT" =~ ^[0-9]{1,5}$ ]]; then
    echo "APP_PORT must be a port number (got '$PORT')." >&2
    exit 2
  fi
}

require_root() {
  if [[ -z "$DRY_RUN" && "$(id -u)" -ne 0 ]]; then
    echo "Run as root (sudo)." >&2
    exit 1
  fi
}

apply() {
  need_gateway
  require_root
  if [[ -z "$DRY_RUN" ]] && ! iptables -nL DOCKER-USER >/dev/null 2>&1; then
    echo "The DOCKER-USER chain does not exist: start Docker first." >&2
    exit 1
  fi

  # (Re)create our chain empty, then fill it; the jump from DOCKER-USER is added once, at the top.
  if [[ -n "$DRY_RUN" ]] || ! iptables -nL "$CHAIN" >/dev/null 2>&1; then
    run iptables -N "$CHAIN"
  else
    run iptables -F "$CHAIN"
  fi
  run iptables -A "$CHAIN" -i "$BRIDGE" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  run iptables -A "$CHAIN" -i "$BRIDGE" -o "$BRIDGE" -j RETURN
  run iptables -A "$CHAIN" -i "$BRIDGE" -j DROP
  run iptables -A "$CHAIN" -o "$BRIDGE" -p tcp --dport "$PORT" -s "$GATEWAY_IP" -j RETURN
  run iptables -A "$CHAIN" -o "$BRIDGE" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  run iptables -A "$CHAIN" -o "$BRIDGE" -j DROP

  if ! exists DOCKER-USER -j "$CHAIN"; then
    run iptables -I DOCKER-USER 1 -j "$CHAIN"
  fi
  echo "FoodTracker firewall: inbound to port $PORT only from $GATEWAY_IP; outbound from $BRIDGE blocked."
}

remove() {
  require_root
  while exists DOCKER-USER -j "$CHAIN"; do
    run iptables -D DOCKER-USER -j "$CHAIN"
  done
  if [[ -n "$DRY_RUN" ]] || iptables -nL "$CHAIN" >/dev/null 2>&1; then
    run iptables -F "$CHAIN"
    run iptables -X "$CHAIN"
  fi
  echo "FoodTracker firewall rules removed."
}

status() {
  require_root
  iptables -nvL DOCKER-USER
  iptables -nvL "$CHAIN" 2>/dev/null || echo "(chain $CHAIN does not exist: rules are not installed)"
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *)
    sed -n '2,/^set -euo/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//' >&2
    exit 2
    ;;
esac
