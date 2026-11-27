#!/usr/bin/env bash
# Builds the three upload bundles for the MilesWeb cPanel deploy (docs/DEPLOY_CPANEL.md) into deploy/dist-cpanel/:
#   rentos-api.zip        backend for the cPanel Node.js App at api.crawlup.in
#   tenant-app.zip        owner-web build for tenant.crawlup.in (contents of dist, index.html at the zip root)
#   crawlup-site.zip      company site build for crawlup.in (contents of dist, index.html at the zip root)
# Runs only on your Mac. Reads no secret and writes none. Usage: scripts/build-cpanel.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
OUT="$ROOT/deploy/dist-cpanel"
APP_ORIGIN="https://tenant.crawlup.in"
API_ORIGIN="https://api.crawlup.in"

case "$(node -v)" in v22.*) ;; *) echo "ERROR: Node 22 is required (found $(node -v))." >&2; exit 1 ;; esac

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
rm -rf "$OUT"; mkdir -p "$OUT"

# ---- 1. backend --------------------------------------------------------------------------------------------------------------
echo "== backend: rentos-api.zip"
B="$STAGE/rentos-api"
mkdir -p "$B/database" "$B/scripts"
cp "$ROOT/backend/app.js" "$ROOT/backend/package.json" "$ROOT/backend/package-lock.json" "$B/"
cp -R "$ROOT/backend/src" "$B/src"
# Seed scripts create known accounts or wipe data: never on a server.
rm -f "$B/src/db/seed.js" "$B/src/db/seed_stress.js" "$B/src/db/seed_tenancy.js"
cp -R "$ROOT/database/migrations" "$B/database/migrations"
cp "$ROOT/scripts/backup.sh" "$B/scripts/backup.sh"
cp "$ROOT/deploy/cpanel/env.production.example" "$B/.env.production.example"
find "$B" \( -name '*.map' -o -name '*.log' -o -name '.DS_Store' -o -name '._*' -o -name '.env' \) -delete
# Guard: the JWT secret of a local .env must not be inside. The value is never printed.
if [[ -f "$ROOT/backend/.env" ]]; then
  v="$(grep -m1 '^JWT_SECRET=' "$ROOT/backend/.env" || true)"; v="${v#JWT_SECRET=}"; v="${v%$'\r'}"
  if [[ ${#v} -ge 16 ]] && grep -rqF -- "$v" "$B"; then echo "ERROR: a local secret was found in the backend bundle." >&2; exit 1; fi
fi
(cd "$B" && zip -r -X -q "$OUT/rentos-api.zip" . -x '*.DS_Store')

# ---- 2. owner app --------------------------------------------------------------------------------------------------------------
echo "== owner app: tenant-app.zip (API $API_ORIGIN, base /)"
[[ -d "$ROOT/owner-web/node_modules" ]] || (cd "$ROOT/owner-web" && npm ci)
(cd "$ROOT/owner-web" && rm -rf dist && VITE_BASE_PATH=/ VITE_API_BASE_URL="$API_ORIGIN" npm run build)
D="$ROOT/owner-web/dist"
[[ -f "$D/index.html" && -f "$D/sw.js" ]] || { echo "ERROR: owner-web build is incomplete." >&2; exit 1; }
grep -rqF -- "$API_ORIGIN" "$D/assets" || { echo "ERROR: the owner app build does not contain $API_ORIGIN." >&2; exit 1; }
if grep -rqF -- "localhost:4000" "$D/assets"; then echo "ERROR: the owner app build still points to localhost." >&2; exit 1; fi
# The Vite build writes its own .htaccess. deploy/cpanel/tenant.htaccess replaces it, so it is not in the zip.
(cd "$D" && zip -r -X -q "$OUT/tenant-app.zip" . -x '*.DS_Store' -x '*.map' -x '.htaccess')

# ---- 3. company site -----------------------------------------------------------------------------------------------------------
echo "== company site: crawlup-site.zip (owner link $APP_ORIGIN, API $API_ORIGIN)"
[[ -d "$ROOT/site/node_modules" ]] || (cd "$ROOT/site" && npm ci)
(cd "$ROOT/site" && rm -rf dist && VITE_APP_URL="$APP_ORIGIN" VITE_API_BASE_URL="$API_ORIGIN" npm run build)
S="$ROOT/site/dist"
for f in index.html sitemap.xml robots.txt llms.txt; do [[ -f "$S/$f" ]] || { echo "ERROR: site/dist/$f is missing." >&2; exit 1; }; done
grep -rqF -- "$APP_ORIGIN" "$S/assets" || { echo "ERROR: the site build does not contain $APP_ORIGIN." >&2; exit 1; }
if grep -rqE "localhost:(4000|5173)|app\.crawlup\.in" "$S"; then echo "ERROR: the site build still has a localhost or app.crawlup.in link." >&2; exit 1; fi
(cd "$S" && zip -r -X -q "$OUT/crawlup-site.zip" . -x '*.DS_Store' -x '*.map' -x '.htaccess')

# ---- report --------------------------------------------------------------------------------------------------------------------
cp "$ROOT/deploy/cpanel/site.htaccess" "$ROOT/deploy/cpanel/tenant.htaccess" "$OUT/"
for z in rentos-api tenant-app crawlup-site; do
  echo; echo "== $z.zip: $(du -h "$OUT/$z.zip" | cut -f1) ($(wc -c < "$OUT/$z.zip" | tr -d ' ') bytes), $(unzip -Z1 "$OUT/$z.zip" | grep -vc '/$') files"
  echo "   top level: $(unzip -Z1 "$OUT/$z.zip" | awk -F/ '{print $1}' | sort -u | tr '\n' ' ')"
  bad="$(unzip -Z1 "$OUT/$z.zip" | grep -E '(^|/)\.env$|node_modules|\.map$|\.pem$|(^|/)tests/|db/seed' || true)"
  [[ -z "$bad" ]] || { echo "ERROR: forbidden files in $z.zip: $bad" >&2; exit 1; }
done
echo; echo "Done: $OUT"
