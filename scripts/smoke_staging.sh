#!/usr/bin/env bash
# Checks a deployed staging environment from the outside, with curl only. Safe to run any time: it only reads, and it logs in nowhere.
#
#   scripts/smoke_staging.sh --app https://app.crawlup.in --api https://api.crawlup.in [--expect-hsts] [--no-redirect-check]
#
# Settings can also come from the environment: RENTOS_APP_URL, RENTOS_API_URL. No secrets are used or needed.
# RENTOS_CURL_ARGS adds curl options (for a local test: --resolve host:port:127.0.0.1 and --cacert file). Leave it unset for real runs.
# --expect-hsts        also requires the Strict-Transport-Security header (after the "Turn on HSTS" step in docs/DEPLOY_AWS.md).
# --no-redirect-check  skips the http to https redirect check (for a local test against a plain http address).
# An empty --app skips the web app checks; an empty --api skips the API checks.
# Exit code 0 when every check passed, 1 otherwise.

# shellcheck disable=SC2319
# SC2319 is disabled on purpose: every "check $? ..." reads $? from the test written just before it. Bash expands the words of a
# command from left to right, so $? is read before any $(header ...) in the same line runs.
set -uo pipefail

CURL_EXTRA=()
if [[ -n "${RENTOS_CURL_ARGS:-}" ]]; then read -r -a CURL_EXTRA <<< "$RENTOS_CURL_ARGS"; fi
APP="${RENTOS_APP_URL:-}"
API="${RENTOS_API_URL:-}"
EXPECT_HSTS=0
REDIRECT_CHECK=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app) APP="${2:-}"; shift 2 ;;
    --api) API="${2:-}"; shift 2 ;;
    --expect-hsts) EXPECT_HSTS=1; shift ;;
    --no-redirect-check) REDIRECT_CHECK=0; shift ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "ERROR: unknown argument: $1 (try --help)" >&2; exit 2 ;;
  esac
done

APP="${APP%/}"
API="${API%/}"
if [[ -z "$APP" && -z "$API" ]]; then echo "ERROR: pass --app and/or --api (or set RENTOS_APP_URL / RENTOS_API_URL)." >&2; exit 2; fi
for u in "$APP" "$API"; do
  [[ -z "$u" || "$u" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || { echo "ERROR: a URL must be scheme and host only, like https://app.crawlup.in" >&2; exit 2; }
done

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PASS=0
FAIL=0

ok()   { PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }
check() { if [[ "$1" == "0" ]]; then ok "$2"; else bad "$2${3:+ ($3)}"; fi; }

# fetch METHOD URL [extra curl args...] -> sets STATUS, HEADERS (file), BODY (file)
STATUS=""
HEADERS="$TMP/h"
BODY="$TMP/b"
fetch() {
  local method="$1" url="$2"
  shift 2
  : > "$HEADERS"; : > "$BODY"
  STATUS="$(curl -sS -m 20 ${CURL_EXTRA[@]+"${CURL_EXTRA[@]}"} -X "$method" -D "$HEADERS" -o "$BODY" -w '%{http_code}' "$@" "$url" 2>"$TMP/err" || true)"
  [[ -n "$STATUS" ]] || STATUS="000"
}
# header NAME -> the value of a response header (case insensitive), empty when absent
header() { grep -i "^$1:" "$HEADERS" | tail -1 | sed -E "s/^[^:]+:[[:space:]]*//" | tr -d '\r'; }
has_header() { [[ -n "$(header "$1")" ]]; }
body_has() { grep -q -- "$1" "$BODY"; }

TOKEN="$(printf 'A%.0s' $(seq 1 43))"

if [[ -n "$API" ]]; then
  echo "API: $API"
  fetch GET "$API/health"
  [[ "$STATUS" == "200" ]] && body_has '"status":"ok"'; check $? "GET /health is 200 with status ok" "got $STATUS"
  fetch GET "$API/health/db"
  [[ "$STATUS" == "200" ]] && body_has '"db":true'; check $? "GET /health/db is 200 with db true" "got $STATUS"

  fetch GET "$API/api/v1/tenants"
  [[ "$STATUS" == "401" ]]; check $? "an API route without login is 401" "got $STATUS"
  fetch GET "$API/api/v1/auth/me"
  [[ "$STATUS" == "401" ]]; check $? "/auth/me without login is 401" "got $STATUS"

  fetch GET "$API/api/v1/public/pay/$TOKEN"
  [[ "$STATUS" == "404" ]] && body_has '"error":"not found"'; check $? "an unknown pay token is 404 not found" "got $STATUS"
  fetch GET "$API/api/v1/public/pay/not-a-token"
  [[ "$STATUS" == "404" ]]; check $? "a malformed pay token is 404" "got $STATUS"
  has_header X-Robots-Tag && [[ "$(header X-Robots-Tag)" == *noindex* ]]; check $? "the public pay route is noindex"

  fetch GET "$API/health"
  [[ "$(header X-Content-Type-Options)" == "nosniff" ]]; check $? "API: X-Content-Type-Options is nosniff"
  has_header Referrer-Policy; check $? "API: Referrer-Policy is set"
  { [[ "$(header Content-Security-Policy)" == *"frame-ancestors"* ]] || has_header X-Frame-Options; }; check $? "API: cannot be framed (frame-ancestors or X-Frame-Options)"
  [[ "$(grep -ci '^x-powered-by:' "$HEADERS")" == "0" ]]; check $? "API: no X-Powered-By header"
  [[ "$(grep -ci '^x-content-type-options:' "$HEADERS")" == "1" ]]; check $? "API: security headers are not doubled"
  if (( EXPECT_HSTS )); then has_header Strict-Transport-Security; check $? "API: HSTS is on"; fi

  if [[ -n "$APP" ]]; then
    fetch OPTIONS "$API/api/v1/auth/login-password" -H "Origin: $APP" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type"
    [[ "$(header Access-Control-Allow-Origin)" == "$APP" ]]; check $? "CORS: the app origin is allowed" "status $STATUS"
  fi
  fetch OPTIONS "$API/api/v1/auth/login-password" -H "Origin: https://evil.example" -H "Access-Control-Request-Method: POST"
  [[ "$STATUS" == "403" ]]; check $? "CORS: another origin is refused with 403" "got $STATUS"

  if (( REDIRECT_CHECK )) && [[ "$API" == https://* ]]; then
    fetch GET "http://${API#https://}/health"
    { [[ "$STATUS" == "301" || "$STATUS" == "308" ]] && [[ "$(header Location)" == "$API/health" ]]; }; check $? "API: http redirects to https" "got $STATUS $(header Location)"
  fi
fi

if [[ -n "$APP" ]]; then
  echo "App: $APP"
  fetch GET "$APP/"
  [[ "$STATUS" == "200" && "$(header Content-Type)" == text/html* ]] && body_has '<div id="root"'; check $? "the home page is 200 html with the app root" "got $STATUS"
  [[ "$(header Cache-Control)" == *no-cache* ]]; check $? "the home page is no-cache"
  fetch GET "$APP/login"
  [[ "$STATUS" == "200" && "$(header Content-Type)" == text/html* ]]; check $? "the login page (single page app fallback) is 200 html" "got $STATUS"
  fetch GET "$APP/pay/$TOKEN"
  [[ "$STATUS" == "200" && "$(header X-Robots-Tag)" == *noindex* ]]; check $? "the pay page is served and noindex" "got $STATUS"
  [[ "$(header Referrer-Policy)" == "no-referrer" ]]; check $? "the pay page sends Referrer-Policy no-referrer" "got '$(header Referrer-Policy)'"

  fetch GET "$APP/sw.js"
  [[ "$STATUS" == "200" && "$(header Content-Type)" == *javascript* && "$(header Cache-Control)" == *no-cache* ]]; check $? "sw.js is javascript and no-cache" "got $STATUS $(header Content-Type)"
  fetch GET "$APP/manifest.webmanifest"
  [[ "$STATUS" == "200" && "$(header Content-Type)" == *manifest* ]]; check $? "the manifest has a manifest content type" "got $STATUS $(header Content-Type)"
  fetch GET "$APP/offline.html"
  [[ "$STATUS" == "200" && "$(header Cache-Control)" == *no-cache* ]]; check $? "offline.html is no-cache" "got $STATUS"

  ASSET="$(curl -sS -m 20 ${CURL_EXTRA[@]+"${CURL_EXTRA[@]}"} "$APP/" | grep -oE '/assets/[A-Za-z0-9._-]+\.js' | head -1 || true)"
  if [[ -n "$ASSET" ]]; then
    fetch GET "$APP$ASSET"
    { [[ "$STATUS" == "200" ]] && [[ "$(header Cache-Control)" == *immutable* ]]; }; check $? "a built asset is cached as immutable" "got $STATUS $(header Cache-Control)"
  else
    bad "could not find a built asset in the home page"
  fi
  fetch GET "$APP/assets/does-not-exist-123.js"
  [[ "$STATUS" == "404" ]]; check $? "a missing built file is a real 404, not the app page" "got $STATUS"
  fetch GET "$APP/.htaccess"
  { [[ "$STATUS" == "404" || "$STATUS" == "403" ]]; }; check $? "dot files are not served" "got $STATUS"

  fetch GET "$APP/"
  [[ "$(header X-Content-Type-Options)" == "nosniff" ]]; check $? "App: X-Content-Type-Options is nosniff"
  has_header Referrer-Policy; check $? "App: Referrer-Policy is set"
  [[ "$(header Content-Security-Policy)" == *"frame-ancestors 'none'"* ]]; check $? "App: frame-ancestors 'none'"
  if (( EXPECT_HSTS )); then has_header Strict-Transport-Security; check $? "App: HSTS is on"; fi
  if (( REDIRECT_CHECK )) && [[ "$APP" == https://* ]]; then
    fetch GET "http://${APP#https://}/login"
    { [[ "$STATUS" == "301" || "$STATUS" == "308" ]] && [[ "$(header Location)" == "$APP/login" ]]; }; check $? "App: http redirects to https" "got $STATUS $(header Location)"
  fi
fi

echo
echo "passed: $PASS   failed: $FAIL"
[[ "$FAIL" -eq 0 ]]
