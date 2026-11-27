> SUPERSEDED by docs/prompts/CC_Prompt_Brick_S1_v2_ID_Exposure_Route_Registry.md. Do not build from this file. Kept for history only.

# Brick S1: ID exposure hardening (public ids only, IDOR regression guard)

Goal: make sure nobody can ever guess, enumerate or read an internal sequential id, and lock that in with tests so later bricks (T0, T1, T2, L1) cannot break it by accident.

Important context, read before planning:

- Every core table already has `public_id CHAR(36)` (UUID v4, unique) and the API already uses public ids in routes, bodies and responses, with `404` for another account's records (Bricks 0 to P0). Do NOT rebuild this, do NOT change the id format, do NOT backfill or rewrite existing ids, and do NOT add entity prefixes such as `prop_`. A UUID v4 carries 122 random bits, so it is not guessable, and rewriting ids would break existing links and sessions for no security gain.
- So this brick is an audit, a few gap fixes and a regression suite.

## Rules for this whole brick

1. Audit before edit. Complete Step 0 and print its report before changing any file.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, docs, tests. Use commas, periods, colons or parentheses.
4. Run `scripts/backup.sh` before touching the development database. Migrations (if any are needed) are idempotent and use the next free number.
5. All existing tests must still pass. `npm test` must pass twice in a row.
6. If something is unclear or conflicts with the code, stop and list it under "Open questions" instead of guessing.

## Step 0: Audit (read only)

Report in 25 lines or fewer:

1. Every route parameter ending in `Id` and every request body or query field that carries a foreign key, and how each one is resolved (public id lookup scoped by `owner_account_id`, or something else).
2. Every place a numeric internal id could leave the server: JSON responses (including nested objects, lists, cursors, audit and activity responses, error bodies), response headers, JWT claims (check `uid` and `aid`), Sentry tags, log lines.
3. How `public_id` values are generated (it must be a cryptographically secure random UUID v4, for example `crypto.randomUUID()`), and for every table that has the column: is it `NOT NULL`, `UNIQUE`, `CHAR(36)`.
4. Every table that does NOT have a `public_id`, and whether it is ever referenced from the API (expected internal only: `otp_code`, `login_throttle`, `receipt_counter`, `_migrations`, maybe `payment_allocation`).
5. Any frontend code that assumes numeric ids (`parseInt` or `Number` on route params, `\d+` route patterns, numeric id comparisons).

## Part 1: One validator for every id parameter

1. Register a single param validator (for example `router.param` handlers or a shared middleware) that runs for EVERY route parameter whose name ends with `Id`. A value that is not a canonical UUID v4 (lowercase hex, 8-4-4-4-12) returns `404 {error: "not found"}`, the same status and body as an unknown id, so probing formats reveals nothing.
2. Body and query foreign keys (`room_id`, `bed_id`, `tenant_id`, `meter_group_id`, `before` cursors, filters) must also be format checked: a malformed value returns `400 {error: "invalid <field>"}`. A well formed id that does not exist or belongs to another account returns `404`, with identical wording whether it never existed or belongs to someone else.
3. A numeric value (for example `/rooms/12`, `{"room_id": 12}`) must never reach the database. It is rejected by the same validators.
4. Cursors use public ids only. A tampered cursor returns `400` or `404`, never a 500.

## Part 2: No numeric ids in responses

1. Add one serializer helper (for example `publicRow`) that every controller uses for rows from the database. It strips the numeric `id` and every internal numeric foreign key column (`owner_account_id`, `property_id`, `building_id`, `floor_id`, `room_id`, `bed_id`, `tenant_id`, `tenancy_id`, and so on) and exposes related records by their public ids under clear names. Check what the API returns today and keep existing response shapes (clients already depend on them), only remove what leaks.
2. Add a response guard middleware that is active only when `NODE_ENV=test` or `STRICT_ID_GUARD=true`. It walks every JSON response body and throws (failing the request with a loud message) if it finds a key named `id`, or ending in `_id`, whose value is a number. Keep a tiny allow list with a comment explaining each entry (for example `receipt_no` is a per account receipt number, not an id). It is off in production.
3. Fix every leak the audit finds. Report each one.

## Part 3: JWT without internal ids

1. Remove the numeric `uid` and `aid` claims from the JWT. The token carries only `sub` (user public id), `apub` (account public id), `role`, `iat`, `exp`. The token payload is readable by the client, so it must not reveal internal sequence numbers.
2. `requireAuth` resolves the internal ids from the database (it already checks user and account status with a 60 second cache). Key that cache by public ids. Keep `password_changed_at` and status checks working.
3. Existing sessions end at deploy (old tokens are refused with 401). Say so in the report and in `docs/DEPLOY_MILESWEB.md`. The frontend already signs out on 401.

## Part 4: Other leak surfaces

1. Error responses and messages never contain numeric ids or SQL text.
2. Sentry and any logging helper use public ids for tags (check `owner_account_public_id`, `user_public_id`, `request_id`).
3. Response headers contain no ids except `X-Request-Id` (a random UUID).
4. Document in `PROJECT_BRIEFING.md`: receipt numbers are per account sequences shown to the owner, they are not ids and are never accepted as route parameters.

## Part 5: Frontend (owner-web)

1. Remove any numeric id assumption found in the audit. Route params are opaque strings. React Query keys use the public id strings.
2. If a route param is not a valid UUID, show the existing not found screen without calling the API.
3. Sample data ids (mock files) may keep their fake values, but no screen may parse or compare them as numbers.

## Part 6: Tests (extend the existing suite, `_test` database guard stays)

1. IDOR suite, driven by data not by hand written lists: build a route registry by introspecting the Express app (every route, method and param names). The test fails when any route has a parameter ending in `Id` that is not covered by the shared validator. New routes added by later bricks are therefore checked automatically.
2. For every route family with an id parameter (property, building, floor, meter group, room, bed, and tenant, tenancy, charge, payment, occupant and extra when they exist):
   - A numeric id in the path returns `404 {error: "not found"}`.
   - A random valid UUID returns `404`.
   - Another account's real id returns `404` with exactly the same status and body as the random UUID (compare them), for GET, PATCH and DELETE.
3. Body and query foreign keys: numeric values and malformed strings return `400`, another account's valid id returns `404`.
4. Response scan: run a full flow (signup by seed helper, create property, building, floor, room, bed, meter group, and the T1 resources if they exist, read lists, structure, activity and summaries) and assert that no response contains a numeric `id` or numeric `*_id` key. The guard from Part 2 runs during this test.
5. JWT test: decode a real token and assert there are no numeric id claims.
6. Schema test: read `information_schema` and assert every table that is exposed through the API has `public_id CHAR(36) NOT NULL` with a unique index, and that no row has an empty or duplicate public id. Keep an explicit allow list of internal tables without it (with a comment for each), so a new table without `public_id` fails the test unless someone adds it to the list on purpose.
7. Prove the tests can fail: temporarily leak a numeric id from one endpoint and remove one validator, confirm the matching tests fail, then restore.

## Verification (stop after this and report)

1. `npm test` passes twice (print the summary line only), also on Node 22.
2. Dash scan passes for `backend/`, `owner-web/src`, `scripts/`, `docs/` and tests. `owner-web` build passes.
3. A live check with curl on the dev server: `GET /api/v1/rooms/12` gives 404, a login response and a token payload contain no numeric ids, a structure response contains none.
4. Report each leak found in Step 0 and how it was fixed, or say none were found.
5. Report PASS, FAIL or NOT TESTED per item with how you tested it.

Then print files created or changed, deferred items, and "Open questions".

## Out of scope

Changing the id format, entity prefixes, rewriting existing ids, rate limiting, new product features.
