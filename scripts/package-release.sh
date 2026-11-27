#!/usr/bin/env bash
# Builds owner-web and packages a release.
#
#   --target aws        (default) ONE file: release/rentos-<UTC timestamp>.tar.gz plus a .sha256, for scripts/deploy_aws.sh.
#                       Layout inside: backend/ (src, package files, migrations, .env.example; no node_modules, no dev or seed
#                       scripts, no Passenger app.js), web/ (the Vite build, no .htaccess, no source maps), deploy/aws/ (server kit).
#   --target milesweb   (legacy, superseded) two zips for the old cPanel host: backend-<ts>.zip and owner-web-<ts>.zip.
#
# Usage:
#   scripts/package-release.sh [--target aws|milesweb] [--base-path /] [--api-url https://api.crawlup.in]
# Values can also come from release.env.local at the repo root (git ignored, read literally, never sourced).
# Command line arguments win over the file. The build is refused if the API URL points to localhost.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
RELEASE_DIR="$ROOT_DIR/release"
LOCAL_ENV="$ROOT_DIR/release.env.local"

VITE_BASE_PATH_VALUE=""
VITE_API_BASE_URL_VALUE=""
TARGET="aws"

if [[ -f "$LOCAL_ENV" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^(VITE_BASE_PATH|VITE_API_BASE_URL)=(.*)$ ]]; then
      value="${BASH_REMATCH[2]}"
      if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then
        value="${BASH_REMATCH[1]}"
      fi
      case "${BASH_REMATCH[1]}" in
        VITE_BASE_PATH) VITE_BASE_PATH_VALUE="$value" ;;
        VITE_API_BASE_URL) VITE_API_BASE_URL_VALUE="$value" ;;
      esac
    fi
  done < "$LOCAL_ENV"
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base-path) VITE_BASE_PATH_VALUE="${2:-}"; shift 2 ;;
    --api-url)   VITE_API_BASE_URL_VALUE="${2:-}"; shift 2 ;;
    --target)    TARGET="${2:-}"; shift 2 ;;
    *) echo "ERROR: unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ "$TARGET" != "aws" && "$TARGET" != "milesweb" ]]; then
  echo "ERROR: --target must be aws or milesweb." >&2
  exit 2
fi

VITE_BASE_PATH_VALUE="${VITE_BASE_PATH_VALUE:-/}"

if [[ -z "$VITE_API_BASE_URL_VALUE" ]]; then
  echo "ERROR: VITE_API_BASE_URL is not set. Pass --api-url or put it in release.env.local." >&2
  exit 1
fi

API_LOWER="$(printf '%s' "$VITE_API_BASE_URL_VALUE" | tr '[:upper:]' '[:lower:]')"
if [[ "$API_LOWER" == *localhost* || "$API_LOWER" == *127.0.0.1* || "$API_LOWER" == *0.0.0.0* || "$API_LOWER" == *"[::1]"* ]]; then
  echo "ERROR: VITE_API_BASE_URL points to localhost. Refusing to build a release." >&2
  exit 1
fi
if [[ "$API_LOWER" != https://* ]]; then
  echo "WARNING: VITE_API_BASE_URL is not https. The PWA work in Brick U3 needs HTTPS." >&2
fi

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
AWS_TAR="$RELEASE_DIR/rentos-$TIMESTAMP.tar.gz"
BACKEND_ZIP="$RELEASE_DIR/backend-$TIMESTAMP.zip"
WEB_ZIP="$RELEASE_DIR/owner-web-$TIMESTAMP.zip"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

echo "== Building owner-web (base path: $VITE_BASE_PATH_VALUE)"
if [[ ! -d "$ROOT_DIR/owner-web/node_modules" ]]; then
  (cd "$ROOT_DIR/owner-web" && npm ci)
fi
(cd "$ROOT_DIR/owner-web" && VITE_BASE_PATH="$VITE_BASE_PATH_VALUE" VITE_API_BASE_URL="$VITE_API_BASE_URL_VALUE" npm run build)

DIST="$ROOT_DIR/owner-web/dist"
if [[ ! -f "$DIST/index.html" ]]; then
  echo "ERROR: dist/index.html is missing after the build." >&2
  exit 1
fi
if [[ "$TARGET" == "milesweb" && ! -f "$DIST/.htaccess" ]]; then
  echo "ERROR: dist/.htaccess is missing after the build." >&2
  exit 1
fi
if ! grep -rqF -- "$VITE_API_BASE_URL_VALUE" "$DIST/assets"; then
  echo "ERROR: the built JavaScript does not contain the API URL. The build did not pick up VITE_API_BASE_URL." >&2
  exit 1
fi


if [[ "$TARGET" == "aws" ]]; then
  echo "== Staging the AWS release"
  RELEASE_STAGE="$STAGE/release"
  mkdir -p "$RELEASE_STAGE/backend/database" "$RELEASE_STAGE/web" "$RELEASE_STAGE/deploy"
  cp -R "$ROOT_DIR/backend/src" "$RELEASE_STAGE/backend/src"
  # Development and seed scripts never go to a server (they create known accounts or wipe data).
  rm -f "$RELEASE_STAGE/backend/src/db/seed.js" "$RELEASE_STAGE/backend/src/db/seed_stress.js" "$RELEASE_STAGE/backend/src/db/seed_tenancy.js"
  cp "$ROOT_DIR/backend/package.json" "$ROOT_DIR/backend/package-lock.json" "$ROOT_DIR/backend/.env.example" "$RELEASE_STAGE/backend/"
  cp -R "$ROOT_DIR/database/migrations" "$RELEASE_STAGE/backend/database/migrations"
  cp -R "$DIST/." "$RELEASE_STAGE/web/"
  rm -f "$RELEASE_STAGE/web/.htaccess"
  cp -R "$ROOT_DIR/deploy/aws" "$RELEASE_STAGE/deploy/aws"
  find "$RELEASE_STAGE" \( -name '*.map' -o -name '*.log' -o -name '.DS_Store' -o -name '.env' -o -name '._*' \) -delete

  # Guard: the JWT secret value must not appear in any staged file. The value is never printed.
  if [[ -f "$ROOT_DIR/backend/.env" ]]; then
    jwt_line="$(grep -m1 '^JWT_SECRET=' "$ROOT_DIR/backend/.env" || true)"
    jwt_value="${jwt_line#JWT_SECRET=}"
    jwt_value="${jwt_value%$'\r'}"
    if [[ ${#jwt_value} -ge 16 ]] && grep -rqF -- "$jwt_value" "$RELEASE_STAGE"; then
      echo "ERROR: the JWT secret value was found inside the release. Aborting." >&2
      exit 1
    fi
  fi

  mkdir -p "$RELEASE_DIR"
  chmod 700 "$RELEASE_DIR"

  echo "== Packing"
  # COPYFILE_DISABLE stops macOS tar from adding ._ metadata files.
  (cd "$RELEASE_STAGE" && COPYFILE_DISABLE=1 tar -czf "$AWS_TAR" .)
  (cd "$RELEASE_DIR" && shasum -a 256 "$(basename "$AWS_TAR")" > "$(basename "$AWS_TAR").sha256")

  echo
  echo "== Files in $(basename "$AWS_TAR")"
  tar -tzf "$AWS_TAR" | sed 's#^\./##' | grep -v '/$' | grep -v '^$' | sort
  echo "-- size: $(du -h "$AWS_TAR" | cut -f1) ($(wc -c < "$AWS_TAR" | tr -d ' ') bytes), files: $(tar -tzf "$AWS_TAR" | grep -vc '/$')"

  FORBIDDEN_AWS='(^|/)\.env$|(^|/)\.env\.local$|release\.env\.local|(^|/)node_modules(/|$)|(^|/)database/backups|(^|/)database/seeds|(^|/)seeds/|\.map$|\.log$|\.pem$|\.key$|(^|/)\.git(/|$)|(^|/)\.htaccess$|(^|/)\._|backend/app\.js$|backend/dev/|db/seed|scripts/backup\.sh$'
  bad="$(tar -tzf "$AWS_TAR" | sed 's#^\./##' | grep -E "$FORBIDDEN_AWS" || true)"
  stray_sql="$(tar -tzf "$AWS_TAR" | sed 's#^\./##' | grep -E '\.sql$' | grep -Ev '^backend/database/migrations/' || true)"
  if [[ -n "$bad" || -n "$stray_sql" ]]; then
    echo "ERROR: forbidden paths found in the release:" >&2
    printf '%s\n%s\n' "$bad" "$stray_sql" | sed '/^$/d' >&2
    rm -f "$AWS_TAR" "$AWS_TAR.sha256"
    exit 1
  fi
  for must in backend/src/server.js backend/package-lock.json backend/database/migrations/0001_init.sql web/index.html web/sw.js deploy/aws/remote_release.sh; do
    if ! tar -tzf "$AWS_TAR" | sed 's#^\./##' | grep -qx "$must"; then
      echo "ERROR: $must is missing from the release." >&2
      rm -f "$AWS_TAR" "$AWS_TAR.sha256"
      exit 1
    fi
  done
  echo "-- forbidden path check: clean"
  echo
  echo "Release written to $AWS_TAR"
  echo "Checksum: $AWS_TAR.sha256"
  exit 0
fi

echo "== LEGACY target milesweb: superseded by AWS, kept only for the old host"
echo "== Staging backend"
BACKEND_STAGE="$STAGE/backend"
mkdir -p "$BACKEND_STAGE/database" "$BACKEND_STAGE/scripts"
cp -R "$ROOT_DIR/backend/src" "$BACKEND_STAGE/src"
rm -f "$BACKEND_STAGE/src/db/seed.js"
cp "$ROOT_DIR/backend/package.json" "$ROOT_DIR/backend/package-lock.json" "$ROOT_DIR/backend/app.js" "$ROOT_DIR/backend/.env.example" "$BACKEND_STAGE/"
cp -R "$ROOT_DIR/database/migrations" "$BACKEND_STAGE/database/migrations"
cp "$ROOT_DIR/scripts/backup.sh" "$BACKEND_STAGE/scripts/backup.sh"
find "$BACKEND_STAGE" \( -name '*.map' -o -name '*.log' -o -name '.DS_Store' -o -name '.env' \) -delete

# Guard: the JWT secret value must not appear in any staged file. The value is never printed.
if [[ -f "$ROOT_DIR/backend/.env" ]]; then
  jwt_line="$(grep -m1 '^JWT_SECRET=' "$ROOT_DIR/backend/.env" || true)"
  jwt_value="${jwt_line#JWT_SECRET=}"
  jwt_value="${jwt_value%$'\r'}"
  if [[ ${#jwt_value} -ge 16 ]] && grep -rqF -- "$jwt_value" "$BACKEND_STAGE"; then
    echo "ERROR: the JWT secret value was found inside the backend package. Aborting." >&2
    exit 1
  fi
fi

mkdir -p "$RELEASE_DIR"
chmod 700 "$RELEASE_DIR"

echo "== Zipping"
(cd "$BACKEND_STAGE" && zip -r -X -q "$BACKEND_ZIP" . -x '*.DS_Store')
(cd "$DIST" && zip -r -X -q "$WEB_ZIP" . -x '*.DS_Store' -x '*.map')

FORBIDDEN_REGEX='(^|/)\.env$|(^|/)\.env\.local$|release\.env\.local|(^|/)node_modules(/|$)|(^|/)database/backups|(^|/)database/seeds|(^|/)seeds/|\.map$|\.log$|\.pem$|\.key$|(^|/)\.git(/|$)'

check_zip() {
  local zip_file="$1"
  local label="$2"
  echo
  echo "== Files in $label ($(basename "$zip_file"))"
  unzip -Z1 "$zip_file" | grep -v '/$' | sort
  echo "-- size: $(du -h "$zip_file" | cut -f1) ($(wc -c < "$zip_file" | tr -d ' ') bytes), files: $(unzip -Z1 "$zip_file" | grep -vc '/$')"

  local bad
  bad="$(unzip -Z1 "$zip_file" | grep -E "$FORBIDDEN_REGEX" || true)"
  local stray_sql
  stray_sql="$(unzip -Z1 "$zip_file" | grep -E '\.sql$' | grep -Ev '^database/migrations/' || true)"
  if [[ -n "$bad" || -n "$stray_sql" ]]; then
    echo "ERROR: forbidden paths found in $label:" >&2
    printf '%s\n%s\n' "$bad" "$stray_sql" | sed '/^$/d' >&2
    rm -f "$BACKEND_ZIP" "$WEB_ZIP"
    exit 1
  fi
  echo "-- forbidden path check: clean"
}

check_zip "$BACKEND_ZIP" "backend zip"
check_zip "$WEB_ZIP" "owner-web zip"

if ! unzip -Z1 "$WEB_ZIP" | grep -qx '.htaccess'; then
  echo "ERROR: .htaccess is missing from the owner-web zip." >&2
  rm -f "$BACKEND_ZIP" "$WEB_ZIP"
  exit 1
fi

echo
echo "Release written to $RELEASE_DIR"
