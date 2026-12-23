#!/bin/sh
set -eu
# The predeployment container uses the owner login. Keep it and any worker
# credentials out of the web process, including the environment of child tools.
unset STAGING_ROLLOUT_BACKUP_KEY STAGING_OWNER_DATABASE_URL STAGING_ADMIN_PASSWORD STAGING_ADMIN_EMAIL
unset RECOVERY_GMAIL_CLIENT_ID RECOVERY_GMAIL_CLIENT_SECRET RECOVERY_GMAIL_REFRESH_TOKEN RESEND_API_KEY
test "${RAILWAY_VOLUME_MOUNT_PATH:-}" = /app/storage
mountpoint -q /app/storage || { echo 'Private media volume missing.' >&2; exit 1; }
umask 077
# Retire only this one-off root-owned cutover archive. Recheck on wake
# because Railway can pause the service during the 24-hour retention window.
archive=/app/storage/.rollout-8774751/staging.dump.gcm
if [ -f "$archive" ] && [ ! -L "$archive" ] && [ ! -L "${archive%/*}" ]; then
  delay=$(($(stat -c %Y "$archive") + 86400 - $(date +%s)))
  if [ "$delay" -le 0 ]; then
    rm -f -- "$archive"
  else
    env -i PATH=/usr/bin:/bin sh -c 'sleep "$1" && rm -f -- "$2"' cleanup "$delay" "$archive" &
  fi
fi
install -d -m 0700 -o node -g node /app/storage/listings
exec setpriv --reuid=node --regid=node --init-groups --no-new-privs node --import tsx scripts/staging-web.ts
