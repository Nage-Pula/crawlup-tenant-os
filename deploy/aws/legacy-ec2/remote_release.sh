#!/usr/bin/env bash
# Runs ON THE SERVER, as root, streamed over ssh by scripts/deploy_aws.sh and scripts/rollback_aws.sh:
#   ssh host 'sudo bash -s -- install --tarball /tmp/x.tar.gz --name 20261124T101500Z [--migrate]' < remote_release.sh
#   ssh host 'sudo bash -s -- rollback [--to NAME]' < remote_release.sh
#   ssh host 'sudo bash -s -- status' < remote_release.sh
# No secrets here. Settings come from the server's own /etc/rentos/backend.env through rentos-cli.
# shellcheck disable=SC2012
# SC2012 is disabled on purpose: release folders are named by this kit (UTC timestamps), so ls is safe here.
set -euo pipefail

APP_USER="${RENTOS_APP_USER:-rentos}"
BASE="${RENTOS_BASE:-/srv/rentos}"
RELEASES="$BASE/releases"
CURRENT="$BASE/current"
SERVICE="${RENTOS_SERVICE:-rentos-api}"
HEALTH_URL="${RENTOS_HEALTH_URL:-http://127.0.0.1:4000/health}"
KEEP="${RENTOS_KEEP_RELEASES:-5}"
CLI="${RENTOS_CLI:-/usr/local/bin/rentos-cli}"

say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

current_release() {
  if [[ -L "$CURRENT" ]]; then basename "$(readlink -f "$CURRENT")"; fi
}

# The new process answers /health and the database answers /health/db. Waits up to 40 seconds.
wait_healthy() {
  for _ in $(seq 1 40); do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1 && curl -fsS --max-time 5 "${HEALTH_URL}/db" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

point_current_at() {
  # Atomic: build a new link next to the old one and rename it over "current".
  ln -sfn "$RELEASES/$1" "$BASE/.current.new"
  mv -T "$BASE/.current.new" "$CURRENT"
}

restart_and_wait() {
  systemctl restart "$SERVICE"
  wait_healthy
}

prune_old() {
  local keep_names name count=0
  keep_names=" $(current_release) ${1:-} "
  # Newest first (names are UTC timestamps, so a name sort is a time sort).
  while IFS= read -r name; do
    count=$((count + 1))
    if (( count > KEEP )) && [[ "$keep_names" != *" $name "* ]]; then
      rm -rf -- "${RELEASES:?}/$name"
      say "pruned old release $name"
    fi
  done < <(ls -1 "$RELEASES" | sort -r)
}

cmd_status() {
  say "current: $(current_release)"
  say "releases (newest first):"
  ls -1 "$RELEASES" | sort -r | sed 's/^/  /'
  systemctl is-active "$SERVICE" || true
}

cmd_install() {
  local tarball="" name="" migrate=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --tarball) tarball="${2:-}"; shift 2 ;;
      --name)    name="${2:-}"; shift 2 ;;
      --migrate) migrate=1; shift ;;
      *) die "unknown argument: $1" ;;
    esac
  done
  [[ -f "$tarball" ]] || die "tarball not found: $tarball"
  [[ "$name" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "release name must look like 20261124T101500Z"
  local dir="$RELEASES/$name"
  [[ ! -e "$dir" ]] || die "release $name already exists"
  id "$APP_USER" >/dev/null 2>&1 || die "user $APP_USER does not exist (see docs/DEPLOY_AWS.md, app user and folders)"
  [[ -x "$CLI" ]] || die "$CLI is not installed (see docs/DEPLOY_AWS.md)"

  local previous
  previous="$(current_release)"

  say "== Unpacking into $dir"
  install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$RELEASES"
  install -d -m 755 -o "$APP_USER" -g "$APP_USER" "$dir"
  tar --no-same-owner --no-same-permissions -xzf "$tarball" -C "$dir"
  chown -R "$APP_USER:$APP_USER" "$dir"
  [[ -f "$dir/backend/src/server.js" ]] || { rm -rf "$dir"; die "the package has no backend/src/server.js"; }
  [[ -f "$dir/web/index.html" ]] || { rm -rf "$dir"; die "the package has no web/index.html"; }

  say "== Installing production dependencies (npm ci --omit=dev)"
  if ! (cd "$dir/backend" && sudo -u "$APP_USER" -H npm ci --omit=dev --no-audit --no-fund); then
    rm -rf "$dir"
    die "npm ci failed. Nothing was switched."
  fi

  say "== Pointing current at $name (was: ${previous:-nothing})"
  point_current_at "$name"

  if (( migrate )); then
    say "== Running database migrations (forward only: a rollback of the code does NOT undo them)"
    if ! "$CLI" migrate; then
      say "Migration failed. Switching back; the running API was not restarted." >&2
      if [[ -n "$previous" ]]; then point_current_at "$previous"; fi
      die "migration failed"
    fi
  else
    say "== Migrations skipped (no --migrate)"
  fi

  say "== Restarting $SERVICE and waiting for /health and /health/db"
  if restart_and_wait; then
    say "== Healthy on release $name"
    prune_old "$previous"
    rm -f -- "$tarball"
    say "Deployed $name. Previous release: ${previous:-none}"
    return 0
  fi

  say "NOT healthy after the restart. Last log lines:" >&2
  journalctl -u "$SERVICE" -n 25 --no-pager >&2 || true
  if [[ -n "$previous" ]]; then
    say "Rolling back to $previous" >&2
    point_current_at "$previous"
    if restart_and_wait; then
      die "release $name failed its health check; rolled back to $previous (it is healthy again). Migrations, if any ran, were NOT undone."
    fi
    die "release $name failed AND the rollback to $previous is not healthy either. Check: journalctl -u $SERVICE"
  fi
  die "release $name failed its health check and there is no previous release to go back to."
}

cmd_rollback() {
  local target=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --to) target="${2:-}"; shift 2 ;;
      *) die "unknown argument: $1" ;;
    esac
  done
  local cur
  cur="$(current_release)"
  [[ -n "$cur" ]] || die "there is no current release"
  if [[ -z "$target" ]]; then
    # The newest release older than the current one.
    target="$(ls -1 "$RELEASES" | sort -r | awk -v c="$cur" '$0 < c { print; exit }')"
    [[ -n "$target" ]] || die "there is no release older than $cur to go back to"
  fi
  [[ "$target" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "release name must look like 20261124T101500Z"
  [[ -d "$RELEASES/$target" ]] || die "release $target does not exist"
  [[ "$target" != "$cur" ]] || die "$target is already the current release"

  say "== Rolling back $cur -> $target (database migrations are NOT undone; see docs/DEPLOY_AWS.md for restoring a snapshot)"
  point_current_at "$target"
  if restart_and_wait; then
    say "Rolled back to $target and healthy."
    return 0
  fi
  journalctl -u "$SERVICE" -n 25 --no-pager >&2 || true
  say "Not healthy on $target. Putting $cur back." >&2
  point_current_at "$cur"
  restart_and_wait || true
  die "rollback to $target failed its health check"
}

# The whole case statement is read before anything in it runs, so nothing is left on stdin for a child (npm, systemd-run) to eat.
# stdin is also pointed at /dev/null so a child can never wait for input.
case "${1:-}" in
  install)  shift; exec </dev/null; cmd_install "$@" ;;
  rollback) shift; exec </dev/null; cmd_rollback "$@" ;;
  status)   shift; cmd_status ;;
  *) die "usage: install --tarball F --name N [--migrate] | rollback [--to N] | status" ;;
esac
