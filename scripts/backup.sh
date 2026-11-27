#!/usr/bin/env bash
# Writes a timestamped mysqldump. Run this before any step that touches the database.
#
# Connection details come from the environment first, then from an env file read literally
# (never sourced, so passwords with $, #, & or quotes survive). Env file lookup order:
#   $BACKUP_ENV_FILE, <root>/backend/.env (repo layout), <root>/.env (release zip layout).
# Output folder: $BACKUP_DIR, or <root>/database/backups. Files are 600 and the folder is 700.
# The folder must never be inside a web served path (public_html, www, htdocs).

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

ENV_FILE="${BACKUP_ENV_FILE:-}"
if [[ -z "$ENV_FILE" ]]; then
  for candidate in "$ROOT_DIR/backend/.env" "$ROOT_DIR/.env"; do
    if [[ -f "$candidate" ]]; then
      ENV_FILE="$candidate"
      break
    fi
  done
fi

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "ERROR: env file $ENV_FILE not found." >&2
    exit 1
  fi
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^(DB_HOST|DB_PORT|DB_USER|DB_PASSWORD|DB_NAME|BACKUP_DIR)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      value="${BASH_REMATCH[2]}"
      if [[ -z "${!key+x}" ]]; then
        export "$key=$value"
      fi
    fi
  done < "$ENV_FILE"
elif [[ -z "${DB_USER:-}" || -z "${DB_NAME:-}" ]]; then
  echo "ERROR: no env file found and DB_USER or DB_NAME is not set. Copy backend/.env.example to backend/.env first." >&2
  exit 1
fi

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-root}"
DB_PASSWORD="${DB_PASSWORD:-}"
DB_NAME="${DB_NAME:-rental_saas}"
BACKUP_DIR="${BACKUP_DIR:-$ROOT_DIR/database/backups}"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUTFILE="$BACKUP_DIR/${DB_NAME}_${TIMESTAMP}.sql"
PARTIAL="$OUTFILE.partial"
trap 'rm -f "$PARTIAL"' EXIT

EXTRA_FLAGS=()
if mysqldump --help 2>/dev/null | grep -q -- '--no-tablespaces'; then
  EXTRA_FLAGS+=(--no-tablespaces)
fi

MYSQL_PWD="$DB_PASSWORD" mysqldump \
  --host="$DB_HOST" \
  --port="$DB_PORT" \
  --user="$DB_USER" \
  --single-transaction \
  --routines \
  --triggers \
  --default-character-set=utf8mb4 \
  ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"} \
  "$DB_NAME" > "$PARTIAL"

if [[ ! -s "$PARTIAL" ]]; then
  echo "ERROR: dump is empty, nothing written." >&2
  exit 1
fi

mv "$PARTIAL" "$OUTFILE"
chmod 600 "$OUTFILE"
echo "Backup written to: $OUTFILE"
