#!/usr/bin/env bash
# Deploys a release package (scripts/package-release.sh) to the AWS staging server over ssh. Run from your Mac.
#
#   scripts/deploy_aws.sh --host HOST [--user ubuntu] [--key ~/.ssh/key.pem] [--tarball release/rentos-<ts>.tar.gz]
#                         [--migrate] [--snapshot-taken] [--dry-run]
#
# Settings can also come from the environment: RENTOS_HOST, RENTOS_SSH_USER (default ubuntu), RENTOS_SSH_KEY.
# No secrets are read or written here: ssh uses your key, the server uses its own /etc/rentos/backend.env.
#
# What happens: the tarball is checked against its .sha256, uploaded to /tmp on the server, then the server unpacks it into
# /srv/rentos/releases/<timestamp>, runs npm ci --omit=dev, points /srv/rentos/current at it, runs migrations ONLY with --migrate,
# restarts rentos-api and waits for /health and /health/db. If the new release is not healthy the previous one is put back.
#
# --migrate: migrations only go forward and are not undone by a rollback. You are asked to confirm that an RDS snapshot was
# taken first (or pass --snapshot-taken to confirm it up front).

# shellcheck disable=SC2029
# SC2029 is disabled on purpose: REMOTE_ARGS is built here from values checked against strict patterns (host, user, release name),
# and it is meant to be expanded on this machine.
# shellcheck disable=SC2012
# SC2012 is disabled on purpose: the packages are named by package-release.sh (rentos-<timestamp>.tar.gz).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
RELEASE_DIR="$ROOT_DIR/release"
REMOTE_SCRIPT="$ROOT_DIR/deploy/aws/remote_release.sh"

HOST="${RENTOS_HOST:-}"
SSH_USER="${RENTOS_SSH_USER:-ubuntu}"
SSH_KEY="${RENTOS_SSH_KEY:-}"
TARBALL=""
MIGRATE=0
SNAPSHOT_TAKEN=0
DRY_RUN=0

die() { echo "ERROR: $*" >&2; exit 1; }
usage() { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-2}"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)           HOST="${2:-}"; shift 2 ;;
    --user)           SSH_USER="${2:-}"; shift 2 ;;
    --key)            SSH_KEY="${2:-}"; shift 2 ;;
    --tarball)        TARBALL="${2:-}"; shift 2 ;;
    --migrate)        MIGRATE=1; shift ;;
    --snapshot-taken) SNAPSHOT_TAKEN=1; shift ;;
    --dry-run)        DRY_RUN=1; shift ;;
    -h|--help)        usage 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

[[ -n "$HOST" ]] || die "no host. Pass --host or set RENTOS_HOST."
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || die "the host must be a name or an address (letters, digits, dots, dashes)."
[[ "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "the ssh user is not a valid user name."
[[ -f "$REMOTE_SCRIPT" ]] || die "$REMOTE_SCRIPT not found."

if [[ -z "$TARBALL" ]]; then
  TARBALL="$(ls -1t "$RELEASE_DIR"/rentos-*.tar.gz 2>/dev/null | head -1 || true)"
  [[ -n "$TARBALL" ]] || die "no release package found in $RELEASE_DIR. Run scripts/package-release.sh first."
fi
[[ -f "$TARBALL" ]] || die "tarball not found: $TARBALL"

BASENAME="$(basename "$TARBALL")"
if [[ ! "$BASENAME" =~ ^rentos-([0-9]{8}T[0-9]{6}Z)\.tar\.gz$ ]]; then
  die "the package must be named rentos-<UTC timestamp>.tar.gz (as scripts/package-release.sh names it)."
fi
RELEASE_NAME="${BASH_REMATCH[1]}"

# The package must be the one that was built: compare with the .sha256 written next to it.
if [[ -f "$TARBALL.sha256" ]]; then
  expected="$(awk '{print $1}' "$TARBALL.sha256")"
  actual="$(shasum -a 256 "$TARBALL" | awk '{print $1}')"
  [[ "$expected" == "$actual" ]] || die "the package does not match its .sha256. Rebuild it."
  echo "checksum ok: $actual"
else
  echo "WARNING: no $BASENAME.sha256 next to the package, so its checksum was not checked." >&2
fi

SSH_OPTS=(-o ServerAliveInterval=15 -o ServerAliveCountMax=8)
if [[ -n "$SSH_KEY" ]]; then
  [[ -f "$SSH_KEY" ]] || die "ssh key file not found: $SSH_KEY"
  SSH_OPTS+=(-i "$SSH_KEY")
fi
TARGET="$SSH_USER@$HOST"
REMOTE_TMP="/tmp/$BASENAME"

REMOTE_ARGS="install --tarball $REMOTE_TMP --name $RELEASE_NAME"
if (( MIGRATE )); then REMOTE_ARGS+=" --migrate"; fi

echo "Release : $RELEASE_NAME ($TARBALL)"
echo "Server  : $TARGET"
echo "Migrate : $([[ $MIGRATE -eq 1 ]] && echo yes || echo no)"

if (( MIGRATE )); then
  echo
  echo "REMINDER: take an RDS snapshot BEFORE migrating (RDS console > Databases > your database > Actions > Take snapshot)."
  echo "          Migrations only go forward. Rolling the code back does not undo them; a snapshot is the way back."
  if (( ! SNAPSHOT_TAKEN )); then
    if (( DRY_RUN )); then
      echo "(dry run: would ask you to confirm the snapshot here)"
    else
      [[ -t 0 ]] || die "--migrate needs you to confirm the snapshot: run this in a terminal, or pass --snapshot-taken."
      read -r -p "Type 'snapshot taken' to continue: " answer
      [[ "$answer" == "snapshot taken" ]] || die "cancelled. Nothing was uploaded."
    fi
  fi
fi

if (( DRY_RUN )); then
  echo
  echo "DRY RUN. Nothing was sent. It would run:"
  echo "  scp ${SSH_OPTS[*]} $TARBALL $TARGET:$REMOTE_TMP"
  echo "  ssh ${SSH_OPTS[*]} $TARGET 'sudo bash -s -- $REMOTE_ARGS' < $REMOTE_SCRIPT"
  exit 0
fi

echo
echo "== Uploading"
scp "${SSH_OPTS[@]}" "$TARBALL" "$TARGET:$REMOTE_TMP"

echo "== Installing on the server"
ssh "${SSH_OPTS[@]}" "$TARGET" "sudo bash -s -- $REMOTE_ARGS" < "$REMOTE_SCRIPT"

echo
echo "Done. Run: scripts/smoke_staging.sh --app https://app.crawlup.in --api https://api.crawlup.in"
