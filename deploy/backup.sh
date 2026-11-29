#!/usr/bin/env bash
# Nightly SQLite backup. Keeps the last 30 days.
# Add to crontab (sudo crontab -u tuition -e):
#   30 2 * * * /opt/tuition-app/deploy/backup.sh
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/tuition-app}"
DB="${DATA_DIR:-$APP_DIR/data}/tuition.db"
OUT="$APP_DIR/backups"
mkdir -p "$OUT"
STAMP=$(date +%F)
# Uses the app's own driver so no extra packages are needed; safe while the app is running.
cd "$APP_DIR"
node -e "require('better-sqlite3')(process.argv[1], { readonly: true }).backup(process.argv[2]).then(() => console.log('ok'))" "$DB" "$OUT/tuition-$STAMP.db"
gzip -f "$OUT/tuition-$STAMP.db"
find "$OUT" -name 'tuition-*.db.gz' -mtime +30 -delete
