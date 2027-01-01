#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Runs ON the CloudPanel server as the site user. GitHub Actions uploads an
# artifact to ~/incoming/ and then runs:   bash -s <api|web> <revision> < this file
#
#   api  (user dulanone-api, api.dulanone.com -> 127.0.0.1:4010)
#        ~/dulanone/.env        backend configuration (created once by hand)
#        ~/dulanone/storage     uploaded files
#        ~/dulanone/releases/   one folder per revision, ~/dulanone/current -> active
#   web  (user dulanone, dulanone.com -> 127.0.0.1:4011)
#        ~/dulanone-web/releases/, ~/dulanone-web/current -> active
#
# Processes run under PM2 (installed per user); an @reboot crontab entry
# restores them after a server restart. Keeps the last 5 releases.
# -----------------------------------------------------------------------------
set -euo pipefail
ROLE="${1:?role api|web}"
REV="${2:?revision}"

export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
command -v node >/dev/null || { echo "node not found for $(whoami)" >&2; exit 2; }
command -v pm2 >/dev/null || npm install -g pm2 --no-audit --no-fund --loglevel=error

log() { printf '\n[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }

case "$ROLE" in
  api) BASE="$HOME/dulanone";     NAME="dulanone-api"; PORT=4010 ;;
  web) BASE="$HOME/dulanone-web"; NAME="dulanone-web"; PORT=4011 ;;
  *) echo "Unknown role $ROLE" >&2; exit 64 ;;
esac

ARTIFACT="$HOME/incoming/$ROLE-artifact.tgz"
RELEASE="$BASE/releases/$REV"
[ -s "$ARTIFACT" ] || { echo "Missing $ARTIFACT" >&2; exit 6; }
[ "$(tar -xOzf "$ARTIFACT" REVISION | tr -d '\r\n')" = "$REV" ] || { echo "Artifact revision mismatch" >&2; exit 6; }
if [ "$ROLE" = api ] && [ ! -f "$BASE/.env" ]; then echo "Missing $BASE/.env — server not provisioned." >&2; exit 2; fi

exec 9>"$BASE.deploy.lock"; flock -n 9 || { echo "Another deploy is running." >&2; exit 3; }

log "Extracting $ROLE release $REV"
rm -rf "$RELEASE"; mkdir -p "$RELEASE"
tar -xzf "$ARTIFACT" --no-same-owner -C "$RELEASE"

if [ "$ROLE" = api ]; then
  mkdir -p "$BASE/storage"
  export DOTENV_CONFIG_PATH="$BASE/.env"
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$BASE/.env" | head -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//')"
  export DATABASE_URL
  # Pending migrations: back up first. If the backup fails, the deploy stops here and the running version stays as it is.
  if ! (cd "$RELEASE/backend" && node node_modules/prisma/build/index.js migrate status >/dev/null 2>&1); then
    mkdir -p "$BASE/backups"; chmod 700 "$BASE/backups"
    BACKUP="$BASE/backups/before-$REV-$(date '+%Y%m%d-%H%M%S').sql.gz"
    log "Database: backup to $BACKUP"
    db() { node -e 'const u = new URL(process.env.DATABASE_URL); process.stdout.write(decodeURIComponent({ host: u.hostname, port: u.port || "3306", user: u.username, pass: u.password, name: u.pathname.slice(1) }[process.argv[1]]))' "$1"; }
    (umask 077; MYSQL_PWD="$(db pass)" mysqldump --single-transaction --no-tablespaces -h "$(db host)" -P "$(db port)" -u "$(db user)" "$(db name)" | gzip > "$BACKUP")
    [ "$(gzip -dc "$BACKUP" | tail -n 1 | grep -c 'Dump completed')" = 1 ] || { echo "Database backup is incomplete; nothing was changed." >&2; exit 5; }
    log "Backup complete ($(du -h "$BACKUP" | cut -f1))"
  fi
  log "Database: apply migrations"
  (cd "$RELEASE/backend" && node node_modules/prisma/build/index.js migrate deploy)
  log "Seeding reference data (idempotent)"
  (cd "$RELEASE/backend" && node dist/seed/seed.js)
  SCRIPT="$BASE/current/backend/dist/server.js"; CWD="$BASE/current/backend"
else
  SCRIPT="$BASE/current/web.cjs"; CWD="$BASE/current"
fi

log "Activating release"
ln -sfn "$RELEASE" "$BASE/current.new" && mv -Tf "$BASE/current.new" "$BASE/current"

cat > "$BASE/ecosystem.config.cjs" <<EOF
module.exports = { apps: [{
  name: '$NAME', script: '$SCRIPT', cwd: '$CWD', instances: 1, exec_mode: 'fork',
  max_memory_restart: '700M', time: true,
  env: { NODE_ENV: 'production', PORT: '$PORT', DOTENV_CONFIG_PATH: '$BASE/.env' },
}] };
EOF
pm2 startOrReload "$BASE/ecosystem.config.cjs" --update-env
pm2 save --force >/dev/null

# Restore PM2 processes after a reboot (user crontab; no root needed).
NODE_BIN="$(dirname "$(command -v node)")"
CRON_LINE="@reboot PATH=$NODE_BIN:/usr/bin:/bin $NODE_BIN/pm2 resurrect >/dev/null 2>&1"
{ { crontab -l 2>/dev/null || true; } | { grep -v 'pm2 resurrect' || true; }; echo "$CRON_LINE"; } | crontab -

log "Health check"
URL="http://127.0.0.1:$PORT/"; [ "$ROLE" = api ] && URL="http://127.0.0.1:$PORT/api/health/ready"
ok=""
for _ in $(seq 1 15); do curl -fsS --max-time 10 "$URL" >/dev/null 2>&1 && { ok=1; break; }; sleep 2; done
[ -n "$ok" ] || { echo "Health check FAILED: $URL"; pm2 logs "$NAME" --lines 60 --nostream; exit 4; }

ls -1dt "$BASE"/releases/* | tail -n +6 | xargs -r rm -rf
rm -f "$ARTIFACT"
log "$NAME is live (revision $REV)"
