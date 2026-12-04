#!/usr/bin/env bash
# One command release on the server: bash /var/www/crawlup/deploy/aws/deploy.sh
# Same values as .github/workflows/deploy.yml. Do not type VITE_* values by hand: a wrong API host (https://crawlup.in) broke the apps once.
set -euo pipefail
APP=/var/www/crawlup
ORIGIN=https://tenant.crawlup.in

cd "$APP"
git fetch origin && git reset --hard origin/main

(cd backend && npm ci --omit=dev && npm run migrate)

# Host app: no VITE_* override, it reads owner-web/.env.production (VITE_API_BASE_URL=https://api.crawlup.in).
(cd owner-web && npm ci && npm run build)

# Renter app: built for /my/, same origin API.
(cd tenant-web && npm ci && VITE_API_BASE_URL="$ORIGIN" VITE_BASE_PATH=/my/ VITE_OWNER_APP_URL="$ORIGIN" npm run build)
mkdir -p "$APP/my" && rsync -a --delete tenant-web/dist/ "$APP/my/"

# Verify no built file points at the company site as an API.
if grep -rqE "https://(www\.)?crawlup\.in/api" owner-web/dist/assets tenant-web/dist/assets; then
  echo "ERROR: a build calls https://crawlup.in/api (company site). Not restarting." >&2; exit 1
fi

pm2 restart crawlup-ocr --update-env || echo "crawlup-ocr not in PM2, skipped"
pm2 restart crawlup-api --update-env
pm2 status
