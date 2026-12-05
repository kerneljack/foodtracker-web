#!/usr/bin/env bash
# Back up the database: a consistent online copy (SQLite's backup API, checked), taken out of the
# Docker volume into BACKUP_DIR on the server, pruned to the newest BACKUP_KEEP, and - the part that
# matters - copied OFF the machine when BACKUP_RSYNC_DEST is set (e.g. user@nas:/backups/foodtracker).
#
#   scripts/backup.sh
#
# Settings (environment): BACKUP_DIR (default /var/backups/foodtracker), BACKUP_KEEP (default 14),
# BACKUP_RSYNC_DEST (unset = no copy off the machine, and the script says so).
# Schedule it with deploy/foodtracker-backup.timer. To restore: scripts/restore.sh <file>.
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-/var/backups/foodtracker}"
KEEP="${BACKUP_KEEP:-14}"
NAME="foodtracker-$(date -u +%Y%m%dT%H%M%SZ).db"

umask 077
mkdir -p "$BACKUP_DIR"

docker compose exec -T app node src/server/backup.ts "/data/backups/$NAME"
docker compose cp "app:/data/backups/$NAME" "$BACKUP_DIR/$NAME"
docker compose exec -T app rm -f "/data/backups/$NAME"   # the copy on the volume would die with the volume anyway
[[ -s "$BACKUP_DIR/$NAME" ]] || { echo "backup: the copy on the host is empty" >&2; exit 1; }

# Keep the newest $KEEP; the 'ls -t' order is newest first.
ls -1t "$BACKUP_DIR"/foodtracker-*.db | tail -n +"$((KEEP + 1))" | xargs -r rm -f --

if [[ -n "${BACKUP_RSYNC_DEST:-}" ]]; then
  rsync -a --partial -e ssh -- "$BACKUP_DIR/$NAME" "$BACKUP_RSYNC_DEST/"
  echo "backup: $BACKUP_DIR/$NAME, and copied to $BACKUP_RSYNC_DEST"
else
  echo "backup: $BACKUP_DIR/$NAME" >&2
  echo "WARNING: BACKUP_RSYNC_DEST is not set, so this backup exists ONLY on this machine. Set it to copy backups elsewhere." >&2
fi
