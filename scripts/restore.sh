#!/usr/bin/env bash
# Restore the database from a backup made by scripts/backup.sh. This REPLACES every user's data.
#
#   scripts/restore.sh /var/backups/foodtracker/foodtracker-20261012T031500Z.db
#
# It stops the app, keeps what is there as /data/backups/before-restore-<time>.db inside the volume,
# puts the backup in place (checked first; with the app image's own unprivileged user and hardening,
# via `docker compose run`, the file passed in on standard input), and starts the app again. Starting runs any pending migrations.
set -euo pipefail

FILE="${1:-}"
[[ -n "$FILE" ]] || { echo "Usage: $0 <backup-file.db> [--yes]" >&2; exit 2; }
if [[ ! -f "$FILE" ]]; then
  # Backups are private (an owner-only folder and files), so a user who does not own them cannot even see them, which looks
  # exactly like "no such file".
  echo "restore: cannot find or read '$FILE'." >&2
  echo "If it exists, it probably belongs to another user (backups are private): run this as the user who owns them." >&2
  exit 2
fi
if [[ ! -r "$FILE" ]]; then
  # Checked here, before the app is stopped: a backup copied back with sudo belongs to root and is private to it.
  echo "restore: '$FILE' exists but you cannot read it (it belongs to $(stat -c '%U' "$FILE"), mode $(stat -c '%a' "$FILE"))." >&2
  echo "Give it to yourself first (sudo chown \"\$USER\" '$FILE'), or run this as the user who owns it. Nothing was changed." >&2
  exit 2
fi
FILE="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"
# Only now move to the repository root (for docker compose): a relative backup path was resolved from where you started.
cd "$(dirname "$0")/.."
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
  keep="/data/backups/before-restore-$(date -u +%Y%m%dT%H%M%SZ).db"
  cp -p /data/foodtracker.db "$keep" || { rm -f "$keep"; echo "Could not make the safety copy (is the volume full?). Nothing was changed." >&2; exit 1; }
  # After an unclean stop the latest changes may still be in the write-ahead log: fold it into the copy, so the copy is complete on its own.
  # Best effort: an unclean stop is also how a database gets damaged, and that must never stop the restore. Then the log stays beside it.
  if [ -f /data/foodtracker.db-wal ]; then
    cp -p /data/foodtracker.db-wal "$keep-wal" || { rm -f "$keep" "$keep-wal"; echo "Could not make the safety copy (is the volume full?). Nothing was changed." >&2; exit 1; }
    if ! node -e 'const D=require("better-sqlite3");const d=new D(process.argv[1],{fileMustExist:true});d.pragma("journal_mode = DELETE");d.close()' "$keep"; then
      echo "Note: the current database could not be opened (it may be damaged), so its write-ahead log is kept beside the safety copy: $keep-wal" >&2
    fi
  fi
fi
echo "Replacing the database now."
rm -f /data/foodtracker.db /data/foodtracker.db-wal /data/foodtracker.db-shm
mv /data/restore-incoming.db /data/foodtracker.db
SCRIPT
)

# Use the image that is running now (deploy.sh tags each build with its commit; .env's IMAGE_TAG is only a fallback for building by hand).
running="$(docker inspect --format '{{.Config.Image}}' foodtracker 2>/dev/null | sed 's/^.*://' || true)"
[[ -n "$running" ]] || { echo "restore: the foodtracker container is not running, so its image is unknown. Start it (./deploy.sh) and try again." >&2; exit 2; }
export IMAGE_TAG="$running"
echo "Restoring with the running image foodtracker-web:$IMAGE_TAG"

docker compose stop app
# (`docker compose start app` restarts the stopped container as it was; `up` would read IMAGE_TAG from .env, not the version running.)
# The commands printed below are complete (they change to this folder first) and their paths are quoted for pasting.
trap 'echo "restore FAILED, and the app is stopped. Unless the line \"Replacing the database now.\" appears above, your current data was not changed: start the app again with   cd $(printf %q "$PWD") && docker compose start app
If that line does appear, do not start the app: run the same restore again (cd $(printf %q "$PWD") && scripts/restore.sh $(printf %q "$FILE")). Your previous database is kept in the volume as /data/backups/before-restore-<time>.db, and the backup you gave is unchanged." >&2' ERR
docker compose run --rm --no-deps -T --entrypoint sh app -c "$INSIDE" < "$FILE"
trap - ERR
docker compose up -d --no-build
echo "Restored from $FILE. Accounts and passwords are now exactly as they were in that backup (an account deleted since then is back; a password changed since then is the old one again)."
echo "Check the app, then the safety copy can be deleted: /data/backups/before-restore-* (inside the volume)"
