# Brick U3: PWA, error monitoring (Sentry) and audit trail

Three independent parts. Each part has its own verification and can be run on its own. Run them in this order unless Nage says otherwise:

- Part C (audit trail, backend): can run any time, even before Brick U2.
- Part B (Sentry, backend and frontend): after Part C.
- Part A (PWA, frontend): after Brick U2 is done and checked, because the install icon and layout depend on the responsive shell.

Part D (log shipping to Axiom or Better Stack) is optional and off by default.

## Rules for this whole brick

1. Audit before edit. For the part you are running, complete its audit step and print the report before changing any file.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, UI copy, docs. Use commas, periods, colons or parentheses.
4. Money is integer paise. Timestamps are UTC in the database, shown in IST only at the display edge.
5. Never print secret values (JWT secret, DB password, Sentry DSN, tokens) in output or logs.
6. Never send personal or sensitive data to third party services: no OTP codes, no `devCode`, no passwords, no JWTs, no full phone numbers, no request bodies from `/auth/*`.
7. Hosting reality: the target is shared cPanel hosting (Phusion Passenger). No always on workers, no queues, no reliable WebSockets. Build locally and upload artifacts. Everything here must work inside the normal Express process and a static frontend build.
8. If something is unclear or conflicts with the code, stop and list it under "Open questions" instead of guessing.
9. Backend gaps already known (PATCH mass assignment on building, floor, meter group and bed, multi account OTP) are not fixed in this brick. Do not widen them. Audit records must only store whitelisted fields.

## What Nage does outside the code

1. Create two free Sentry projects (one React, one Node.js) and put the two DSNs in the local `.env` files (`VITE_SENTRY_DSN` for owner-web, `SENTRY_DSN` for backend). Leave them empty to keep Sentry disabled.
2. Decide later whether to turn on Part D.

## Part C: Audit trail (activity_logs)

Purpose: a permanent, owner visible record of important business actions. This is separate from system logs and from Sentry.

### C0 Audit (read only)

Report in 12 lines or fewer: which services and controllers perform writes (properties, buildings, floors, rooms, beds, meter groups, auth), where `req.context` is available, which writes already use a transaction, and whether a request id exists today.

### C1 Migration

Create `database/migrations/0004_activity_log.sql` (idempotent style like the existing migrations) for a table `activity_log`:

| Column | Notes |
|---|---|
| id | BIGINT UNSIGNED primary key, auto increment |
| public_id | CHAR(36) unique |
| owner_account_id | BIGINT UNSIGNED, foreign key to owner_account (CASCADE) |
| actor_user_id | BIGINT UNSIGNED null, foreign key to user (SET NULL) |
| actor_role | VARCHAR(20) null |
| action | VARCHAR(64), for example `property.create` |
| entity_type | VARCHAR(40), for example `property` |
| entity_public_id | CHAR(36) null |
| summary | VARCHAR(255), short human readable text |
| changes | JSON null, only whitelisted fields as `{field: {from, to}}` |
| ip | VARCHAR(45) null |
| user_agent | VARCHAR(255) null |
| request_id | CHAR(36) null |
| created_at | DATETIME(3), default UTC_TIMESTAMP(3) written explicitly by the app |

Indexes: `(owner_account_id, created_at)`, `(owner_account_id, entity_type, entity_public_id)`, `(owner_account_id, action)`. The table is append only: no update or delete code paths anywhere. Run `scripts/backup.sh` before applying the migration. Money values inside `changes` stay in paise.

### C2 Backend code

1. `backend/src/modules/audit/actions.js`: one file of action name constants. Implement now: `auth.login_otp`, `auth.login_password`, `auth.password_set`, `property.create`, `property.update`, `property.delete`, `building.create`, `building.update`, `building.delete`, `floor.create`, `floor.update`, `floor.delete`, `room.create`, `room.update`, `room.delete`, `bed.create`, `bed.update`, `bed.delete`, `meter_group.create`, `meter_group.update`, `meter_group.delete`. Reserve these names in comments for later bricks, do not implement: `tenant.create`, `tenancy.assign`, `tenancy.end`, `rent.payment_recorded`, `rent.payment_reversed`, `agreement.change`.
2. `audit.service.js` with `record(ctx, {action, entityType, entityPublicId, summary, changes})`. It reads the actor, role, ip, user agent and request id from the request context. Redact any key named password, code, token or hash. Truncate `summary` to 255 characters.
3. Request id middleware: accept a valid incoming `x-request-id` or generate a UUID, attach it to `req` and return it in the response header. Use it for audit rows.
4. Call `record` after each successful write in the services listed above. Where a service already uses a transaction (or gets one in the future, such as `createRoom`), pass the connection so the audit row commits with the data. For the actions marked as money or agreement events in the future list, the audit write must be inside the same transaction, document this in the file header. For current non money events, if the audit insert fails, log the error and continue the request.
5. Auth events record the user, never the phone number. Failed logins are not stored in this table (they belong in system logs).
6. `GET /api/v1/activity`: owner role only (staff gets 403). Cursor pagination (`limit` default 25, max 100, `before` cursor on id), optional filters `entity_type`, `action`, `from`, `to`. Response `{ items: [{public_id, action, entity_type, entity_public_id, summary, actor: {public_id, name, role}, created_at}], next_cursor }`. Always scoped by `owner_account_id`. Do not return ip, user agent or `changes` in this list.
7. Never expose internal numeric ids.

### C3 Verification

1. Migration applies and is idempotent on a second run. Build and dash scan pass.
2. Create, update and delete a property, room and bed through the API. Confirm one audit row per action with correct actor, entity and `changes`, and no secrets.
3. Tenant isolation: a token from another account cannot read these rows.
4. Staff token gets 403 on `GET /activity`. Owner token gets the list.
5. Confirm there is no code path that updates or deletes `activity_log` rows.
6. Report PASS, FAIL or NOT TESTED for each.

## Part B: Sentry

### B0 Audit (read only)

Report in 10 lines or fewer: where the backend entry point and error handler are, how `owner-web` mounts (`main.jsx`), and how the build is produced (Vite).

### B1 Backend (`@sentry/node`)

1. Initialise at the very top of `server.js` before other requires, only when `SENTRY_DSN` is set. Options: `environment` from `NODE_ENV`, `release` from `package.json` version, `sendDefaultPii: false`, `tracesSampleRate: 0.1`.
2. Add the Sentry Express error handler after the routes and before the existing `errorHandler`. Report only 5xx errors and unexpected exceptions. Do not report 400, 401, 403, 404, 409 or 429.
3. `beforeSend` scrubbing: drop request bodies for any route under `/api/v1/auth`, remove `authorization` and `cookie` headers, mask phone numbers (keep the last 2 digits), remove any field named password, code, otp, devCode, token.
4. Tag events with `owner_account_public_id`, `user_public_id`, `role` and `request_id`. Never set the phone as a user field.
5. Keep the existing "internal error" responses to clients unchanged.

### B2 Frontend (`@sentry/react`)

1. Initialise in `main.jsx` only when `VITE_SENTRY_DSN` is set. `environment` from `import.meta.env.MODE`, `release` from a `VITE_APP_VERSION` value, `tracesSampleRate: 0.1`.
2. Session replay on errors only: `replaysSessionSampleRate: 0`, `replaysOnErrorSampleRate: 1.0`, with `maskAllText: true`, `maskAllInputs: true`, `blockAllMedia: true`. Explain in the report that this keeps phone numbers, names and rent amounts out of replays.
3. Wrap the app in a Sentry error boundary with a friendly fallback screen ("Something went wrong", a Reload button, and the error id) that matches the design tokens.
4. Network errors: capture failed API calls with status 500 and above and network failures from `api/client.js`, as breadcrumbs plus an event. Do not capture 4xx. Never attach request or response bodies, never the token.
5. `beforeSend` removes `authorization` headers and masks phone numbers in URLs and messages.
6. Source maps: build with hidden source maps (`build.sourcemap: 'hidden'`). Do not upload from the server. Document in `owner-web/README.md` how Nage uploads them from his own machine with `sentry-cli` after a local build, and that map files must not be uploaded to the hosting folder.

### B3 Verification

1. With empty DSNs the app and backend run exactly as before (Sentry fully disabled, no console noise).
2. Add a temporary dev only route or button that throws, trigger it, and confirm the event shape locally. If Nage has not set a DSN, say NOT TESTED against the real Sentry and describe what was checked instead. Remove the temporary trigger afterwards.
3. Confirm by reading code and a sample payload (without printing the DSN) that auth bodies, tokens and phone numbers are scrubbed.
4. Build passes, dash scan passes, no `console.` calls added in `owner-web/src`.

## Part A: PWA

### A0 Audit (read only)

Report in 10 lines or fewer: current `manifest.webmanifest`, `index.html` head tags, the Vite base path handling (`VITE_BASE_PATH`), and the available logo files.

### A1 Implementation

1. Use `vite-plugin-pwa` (or an equivalent hand written setup if it conflicts with the `.htaccess` post build plugin). The manifest and service worker must respect `VITE_BASE_PATH` (scope, `start_url`, icon paths).
2. Manifest: name "CrawlUP", short name "CrawlUP", `display: standalone`, `theme_color` `#0F2A6B`, `background_color` `#F5F8FE`, `orientation: any`. Icons: 192, 512 and a maskable 512, generated from `crawlup-logo.png` on a white rounded background so the maskable safe zone is respected. Add `apple-touch-icon` (180) and the iOS meta tags in `index.html`.
3. Service worker caching rules (important):
   - Cache only the static app shell and built assets (precache).
   - Never cache `/api` requests. API calls are network only. No offline copies of tenant, rent or auth data.
   - Navigation requests fall back to the cached `index.html`, and when offline and the shell is missing show a simple offline page.
   - New version flow: when a new service worker is waiting, show a small non blocking "Update available, Reload" banner. Never force reload in the middle of a form.
   - Make sure the `.htaccess` fallback and the service worker do not conflict (the worker file and manifest must be served with correct content types and must not be rewritten to `index.html`).
4. Install experience: a small "Install app" button in the user menu that appears only when the browser fires `beforeinstallprompt` and the app is not already installed. On iOS (no prompt event) show a one line hint "Share, then Add to Home Screen" the first time, dismissible, stored in `localStorage`.
5. Offline behaviour: when the network is down, show a clear banner "You are offline" and keep the last rendered screen visible, with data requests failing gracefully through the existing error states.
6. Do not use push notifications, background sync or any storage of sensitive data in this brick.

### A3 Verification

1. `npm run build` passes and the output contains the manifest, service worker and icons at the expected paths for both `VITE_BASE_PATH=/` and `/owner/`.
2. Inspect the generated service worker and confirm no `/api` route is cached.
3. Run a Lighthouse PWA or installability check if a browser is available, otherwise say NOT TESTED and list what Nage should check in Chrome DevTools (Application tab: manifest, service worker, installability).
4. Dash scan passes, no `console.` calls added.

## Part D (optional, keep disabled): system log shipping

Only if Nage asks. Replace `console.error` and `morgan` with a structured JSON logger (pino) that writes to stdout with a request id, level and route, and redacts authorization, password, code and token fields. Add an optional shipper controlled by `LOG_SHIP_TARGET` (`none` by default, `axiom` or `betterstack`) and a token env var, using batched HTTPS posts from the running process with a bounded buffer that drops logs on failure. It must never block a request and never ship request bodies. Do not enable it by default.

## Final report format (after each part)

Files created or changed, verification results (PASS, FAIL or NOT TESTED with how you tested), deferred items, and "Open questions". Do not claim the UI looks correct.

## Out of scope

Rent and tenancy business logic, push notifications, offline data sync, the Flutter app, replacing the backend language, fixing the known PATCH and OTP issues.