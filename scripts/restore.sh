#!/usr/bin/env bash
# Restore the database from a backup made by scripts/backup.sh. This REPLACES every user's data.
#
#   scripts/restore.sh /var/backups/foodtracker/foodtracker-20261012T031500Z.db
#
# It stops the app, keeps what is there as /data/backups/before-restore-<time>.db inside the volume,
# puts the backup in place (checked first; with the app image's own unprivileged user and hardening,
# via `docker compose run`, the file passed in on standard input), and starts the app again. Starting runs any pending migrations.
set -euo pipefail
cd "$(dirname "$0")/.."

FILE="${1:-}"
[[ -n "$FILE" ]] || { echo "Usage: $0 <backup-file.db> [--yes]" >&2; exit 2; }
if [[ ! -f "$FILE" ]]; then
  # Backups are private (owner-only folder and files): when scripts/backup.sh ran as root, a normal user
  # cannot even see them, which looks exactly like "no such file".
  echo "restore: cannot find or read '$FILE'." >&2
  echo "If it exists, it probably belongs to root (backups are private): run this script with sudo." >&2
  exit 2
fi
FILE="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"
if [[ "${2:-}" != "--yes" ]]; then
  read -r -p "Replace ALL data with $FILE ? Type 'restore' to continue: " answer
  [[ "$answer" == "restore" ]] || { echo "Cancelled."; exit 1; }
fi

# What runs INSIDE the container (as its unprivileged user). The backup arrives on standard input:
# it is a private file (root-only), which the container's user could not read if it were mounted.
# Order matters: the new file is written beside the old one and CHECKED first, so a bad or truncated
# backup stops here with the current data untouched.
INSIDE=$(cat <<'SCRIPT'
set -e
trap 'rm -f /data/restore-incoming.db' EXIT
cat > /data/restore-incoming.db
chmod 600 /data/restore-incoming.db
node src/server/restoreCheck.ts /data/restore-incoming.db   # integrity, migration history and the exact schema (no extra triggers, views or tables)
node -e 'try{const D=require("better-sqlite3");const d=new D("/data/restore-incoming.db",{fileMustExist:true});const n=d.prepare("DELETE FROM sessions").run().changes;d.close();console.log("Signed out "+n+" saved session(s): everyone signs in again after a restore, so a session ended since the backup stays ended.")}catch(e){console.error("Could not clear the saved sessions ("+e.message+"). Nothing was changed.");process.exit(1)}'
if [ -f /data/foodtracker.db ]; then
  mkdir -p /data/backups
  cp -p /data/foodtracker.db "/data/backups/before-restore-$(date -u +%Y%m%dT%H%M%SZ).db"
fi
rm -f /data/foodtracker.db /data/foodtracker.db-wal /data/foodtracker.db-shm
mv /data/restore-incoming.db /data/foodtracker.db
SCRIPT
)

docker compose stop app
trap 'echo "restore FAILED. The app is stopped. If the message above says the backup was rejected, your current data was not touched: start the app again with   docker compose up -d --no-build" >&2' ERR
docker compose run --rm --no-deps -T --entrypoint sh app -c "$INSIDE" < "$FILE"
trap - ERR
docker compose up -d --no-build
echo "Restored from $FILE. Accounts and passwords are now exactly as they were in that backup (an account deleted since then is back; a password changed since then is the old one again)."
echo "Check the app, then the safety copy can be deleted: /data/backups/before-restore-*.db"
