#!/bin/sh
set -eu
# The predeployment container uses the owner login. Keep it and any worker
# credentials out of the web process, including the environment of child tools.
unset STAGING_OWNER_DATABASE_URL STAGING_ADMIN_PASSWORD STAGING_ADMIN_EMAIL
unset RECOVERY_GMAIL_CLIENT_ID RECOVERY_GMAIL_CLIENT_SECRET RECOVERY_GMAIL_REFRESH_TOKEN RESEND_API_KEY
test "${RAILWAY_VOLUME_MOUNT_PATH:-}" = /app/storage
mountpoint -q /app/storage || { echo 'Private media volume missing.' >&2; exit 1; }
umask 077
install -d -m 0700 -o node -g node /app/storage/listings /app/storage/handoff-videos
exec setpriv --reuid=node --regid=node --init-groups --no-new-privs node --import tsx scripts/staging-web.ts
