#!/usr/bin/env bash
# Puts the previous release (or a named one) back on the AWS staging server and restarts the API. Run from your Mac.
#
#   scripts/rollback_aws.sh --host HOST [--user ubuntu] [--key ~/.ssh/key.pem] [--to 20261124T101500Z] [--status] [--dry-run]
#
# Settings can also come from the environment: RENTOS_HOST, RENTOS_SSH_USER (default ubuntu), RENTOS_SSH_KEY.
# Database migrations are NOT undone. If a migration has to be undone, restore the RDS snapshot taken before it
# (docs/DEPLOY_AWS.md, "Restore from an RDS snapshot").

# shellcheck disable=SC2029
# SC2029 is disabled on purpose: REMOTE_ARGS is built here from values checked against strict patterns (host, user, release name),
# and it is meant to be expanded on this machine.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
REMOTE_SCRIPT="$ROOT_DIR/deploy/aws/remote_release.sh"

HOST="${RENTOS_HOST:-}"
SSH_USER="${RENTOS_SSH_USER:-ubuntu}"
SSH_KEY="${RENTOS_SSH_KEY:-}"
TO=""
STATUS=0
DRY_RUN=0

die() { echo "ERROR: $*" >&2; exit 1; }
usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-2}"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)   HOST="${2:-}"; shift 2 ;;
    --user)   SSH_USER="${2:-}"; shift 2 ;;
    --key)    SSH_KEY="${2:-}"; shift 2 ;;
    --to)     TO="${2:-}"; shift 2 ;;
    --status) STATUS=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

[[ -n "$HOST" ]] || die "no host. Pass --host or set RENTOS_HOST."
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || die "the host must be a name or an address (letters, digits, dots, dashes)."
[[ "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "the ssh user is not a valid user name."
[[ -z "$TO" || "$TO" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "--to must look like 20261124T101500Z (see --status)."
[[ -f "$REMOTE_SCRIPT" ]] || die "$REMOTE_SCRIPT not found."

SSH_OPTS=(-o ServerAliveInterval=15 -o ServerAliveCountMax=8)
if [[ -n "$SSH_KEY" ]]; then
  [[ -f "$SSH_KEY" ]] || die "ssh key file not found: $SSH_KEY"
  SSH_OPTS+=(-i "$SSH_KEY")
fi
TARGET="$SSH_USER@$HOST"

if (( STATUS )); then REMOTE_ARGS="status"
elif [[ -n "$TO" ]]; then REMOTE_ARGS="rollback --to $TO"
else REMOTE_ARGS="rollback"; fi

if (( DRY_RUN )); then
  echo "DRY RUN. Nothing was sent. It would run:"
  echo "  ssh ${SSH_OPTS[*]} $TARGET 'sudo bash -s -- $REMOTE_ARGS' < $REMOTE_SCRIPT"
  exit 0
fi

echo "Server: $TARGET   Action: $REMOTE_ARGS"
ssh "${SSH_OPTS[@]}" "$TARGET" "sudo bash -s -- $REMOTE_ARGS" < "$REMOTE_SCRIPT"
