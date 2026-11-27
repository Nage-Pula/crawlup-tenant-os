# CC Prompt: Brick S1 v2, id hardening, route registry, role matrix (BACKEND + TESTS ONLY)

Supersedes the earlier S1 prompt in docs/prompts (mark it superseded at its top). Save this as docs/prompts/CC_Prompt_Brick_S1_v2_ID_Exposure_Route_Registry.md. Fresh CC session. Run BEFORE P1, because P1 adds public (no login) routes.

Standing rules: read each file before editing, no em or en dashes anywhere, no git commands, Node 22, owner_account_id isolation, public UUID v4 ids only (never re-key existing UUIDs), no owner-web changes unless an API shape change forces one (list them), dev DB backup before any data or migration step. All 317 existing tests stay green.

## Audit first (read only, 12 lines, then continue)
List every registered route (method, path, params, role guard), how :xxxId params are read today, every body or query field that carries an id (property_id, tenant_id, room_id, bed_id, tenancy_id and so on, including property_id=<uuid>|all), where numeric ids could leak into responses (serializers, joins, audit rows, error messages, CSV or text output), the JWT claims and how requireAuth uses uid and aid, the authCache, and which tables have public_id.

## Build
1. ONE validator for path params: any :xxxId that is not a v4 UUID returns the same 404 body as a missing or cross-account record (never 400, never a different message), so numeric guessing teaches nothing. Apply it at router level so a new route cannot forget it.
2. Body and query ids: every field ending in _id (and property_id) must be a UUID (or the literal all where allowed); anything else returns 400 "<field> is invalid". A UUID the caller does not own returns the same 404 as elsewhere.
3. No numeric ids in any response: finish the serializers, and add a TEST-ONLY response guard (enabled when NODE_ENV is test) that walks every JSON response and fails the request if an id-like key (id, *_id, *Id) holds a number or a non-UUID string, except documented allowlist fields (counts, paise, ports). Error messages and audit rows must not contain BIGINT ids.
4. JWT: remove the numeric uid and aid claims. Keep sub (user public id), apub (account public id), role, iat, exp. requireAuth resolves users and accounts by public id (keep the 60 s status cache, keyed by public id). Sessions end at deploy: document that everyone signs in again, and make the 401 for an old token clean.
5. Pagination hardening: every list endpoint caps limit (max 100, default as today), rejects non-integer limit and malformed cursors with 400.
6. Route registry test: a test enumerates the real Express routes and compares them with a committed registry file (backend/tests/route_registry.js) listing for each route the allowed roles (owner, staff, tenant, public). A route missing from the registry, or a registry entry with no route, fails the test. Then a table driven test calls every route as anonymous, tenant, staff and owner and checks the expected status class (401, 403 or allowed), and that a second owner gets 404 on every :id route using the first owner's ids. P1 must add its routes here.
7. Schema test: every table reachable through the API has public_id CHAR(36) NOT NULL with a UNIQUE key; list internal tables in an allowlist with a one line reason (for example _migrations, login_throttle, receipt_counter, payment_reversal if it has none).
8. Out of scope but report: in-memory rate limiter and authCache across several instances (AWS brick), TLS to RDS.

## Verify and report (short)
npm test twice on Node 22 with counts, list of routes found and any that lacked guards, response guard findings you had to fix, the JWT change and what breaks for old tokens, files changed, owner-web edits if any, open questions. Stop. Do not start P1.
