#!/usr/bin/env bash
# Installs the systemd units for the firewall rules and/or the nightly backup, pointing at the checkout this script is in (or --dir), so the
# repository can live anywhere on the machine.
#
#   sudo scripts/install-units.sh firewall                       # GATEWAY_IP (and APP_PORT) are read from .env
#   sudo scripts/install-units.sh firewall --gateway 192.0.2.10 --port 8443
#   sudo scripts/install-units.sh backup --rsync user@nas:/backups/foodtracker
#   sudo scripts/install-units.sh all                            # both
#   scripts/install-units.sh --dry-run firewall                  # show what would be written, change nothing
#   sudo scripts/install-units.sh --dir /srv/foodtracker backup  # a checkout other than the one this script is in
#
# What it does: copies deploy/foodtracker-*.service (and the timer) to /etc/systemd/system with the placeholders filled in, writes the
# settings as a drop-in (/etc/systemd/system/<unit>.service.d/10-foodtracker.conf), reloads systemd and enables the unit now and at boot.
# Safe to repeat. To undo: sudo systemctl disable --now foodtracker-firewall (this also removes the rules) and delete the files.
#
# Privileges (independent audit 2026-12-01): nothing that runs as root is left in the checkout, which its owner and maybe others can edit.
#   firewall  needs root (iptables), so scripts/firewall.sh is COPIED to a root-owned /usr/local/sbin/foodtracker-firewall and the unit
#             runs that copy. Re-run this installer after changing scripts/firewall.sh.
#   backup    runs as the user who owns the checkout (who must be in the docker group), never as root; its backup folder
#             (/var/backups/foodtracker) is given to that user, mode 0700.
# Testing hooks: SYSTEMD_DIR and SBIN_DIR (where to write) and SKIP_SYSTEMCTL=1 (no systemctl, no ownership changes, no docker-group
# check); with those set, root is not needed.
set -euo pipefail

SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
SBIN_DIR="${SBIN_DIR:-/usr/local/sbin}"
BACKUP_DIR="/var/backups/foodtracker"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dir="$here"
gateway="" port="" rsync_dest="" dry="" what=""

die() { echo "install-units: $*" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)       dir="${2:?--dir needs a folder}"; shift 2 ;;
    --gateway)   gateway="${2:?--gateway needs an IPv4 address}"; shift 2 ;;
    --port)      port="${2:?--port needs a number}"; shift 2 ;;
    --rsync)     rsync_dest="${2:?--rsync needs a destination such as user@nas:/backups/foodtracker}"; shift 2 ;;
    --dry-run)   dry=1; shift ;;
    -h|--help)   sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 0 ;;
    firewall|backup|all) what="$1"; shift ;;
    *)           die "unknown argument '$1' (see --help)" ;;
  esac
done
[[ -n "$what" ]] || die "say what to install: firewall, backup or all (see --help)"

dir="$(cd "$dir" 2>/dev/null && pwd)" || die "no such folder: $dir"
[[ -x "$dir/scripts/firewall.sh" && -f "$dir/docker-compose.yml" && -d "$dir/deploy" ]] || die "$dir does not look like a FoodTracker checkout (scripts/firewall.sh, docker-compose.yml and deploy/ are expected)."
# systemd unit lines split on spaces and expand some characters: keep the path plain
[[ "$dir" =~ ^[A-Za-z0-9._/+@-]+$ ]] || die "the folder '$dir' contains a space or an unusual character; use a path of letters, digits and . _ / + @ - only."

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
env_value() { env_file_value "$dir/.env" "$1"; }

run() { if [[ -n "$dry" ]]; then printf '+ %s\n' "$*"; else "$@"; fi; }
if [[ -z "$dry" && -z "${SKIP_SYSTEMCTL:-}" && "$(id -u)" -ne 0 ]]; then die "run as root (sudo), or add --dry-run to see what would happen."; fi

owner="$(stat -c '%U' "$dir")"
[[ "$owner" =~ ^[a-z_][a-z0-9_.-]*$ ]] || die "the checkout's owner '$owner' is not a plain user name."
firewall_bin="$SBIN_DIR/foodtracker-firewall"

write_unit() { # $1 = file name under deploy/
  local out="$SYSTEMD_DIR/$1"
  if [[ -n "$dry" ]]; then echo "+ write $out (from deploy/$1; checkout $dir, user $owner, firewall $firewall_bin)"; return; fi
  mkdir -p "$SYSTEMD_DIR"
  sed -e "s#@APP_DIR@#$dir#g" -e "s#@APP_USER@#$owner#g" -e "s#@FIREWALL@#$firewall_bin#g" "$dir/deploy/$1" > "$out"
  chmod 644 "$out"
  echo "wrote $out"
}

test_mode() { [[ -n "${SKIP_SYSTEMCTL:-}" ]]; }

write_dropin() { # $1 = unit name, rest = Environment lines (NAME=value)
  local unit="$1"; shift
  [[ $# -gt 0 ]] || return 0
  local d="$SYSTEMD_DIR/$unit.d"
  if [[ -n "$dry" ]]; then echo "+ write $d/10-foodtracker.conf with: $*"; return; fi
  mkdir -p "$d"
  chmod 755 "$d"   # readable whatever root's umask: deploy.sh, run as the ordinary user, compares it with .env
  { echo "[Service]"; for e in "$@"; do echo "Environment=$e"; done; } > "$d/10-foodtracker.conf"
  chmod 644 "$d/10-foodtracker.conf"
  echo "wrote $d/10-foodtracker.conf"
}

systemctl_() { if [[ -n "${SKIP_SYSTEMCTL:-}" ]]; then return 0; fi; run systemctl "$@"; }

install_firewall() {
  local g="${gateway:-$(env_value GATEWAY_IP)}" p="${port:-$(env_value APP_PORT)}"
  [[ -n "$g" && "$g" != none ]] || die "no gateway address: pass --gateway <the Nginx machine's LAN IP> or set GATEWAY_IP in $dir/.env (the firewall is for setups with a gateway)."
  [[ "$g" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "the gateway must be an IPv4 address (got '$g')."
  [[ -z "$p" || "$p" =~ ^[0-9]{1,5}$ ]] || die "the port must be a number (got '$p')."
  # a root-owned copy for the root service to run: the checkout's own file can be changed by its owner without root
  if [[ -n "$dry" ]]; then echo "+ install -m 0755 scripts/firewall.sh $firewall_bin (owned by root)";
  else
    mkdir -p "$SBIN_DIR"
    if test_mode; then install -m 0755 "$dir/scripts/firewall.sh" "$firewall_bin"; else install -o root -g root -m 0755 "$dir/scripts/firewall.sh" "$firewall_bin"; fi
    echo "copied scripts/firewall.sh to $firewall_bin"
  fi
  write_unit foodtracker-firewall.service
  write_dropin foodtracker-firewall.service "GATEWAY_IP=$g" ${p:+"APP_PORT=$p"}
  systemctl_ daemon-reload
  systemctl_ enable --now foodtracker-firewall.service || { echo "The unit did not start: see  sudo journalctl -u foodtracker-firewall.service -n 30" >&2; exit 1; }
  echo "Firewall installed (gateway $g). The service runs $firewall_bin, a root-owned copy of scripts/firewall.sh:"
  echo "a service that runs as root must not run a file in your home folder, which anything running as you could change."
  echo "Check the rules with:  sudo $firewall_bin status"
  echo "After changing scripts/firewall.sh (e.g. after a git pull that changes it), run this installer again to update the copy."
}

install_backup() {
  local r="${rsync_dest:-$(env_value BACKUP_RSYNC_DEST)}"
  [[ -z "$r" || "$r" =~ ^[A-Za-z0-9._@:/+~-]+$ ]] || die "the --rsync destination has an unusual character: '$r'."
  # The backup runs as the checkout's owner. A checkout owned by root (e.g. cloned with sudo) would make it run as root, which is
  # exactly what this installer exists to avoid: refuse, and say how to fix it.
  [[ "$owner" != root ]] || die "the checkout $dir belongs to root, so the backup would run as root. Give it to the user who runs the app (sudo chown -R <user>: $dir) and run this again."
  if ! test_mode && ! id -nG "$owner" | tr ' ' '\n' | grep -qx docker; then
    die "the backup runs as the checkout's owner '$owner', who is not in the docker group. Add them (sudo usermod -aG docker $owner) or run the installer from a checkout owned by a user who is."
  fi
  if [[ -n "$dry" ]]; then echo "+ install -d -o $owner -m 0700 $BACKUP_DIR";
  elif ! test_mode; then
    install -d -m 0700 "$BACKUP_DIR"
    chown -R "$owner:" "$BACKUP_DIR"
    echo "$BACKUP_DIR now belongs to $owner (mode 0700)"
  fi
  write_unit foodtracker-backup.service
  write_unit foodtracker-backup.timer
  write_dropin foodtracker-backup.service ${r:+"BACKUP_RSYNC_DEST=$r"}
  [[ -n "$r" ]] || echo "warning: no --rsync destination: backups stay on this machine only (a backup that does not leave the machine is not much of a backup)." >&2
  systemctl_ daemon-reload
  systemctl_ enable --now foodtracker-backup.timer
  echo "Backup timer installed for $dir. Next runs:  systemctl list-timers foodtracker-backup.timer"
}

case "$what" in
  firewall) install_firewall ;;
  backup)   install_backup ;;
  all)      install_firewall; install_backup ;;
esac
