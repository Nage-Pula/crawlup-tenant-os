# CrawlUP Rental OS: Codebase Report

Dated 2026-11-27. Read only snapshot of the repo at /Users/npula/Desktop/Projects/rental-saas.

Status tags used everywhere:

- Complete: built, wired end to end, and used.
- Partial: works but missing pieces (stated).
- Built not wired: code exists but nothing calls it yet.
- Stub: placeholder only.
- Mock data: runs on fake data, not real.

How this was made: six read only passes (database, backend foundation, backend features 1, backend features 2 with jobs and tests, owner-web with site, OCR with deploy and docs). Nothing was run, built, tested, migrated or committed. Where a file was only skimmed, the end of this report says so. Claims marked "uncertain" were not verified.

No secret values appear here. Env vars and keys are named only.

---

## 1. Overview and repo map

One line per top level folder.

| Folder or file | What it is | Status |
|---|---|---|
| backend/ | Express REST API (Node, CommonJS, mysql2). 38 test files. | Complete |
| owner-web/ | React + Vite PWA served at tenant.crawlup.in (owner and staff app, public pay page, platform admin UI, Tenant OS showcase landing). | Partial (Reports on mock data, Integrations partly static, tenant login is a stub) |
| site/ | Static React + Vite company site for crawlup.in (marketing, legal suite, leads form). | Complete |
| ocr-service/ | Python FastAPI OCR microservice (PaddleOCR, then Tesseract). | Built not wired on live (OCR deferred, not deployed) |
| database/ | migrations (0001 to 0024), seeds, local backups. | Complete |
| scripts/ | build-cpanel.sh (live path), backup.sh, AWS scripts, PWA icon script. | Complete (AWS scripts parked) |
| deploy/ | cPanel kit (live), AWS kit (parked), old Ubuntu/PM2 files (parked), dist-cpanel zips. | Complete for cPanel, parked for AWS |
| docs/ | Deploy runbooks, brick prompts, specs, UI reference boards. | Partial (some docs stale) |
| mobile/ | Only a README. Flutter apps planned, no code. | Stub |
| web/ | Only a README and a junk test.html. Next.js marketplace planned, no code. | Stub |
| release/ | One old AWS tarball (2026-11-24) and its sha256. Obsolete. | Stale |
| zimages/, image.png | Image assets (not inspected). | Uncertain |
| PROJECT_BRIEFING.md | 521 line briefing, appended brick by brick up to E1. | Partial (not updated past E1) |
| README.md (root) | Stale: says MySQL, lists Flutter and Next.js folders as if they exist, omits owner-web, site, ocr-service, deploy. | Partial |
| ecosystem.config.cjs | PM2 config (crawlup-api, crawlup-ocr). Parked path. | Built not wired |
| .nvmrc | `22` | Complete |
| release.env.local.example | Build env template (VITE_BASE_PATH, VITE_API_BASE_URL). | Complete |

### Service trees (key files only, no node_modules)

```
backend/
  app.js                    3 line Passenger startup file (requires src/server)
  src/server.js             boot: sentry, app, runtimeSettings.load, listen
  src/app.js                middleware order and router mounts
  src/config/               env.js, envCheck.js, runtimeSettings.js
  src/db/                   pool, ssl, migrate, typeCast, tx, scopedRepo, cli_common, seeds, CLIs
  src/http/                 router.js, inputGuard.js, responseGuard.js
  src/middleware/           requireAuth, requireRole, tenantScope, authCache, error, requestId, maintenance
  src/observability/        sentry.js, scrub.js
  src/storage/              index, keys, localDriver, s3Driver
  src/utils/                ids, phone, money, ist, rent*, occupancy, hash, gstin, upiVpa, fileSniff, datetime
  src/jobs/                 run.js, lock.js, 7 real jobs, stubs.js
  src/modules/              account audit analytics auth imports ocr payments_p1 platform
                            properties ratecard runtime_settings syslog team tenancy utilities
  tests/                    38 *.test.js, route_registry.js, helpers/
owner-web/
  src/main.jsx, App.jsx, routes.jsx, sw.js
  src/api/ (9 files)   src/screens/ (31)   src/components/ (~50)   src/charts/ (5)
  src/platform/        src/tenantos/ (showcase)   src/mock/ (2)   src/lib/   src/state/
  scripts/check-320.mjs, scope-showcase-css.mjs
site/
  src/App.jsx, pages/ (7), components/ (~22), lib/ (4), seo-data.js, legalContent.js
  scripts/generate-sitemap.js, prerender-meta.js, deploy/nginx-crawlup.in.conf, vercel.json
ocr-service/
  app/main.py, extractors.py, engine.py, preprocess.py, masking.py, filetype.py, observability.py
  tests/ (2 files), Dockerfile, requirements*.txt
database/migrations/0001 to 0024, database/seeds/ (5 SQL)
deploy/cpanel/ (site.htaccess, tenant.htaccess, env.production.example)
deploy/aws/ (README, nginx, systemd, certbot, bin, remote_release.sh, backend.env.example)
deploy/dist-cpanel/ (3 zips + 2 htaccess copies, gitignored)
```

---

## 2. Platform and stack

| Item | Detail | Status |
|---|---|---|
| Node version | `.nvmrc` is 22. build-cpanel.sh requires Node 22. backend/package.json says engines node >= 18 (floor, not the target). | Complete |
| Backend | Express 4, helmet, cors, morgan, express-rate-limit 8, mysql2, jsonwebtoken, bcryptjs, multer 2, csv-parse, xlsx (SheetJS tarball), @aws-sdk/client-s3 (lazy, only when STORAGE_DRIVER=s3), @sentry/node 11. No zod/joi (hand written validation). No cookie-parser. No mail library. | Complete |
| owner-web | React 18, Vite 5, react-router 6, TanStack Query 5, recharts 3, framer-motion, qrcode, @sentry/react 11, vite-plugin-pwa with workbox injectManifest. | Complete |
| site | React 18.3.1, Vite, framer-motion, lucide-react. Own History API router. No shared code with owner-web (showcase was copied). | Complete |
| ocr-service | Python 3.11, FastAPI 0.115.6, uvicorn 0.34, PaddleOCR 2.9.1 then pytesseract then EasyOCR (optional), OpenCV headless, Pillow, PyMuPDF. | Built not wired on live |
| DB engine | Dev is MySQL 9.4. Live is MariaDB 10.6 (MilesWeb cPanel). | See below |

### DB engine assumptions

- Code and migrations target MySQL 8 compatible SQL and were made portable to MariaDB 10.6 on 2026-11-25 (per memory notes).
- Portable choices in code: integer typed STORED generated columns only, LOWER(UUID()) instead of RANDOM_BYTES (0008 failed on live MariaDB before this), information_schema guards instead of CREATE INDEX IF NOT EXISTS, no FOR UPDATE OF alias, CHECK error 4025 mapped alongside MySQL 3819.
- MySQL leaning behaviour that was patched: JSON columns come back as strings on MariaDB, so `typeCast.js` parses named JSON columns.
- No stored procedures, triggers, FULLTEXT or expression defaults in migrations.

### How each service starts

| Service | Entry | Notes |
|---|---|---|
| backend (cPanel, live path) | `backend/app.js` via Passenger "Setup Node.js App", startup file app.js | Passenger supplies PORT. |
| backend (PM2, parked) | root `ecosystem.config.cjs`, script src/server.js, 127.0.0.1:4000 | Parked. |
| backend (systemd, parked) | deploy/aws/systemd/rentos-api.service, EnvironmentFile /etc/rentos/backend.env | Parked. |
| owner-web | Static Vite build, served as files on tenant.crawlup.in with an .htaccess. Dev: port 5173, proxies /api to localhost:4000. | |
| site | Static Vite build on crawlup.in. Build chain: generate-sitemap, vite build, prerender-meta. | |
| ocr-service | `uvicorn app.main:app --host 127.0.0.1 --port 8001` (Dockerfile uses 0.0.0.0:8001, one worker). | Not running on live. |

Which launcher is live is not provable from code. The docs say cPanel Passenger.

### Runtime relationships

```
crawlup.in (site, static)  --POST /api/v1/public/leads-->  api.crawlup.in (backend)
tenant.crawlup.in (owner-web, static PWA) --/api/v1/*-->   api.crawlup.in (backend)
backend --MariaDB 10.6 (127.0.0.1:3306)
backend --HTTP + X-Internal-API-Key--> ocr-service (OCR_SERVICE_URL)   [OFF on live]
backend --Meta Graph API--> WhatsApp (OTP, receipt)                     [needs live creds]
backend --Sentry, Slack webhook (critical events)
```

Site menus and the "Host Login" and "Tenant Login" pills link to tenant.crawlup.in. Owner-web's showcase landing posts leads to the same API.

---

## 3. Database layer

### 3.1 Migrations

All 24 are idempotent (CREATE TABLE IF NOT EXISTS, or information_schema check plus PREPARE for ALTERs). InnoDB, utf8mb4, utf8mb4_unicode_ci. The runner creates `_migrations` itself.

| # | Adds | Status |
|---|---|---|
| 0001 init | owner_account (plan, status, trial_ends_at, default_upi_vpa, payee_name), user (role owner/staff/tenant, unique owner+phone) | Complete |
| 0002 auth | otp_code (hashed legacy phone OTP) | Complete |
| 0003 property structure | property, building, floor, meter_group, room, bed; public_id on all | Complete |
| 0004 login hardening | idx_user_phone, login_throttle | Complete |
| 0005 | user.password_changed_at | Complete |
| 0006 activity_log | append only audit, changes JSON | Complete |
| 0007 dual mode | room.rent_basis, bhk, area_sqft, furnishing; bed.rent_paise; uq_bed_id_room | Complete |
| 0008 property types and config | wider property.type enum, property_config (labels, UPI, GST, escalation, proration), room unit_category and GST overrides, expanded rent_basis, CHECKs; backfill config rows using LOWER(UUID()) | Complete |
| 0009 | activity_log.property_public_id plus index, one time backfill | Complete |
| 0010 tenancy and rent | tenant, tenancy (generated open_bed_key and open_room_key unique keys), tenancy_occupant, tenancy_extra, tenancy_rent_change, rent_charge, receipt_counter, payment, payment_reversal, payment_allocation, tenancy_deposit_deduction | Complete |
| 0011 pay links | pay_link (token hash, one active link per tenancy), payment_submission (UTR unique when live), webhook_event | Complete |
| 0012 rate card | deposit, due day, late fee columns on property_config; sharing_rent; recurring_charge_default; tenancy late fee snapshot | Complete |
| 0013 utilities | utility_account, meter_reading, utility_bill, utility_charge_link; rent_charge.kind utility; new unique key replaces the old one | Complete |
| 0014 OCR | tenancy.agreement_text, tenant.id_doc_key and related columns | Complete |
| 0015 bulk import | import_batch, import_row, opening_entry, import_mapping_pref; tenant.external_ref; rent_charge.kind opening | Complete |
| 0016 platform admin | platform_admin (sealed TOTP), platform_audit, platform_impersonation; owner_account.limits_json and feature_flags_json | Complete |
| 0017 polish | plan enum adds enterprise; opening deposit and due columns on tenancy | Complete |
| 0018 leads | lead table (no IP stored) | Complete |
| 0019 R1 | user TOTP columns, owner_registration | Complete |
| 0020 R2 | user_backup_code, trusted_device | Complete |
| 0021 | system_event_log | Complete |
| 0022 | auth_otp_code (HMAC), user.two_factor_method | Complete |
| 0023 | px_analytics_event | Complete |
| 0024 | system_runtime_setting (AES-256-GCM values) | Complete |

Not verified on MariaDB 10.6: 0021 to 0024 (see section 11).

### 3.2 Tables (final state)

| Table | Purpose | public_id | JSON columns |
|---|---|---|---|
| owner_account | tenant account, plan, limits | yes | limits_json, feature_flags_json |
| user | owner, staff, tenant login; TOTP fields | yes | none |
| otp_code | legacy phone OTP | no | none |
| login_throttle | lockout per phone or key | no (PK phone) | none |
| property | property, 7 types | yes | amenities |
| property_config | labels, UPI, GST, deposit, late fee | yes | none |
| building, floor, meter_group, room, bed | structure | yes | none |
| sharing_rent, recurring_charge_default | rate card | yes | none |
| tenant | renter record | yes | none |
| tenancy | lease | yes | none |
| tenancy_occupant, tenancy_extra | occupants, extras | yes | none |
| tenancy_rent_change, tenancy_deposit_deduction | history | no | none |
| rent_charge | ledger | yes | none |
| receipt_counter | receipt numbers | no | none |
| payment | payments | yes | receipt_snapshot |
| payment_reversal | reversals | no | removed_allocations |
| payment_allocation | payment to charge split | no | none |
| pay_link, payment_submission | UPI link, UTR claims | yes | none |
| webhook_event | idempotency | no | none |
| utility_account, utility_bill, meter_reading | utilities | yes | none |
| utility_charge_link | bill to charge | no | none |
| import_batch | upload | yes | headers_json, mapping_json, created_counts |
| import_row | one row | no | raw_json, mapped_json, messages_json, result_json |
| opening_entry | opening deposit | yes | none |
| import_mapping_pref | remembered mapping | no | mapping_json |
| activity_log | owner audit | yes | changes |
| system_event_log | system log | yes | metadata_json |
| platform_admin, platform_audit, platform_impersonation | platform staff | yes | meta (audit) |
| lead | site leads | yes | none |
| owner_registration | register form | yes | none |
| user_backup_code, trusted_device, auth_otp_code | 2FA | no | none |
| px_analytics_event | analytics | no | meta_json |
| system_runtime_setting | settings vault | no | none |
| _migrations | runner tracking | no | none |

### 3.3 MySQL specific or portability flags

| Item | Detail | Status |
|---|---|---|
| JSON type | All JSON columns use the JSON type. On MariaDB it is LONGTEXT, so strings come back. | Complete |
| typeCast list | Parses these column names: amenities, changes, meta, receipt_snapshot, removed_allocations, headers_json, mapping_json, created_counts, raw_json, mapped_json, messages_json, result_json, limits_json, feature_flags_json. | Partial |
| typeCast gap | `metadata_json` (system_event_log) and `meta_json` (px_analytics_event) are NOT in the list. systemLog.service.js reads metadata_json on its own (handling uncertain). Whether px meta_json is read back is not verified. | Uncertain |
| Generated columns | Only STORED integer keys (open_bed_key, open_room_key, extra_key, utility_key, active_key, utr_live, fixed_live), "nullable key plus UNIQUE" pattern. | Complete |
| CHECK constraints | Many, added by guarded ALTER. MySQL error 3819, MariaDB 4025, both mapped to HTTP 400. | Complete |
| Migration runner | No transaction, no advisory lock, no checksum, no down migrations. A failed file is not recorded and re-runs. | Partial |
| Collation | utf8mb4_unicode_ci. | Complete |
| `GET_LOCK` | Used only by jobs/lock.js, not the DB layer. | Complete |

### 3.4 DB helper modules

| Module | What it does | Status |
|---|---|---|
| db/pool.js | mysql2 pool, UTC, utf8mb4, DATE as string, typeCast, TLS via ssl.js | Complete |
| db/ssl.js | TLS options, TLS 1.2 min, hostname verify, CA from DB_SSL_CA | Complete |
| db/migrate.js | `npm run migrate` runner | Complete |
| db/typeCast.js | JSON text to object on MariaDB | Partial (list gap above) |
| db/tx.js | withTransaction, retries deadlock 1213 up to 3 times | Complete |
| db/scopedRepo.js | owner scoped generic CRUD | Partial (only properties.repo.js uses it) |
| db/cli_common.js | CLI guard and prompts | Partial (connectionOptions() appears unused) |

### 3.5 Seeds and CLIs

| Script | Purpose | In package.json | Status |
|---|---|---|---|
| seed.js | runs database/seeds/*.sql plus tenancy demo; refuses in production | seed | Complete |
| seed_tenancy.js | demo and stress tenancies via services | seed:tenancy | Complete |
| seed_stress.js | Stress Test Owner, layout breaking data | seed:stress | Complete |
| create_owner.js | first owner, needs ALLOW_CREATE_OWNER and a TTY | create-owner | Complete |
| reset_owner_password.js | password reset | reset-owner-password | Complete |
| create_platform_admin.js | platform admin plus sealed TOTP, needs ALLOW_CREATE_PLATFORM_ADMIN | not in package.json (run with node) | Complete |
| database/seeds (5 SQL) | demo owner, PG, apartments, commercial | via seed | Complete (seed order dependency not verified) |

Excluded from the API zip: seed.js, seed_stress.js, seed_tenancy.js.

---

## 4. Backend foundation

### 4.1 Config and env

Env is loaded by `config/env.js` (dotenv, IPv4 first DNS, TZ default UTC, NODE_ENV defaults to production). In production `envCheck.js` throws one error listing every problem by name only. Status: Complete.

Env var names the code reads. "Req" means envCheck enforces it in production. Values never shown.

| Area | Names | Req or optional |
|---|---|---|
| Core | NODE_ENV, PORT (4000), HOST, TZ (UTC), TRUST_PROXY_HOPS (1), DISABLE_HTTP_LOG, RESPONSE_ID_GUARD (test only) | optional |
| DB | DB_HOST, DB_USER, DB_NAME, DB_PASSWORD | Req |
| DB | DB_PORT (3306), DB_POOL_LIMIT (10), DB_SSL (Req true when host is not loopback), DB_SSL_CA (Req when DB_SSL is true), DB_SSL_REJECT_UNAUTHORIZED | optional unless noted |
| Auth | JWT_SECRET (32+ chars, no placeholder) | Req |
| Auth | SESSION_IDLE_MINUTES (60), SESSION_MAX_HOURS (168), AUTH_CACHE_TTL_SECONDS (60), OTP_PEPPER, ALLOW_DEV_OTP (must NOT be true in production), ALLOW_DEV_SIGNUP, ALLOW_INTERNATIONAL_PHONES, OTP_EXP_MINUTES (legacy alias) | optional |
| Encryption | APP_ENCRYPTION_KEY (64 hex or 32 byte base64) | Req in current source |
| WhatsApp | WHATSAPP_API_VERSION, WHATSAPP_OTP_TEMPLATE_LANG (env only); vault keys with env fallback: WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID, WHATSAPP_OTP_TEMPLATE_NAME, WHATSAPP_REMINDER_TEMPLATE_NAME, WHATSAPP_RECEIPT_TEMPLATE_NAME, WHATSAPP_VERIFY_TOKEN | optional |
| Storage | STORAGE_DRIVER (local or s3), STORAGE_DIR (absolute, Req when local in prod), S3_BUCKET and AWS_REGION (Req when s3), S3_PREFIX | Req per driver |
| OCR | OCR_SERVICE_URL, OCR_INTERNAL_KEY, OCR_TIMEOUT_MS (25000) | optional by design |
| Sentry and alerts | SENTRY_DSN (vault, env fallback), SENTRY_TRACES_SAMPLE_RATE, VITE_SENTRY_DSN, OCR_SENTRY_DSN, SLACK_WEBHOOK_URL (vault) | optional |
| URLs and CORS | CORS_ORIGINS (https only, no wildcard) | Req |
| URLs and CORS | APP_BASE_URL, API_BASE_URL (vault, env fallback; APP_BASE_URL must be https if in env) | optional |
| Email (vault) | SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM | optional, no sender exists |
| Vault misc | OTP_EXPIRY_MINUTES (5), TRUSTED_DEVICE_DAYS (30), MAINTENANCE_MODE | optional |
| Rate limits | RATE_LIMIT_API_MAX and _WINDOW_SECONDS (600 per 900 s), RATE_LIMIT_AUTH_MAX and _WINDOW_SECONDS (20 per 900 s), RATE_LIMIT_PUBLIC_IP_MAX (30), _TOKEN_MAX (20), _SUBMIT_IP_MAX (10), _SUBMIT_TOKEN_MAX (6), _WINDOW_SECONDS (900), RATE_LIMIT_LEAD_IP_MAX (5), RATE_LIMIT_LEAD_WINDOW_SECONDS (3600) | optional |
| Jobs | JOB_TIME_LIMIT_SECONDS, JOB_BATCH_SIZE (500), JOB_MAX_ROWS (10000), BACKUP_DIR, IMPORT_DRAFT_DAYS (7) | optional |
| Platform admin | PLATFORM_ADMIN_ENABLED (must be exactly true or /platform is 404), PLATFORM_ACT_AS_ENABLED, PLATFORM_ADMIN_IP_ALLOWLIST, PLATFORM_TOTP_KEY, PLATFORM_IMPERSONATION_MINUTES (30), PLATFORM_TOKEN_MINUTES (60) | optional |
| CLI guards | ALLOW_SEED_IN_PRODUCTION, ALLOW_CREATE_OWNER, ALLOW_CREATE_PLATFORM_ADMIN | optional |
| Test | NODE_TEST_CONTEXT | n/a |

Notes:

- `OTP_PEPPER` is not required by envCheck. If unset it is derived from JWT_SECRET. `.env.example` recommends setting it.
- `JWT_EXPIRES_IN` is present in the local backend/.env but nothing reads it (dead variable).
- `backend/.env.example` contains a real looking SENTRY_DSN value (DSNs are public by design, but it is committed in an example file; flagged for review).

### 4.2 Foundation components

| Component | What it does | Status |
|---|---|---|
| runtimeSettings.js (vault) | Table system_runtime_setting, AES-256-GCM with APP_ENCRYPTION_KEY, key name bound as AAD. Lookup: DB row, then env, then default. Sync reads from memory, 30 s background refresh, hot reload via onChange listeners. 21 keys. | Complete (but see section 5.12 for unused keys) |
| db pool, ssl, migrate | See section 3. | Complete |
| JWT and sessions | HS256, claims sub (user public_id), apub, role, ls, exp. One token, sliding: after idle/6 age a fresh token comes in the `X-Refreshed-Token` header, capped by SESSION_MAX_HOURS. No separate refresh token. Password change invalidates older tokens. | Complete |
| requireAuth | Role and active status loaded from DB (not token), per process cache (max 60 s). Refuses legacy numeric id tokens. Handles read only support (impersonation) tokens: GET only, blocked paths, UPI redacted, every call audited. | Complete |
| requireRole | 403 unless role in list. Routes use owner and staff. Tenant role exists but no tenant routes are wired. | Complete |
| Login throttle | 5 failures in 15 min locks 15 min, DB backed, no account enumeration. | Complete |
| Password hashing | bcryptjs cost 10, min 8, max 72 bytes. | Complete |
| tenantScope middleware | Used on 3 routes only (account routes). Other routers depend on requireAuth plus per query owner filters. | Partial |
| scopedRepo | See 3.4. | Partial |
| Route id guard (http/router.js) | Any `*Id` param must be a UUID or the response is the same 404 as a foreign record, even before login. | Complete |
| inputGuard | Query keys ending _id and JSON body camelCase *Id keys must be UUIDs, else 400. | Complete |
| responseGuard | Test only. Fails any response containing numeric or non UUID ids. Hard off in production. | Complete |
| Error handler | Generic bodies for 4xx; 500 logs scrubbed info; CHECK violations (3819, 4025) map to 400 "invalid value". | Complete |
| DB error to HTTP mapping | ONLY CHECK violations are mapped globally. Duplicate key (1062) and FK errors (1451, 1452) fall to 500 unless a service catches them. Deadlock 1213 is retried in tx.js. | Partial |
| requestId | Accepts UUID x-request-id else generates one. | Complete |
| Maintenance mode | Vault MAINTENANCE_MODE gives 503 on /api except /api/v1/platform and /api/v1/public/runtime-config. | Complete |
| Rate limiting | express-rate-limit, in memory per process (not shared across instances). apiLimiter 600 per 15 min per IP; authLimiter on 8 auth paths 20 per 15 min; public pay limits per IP and per token; lead form 5 per hour per IP. Platform routes have no limiter seen (uncertain), they rely on the login throttle. | Partial |
| Storage | local and S3 drivers, key regex, SSE-S3, magic byte file sniffing. | Complete |
| Observability | Sentry (only with a DSN, scrubbed, never under test), scrub.js, Slack alert on critical syslog. | Complete |
| Route registry | tests/route_registry.js lists 157 routes with roles; routes.test.js fails if a route is added without an entry. | Complete |
| Hardening tests | hardening.test.js: every table must have public_id CHAR(36) NOT NULL UNIQUE except an allowlist of 17 internal tables, token claim shape, role from DB, no numeric id leaks. | Complete |

Middleware order in src/app.js: requestId, helmet, systemLog, corsGate, cors, morgan (dev), /health, /health/db, apiLimiter, authLimiter, express.json (100kb), inputGuard, responseGuard, maintenance, routers, notFound, Sentry handler, errorHandler.

Utils (all Complete except where marked): datetime, fileSniff, gstin, hash, ids, ist, occupancy, phone, rent, rentBasis, rentMath (BigInt paise math), upiVpa. `money.js`: Partial (caller usage not confirmed, uncertain).

---

## 5. Backend features

All routers are mounted in src/app.js under /api/v1. Role shorthand: staff means owner or staff role.

### 5.1 Dual mode, property types and config

| Item | Detail | Status |
|---|---|---|
| Types | pg, residential, hostel, independent_house, commercial, mixed_use, coworking. unitRules.js is the single table of allowed unit categories and rent bases per type. | Complete |
| Dual mode | Bed based (per_bed, per_desk) versus whole unit (flat, shop, office, house, cabin). | Complete |
| Routes | POST/GET /properties; GET/PATCH/DELETE /properties/:id; GET /properties/:id/structure; GET/PATCH /properties/:id/config; GET /dashboard; buildings, floors, rooms, beds, meter-groups CRUD. | Complete |
| Files | properties.service.js (1193 lines), repo, controller, validate, unitRules, errors, tenancyHooks (15 lines, wired). | Complete |
| Not consumed by owner-web | POST/PATCH/DELETE meter-groups, GET /rooms/:id, beds list and create, DELETE bed, building/floor/room list routes. Backend only (uncertain whether other flows reach them). | Built not wired (those routes only) |

### 5.2 Tenancy and rent ledger

| Item | Detail | Status |
|---|---|---|
| Routes | tenants CRUD and archive/restore; tenancies create, get, patch, rent-change, end, occupants, extras, opening-balance retry; GET /tenancy-defaults; payments record, list, get, reverse; GET /dues. | Complete |
| Files | tenants.service, tenancies.service (692), payments.service, ledger.js (391), reports.service, common, validate. | Complete |
| Rent generation | jobs/rent_generation.js calls ledger.generateCharges per tenancy (rent, extras, escalations, advance credit). Idempotent. | Complete |
| Not consumed by owner-web | GET /tenancies (list), PATCH /tenancies/:id, PATCH extras (grep found no use). | Built not wired (those routes) |
| Reminders | rent_reminders and lease_expiry_alerts jobs. | Stub |

### 5.3 Rate card

Routes: GET/PUT /properties/:id/sharing-rents, GET/POST/PATCH/DELETE /properties/:id/recurring-charges (writes owner only). Feeds tenancy defaults and import evaluation. Wired in owner-web. Status: Complete.

### 5.4 Payments and pay links (P1)

| Item | Detail | Status |
|---|---|---|
| Owner routes | pay-links POST/GET/DELETE per tenancy; payment-submissions list, count, get, screenshot, approve, reject. | Complete |
| Public routes | GET /public/runtime-config; POST /public/leads; GET /public/pay/:token; POST /public/pay/:token/submissions (multipart screenshot). No login, per IP and per token limits, no-store, uniform 404 on bad tokens. | Complete |
| Flow | Manual UPI plus UTR claim, owner verifies. No payment gateway by design. Token is 43 chars, sha256 hashed, 90 day expiry. | Complete |
| Receipt WhatsApp | Called after an owner approves a claim. | Complete (needs live WhatsApp creds) |
| GET /tenancies/:id/upi-link | No owner-web consumer found. | Built not wired |
| Cleanup | screenshot_cleanup job. | Complete |

### 5.5 Utilities and bills (E1)

| Item | Detail | Status |
|---|---|---|
| Routes | per property config, readings (photo upload), split preview, bills CRUD, distribute, reject, reverse, file, count, generate-fixed, board pay link. Multer 5 MB. | Complete |
| Methods | manual, submeter, fixed. | Complete |
| Email forward arrival and BBPS auto fetch | Accepted as config values, return "needs_setup, not connected yet". | Stub |
| Job | utility_fixed_bills (monthly). | Complete |
| UI | UtilitiesTab, Bills, MeterReading all use the API. | Complete |

### 5.6 OCR routes (backend side)

| Item | Detail | Status |
|---|---|---|
| Routes | GET /ocr/status; POST /ocr/scan-payment, scan-id, scan-bill, scan-document; GET /tenancies/:id/document-text. Staff, multer 10 MB. | Complete in code |
| Client | ocrClient.js posts to OCR_SERVICE_URL with X-Internal-API-Key, never throws, returns ocr_available false when not configured. Logs syslog event ocr.unavailable. | Complete |
| Production | OCR is deferred and not deployed. The live .env omits OCR_SERVICE_URL and OCR_INTERNAL_KEY, so every scan answers "not available" and users type values. | Built not wired on live |

### 5.7 Bulk import

Routes: GET /imports/template; POST /imports (owner, CSV or XLSX, 2 MB); GET /imports, /imports/:id, /rows; PATCH mapping; POST commit and reverse (owner); GET result.csv, result.xlsx, errors.csv. Files: imports.service (676), parse, evaluate, fieldMap, exports, undo. Job: import_cleanup. UI: ImportTenants. GET /imports (list) has no owner-web consumer. Status: Complete.

### 5.8 Platform admin

| Item | Detail | Status |
|---|---|---|
| Gate | Every /api/v1/platform route is 404 unless PLATFORM_ADMIN_ENABLED=true; optional IP allowlist. | Complete |
| Auth | Password plus TOTP in one request, hand written RFC 6238 TOTP, sealed secret, replay protection. Admins created only by CLI. | Complete |
| Routes | auth/login, auth/me; accounts list, create, get, patch (plan, status, limits, feature flags, trial extension); impersonate (read only, reason required); impersonation/end; audit; leads; registrations; users list, patch; reset-authenticator; stats; analytics/founder-px; runtime-settings (get, put, reveal, test). | Complete |
| Act as mode | Always refused (403) even if PLATFORM_ACT_AS_ENABLED is set. | Stub |
| UI | owner-web/src/platform has a caller for every route. Settings UI not browser checked (per memory). | Complete |
| Audit | platform_audit is append only; reveal audits the key name, not the value. | Complete |

### 5.9 Polish and plan limits

Routes: GET/PATCH /account/me, GET /account/usage. planLimits.js: Free 10 units, Pro 100, Trial and Enterprise unlimited, `limits_json.max_units` overrides, only new creates are blocked with PLAN_LIMIT_REACHED (403). Wired to UsageMeter and PlanLimitModal. Plan assignment is by platform admin only, there is no self serve billing. Status: Complete (no billing: Stub by design).

Team: GET/POST/PATCH /staff, POST /staff/:id/authenticator (owner only), abilities.js lists staff can and cannot do. Status: Complete.

Audit: GET /activity (owner), written by nearly every service. Status: Complete.

### 5.10 Leads

POST /api/v1/public/leads. Body: name, email, phone, message, service (rental_saas, custom, ecommerce, other), consent (must be true), website (honeypot, silently accepted and dropped). Stored in `lead`. IP not stored. Read in Platform > Leads. No email, Slack or WhatsApp notification fires when a lead arrives. Callers: site LeadForm and the owner-web showcase landing. Status: Complete (stored only, no alerting).

### 5.11 System event logs

GET /api/v1/system-logs (owner, own rows). A global middleware logs every /api answer 400 and above (5xx always, 4xx only for known accounts). Sources: api, auth, ocr, whatsapp, import, billing, system. `billing` has no caller found (uncertain). Critical events post to Slack when SLACK_WEBHOOK_URL is set. UI: SystemLogs. Status: Complete.

### 5.12 WhatsApp OTP, three templates and senders

| Item | Detail | Status |
|---|---|---|
| OTP send and verify | HMAC hashed code in auth_otp_code, 3 per 15 min per phone, 45 s resend, 5 attempts, enumeration safe, 502 on Meta failure. Only users with two_factor_method whatsapp_otp or both are eligible. Never tested against real Meta (token blanked in tests). | Complete (needs live creds) |
| Template 1 OTP (crawlup_login_otp) | Used at login. | Complete |
| Template 2 Reminder (rent_reminder_upi) | `sendRentDueReminder` exists. No caller anywhere. The Rent screen "Remind" button is a client side wa.me link, not this sender. | Built not wired |
| Template 3 Receipt (rent_receipt_confirmed) | `sendPaymentReceiptConfirmation` called fire and forget on claim approval. | Complete (needs live creds) |
| Webhook | WHATSAPP_VERIFY_TOKEN is stored and exposed in config but no webhook route exists and nothing reads it. | Stub |
| WHATSAPP_WABA_ID | Stored, no reader found (not exhaustively checked). | Uncertain |
| Legacy SMS OTP (otp.service.js) | No SMS provider in code. Code is shown only in dev. A phone with no authenticator and no WhatsApp choice has no delivery path in production except password login. | Stub (production) |

### 5.13 Registration, authenticator, recovery codes, trusted devices (R1 and R2)

| Item | Detail | Status |
|---|---|---|
| Register | POST /auth/register creates trial account (30 days), owner user, registration row, returns setup token plus TOTP secret. No email or SMS sent. | Complete |
| Register confirm | Confirms first code, returns eight recovery codes once. | Complete |
| Password login | Asks for the authenticator code when the user has a confirmed app and the browser is not trusted (this corrects the older memory note). | Complete |
| Recovery codes | 8 per user, bcrypt hashed, single use, race safe. | Complete |
| Trusted device | HttpOnly SameSite=Lax cookie crawlup_trusted_device, SHA-256 stored, TRUSTED_DEVICE_DAYS. POST /login-trusted. | Complete |
| Tenant login | Login screen in tenant mode shows "launching soon", no API call. Tenant role cannot use the app. | Stub |

### 5.14 Analytics (PX events, owner summary, founder PX)

| Item | Detail | Status |
|---|---|---|
| POST /analytics/track | Owner or staff only, batch max 25, returns 202, fire and forget insert. 4 event types, 16 allowed feature keys, PII filtering on meta and paths. | Complete |
| GET /analytics/summary | 6 IST months of rent due, collected and pending; occupancy; claim counts. Used by the Dashboard graphs. | Complete |
| GET /platform/analytics/founder-px | DAU, WAU, MAU, 30 day trend, 5 step funnel, top features, account health. UI: ProductHealth. | Complete |
| Cleanup | px_cleanup prunes events older than 180 days. | Complete |
| Caveats | Funnel "First Payment Verified" counts any recorded payment. Event type `onboarding_step` and some keys have no owner-web emitter found. | Partial |
| Gainsight PX tag | owner-web loads it only if VITE_PX_KEY is set. | Complete (optional) |

### 5.15 Runtime settings vault

| Item | Detail | Status |
|---|---|---|
| Vault, hot reload, masked list, reveal, public config | Working and tested (7 tests). Public route serves only VITE_SENTRY_DSN and MAINTENANCE_MODE. | Complete |
| Consumed for real | WhatsApp token, phone id, template names, SENTRY_DSN, SLACK_WEBHOOK_URL, APP_BASE_URL, OTP_EXPIRY_MINUTES, TRUSTED_DEVICE_DAYS, MAINTENANCE_MODE. | Complete |
| SMTP_* | Stored and TCP greeting tested only (login not tested). No mail library, no email is ever sent. | Stub |
| WHATSAPP_VERIFY_TOKEN | See 5.12. | Stub |
| OCR_SENTRY_DSN | Stored; the Python service reads its own .env. | Built not wired |
| Overall | Several stored settings have no consumer. UI not browser checked (per memory). | Partial |

---

## 6. Cron and jobs

Invocation: `node src/jobs/run.js <job>`. Exit 0 on ok, skipped_locked and not_implemented. Locking with MySQL `GET_LOCK` per job so overlapping runs skip. Output is one line with counts, no personal data.

| Job | What it does | Real or stub | Status |
|---|---|---|---|
| rent_generation | For every active tenancy: generate missing rent and extra charges up to current IST month, apply rent changes and escalations, apply advance credit. Idempotent. | Real | Complete |
| otp_cleanup | Deletes otp_code and stale login_throttle rows older than 24 h. Does NOT clean auth_otp_code, expired trusted_device or used user_backup_code. | Real | Partial |
| screenshot_cleanup | Deletes payment screenshots 90 days after approval, 30 days after rejection. | Real | Complete |
| import_cleanup | Deletes draft import batches older than IMPORT_DRAFT_DAYS (7). | Real | Complete |
| px_cleanup | Deletes px events older than 180 days. | Real | Complete |
| utility_fixed_bills | Monthly draft bill for fixed utility accounts. | Real | Complete |
| db_backup | Runs scripts/backup.sh (mysqldump), retention newest 7 plus 8 weekly. Needs mysqldump. No test covers it. Not scheduled anywhere. | Real | Partial |
| rent_reminders | Prints not_implemented. | Stub | Stub |
| lease_expiry_alerts | Prints not_implemented. | Stub | Stub |

### Scheduling

| Path | What is scheduled | Status |
|---|---|---|
| cPanel cron (live, DEPLOY_CPANEL.md section I) | rent_generation 00:10 IST, otp_cleanup daily 01:30, screenshot_cleanup 03:30, import_cleanup 03:45, px_cleanup 03:45, optional utility_fixed_bills 00:20. db_backup not added (left to cPanel and host backups). Logs to ~/rentos-logs/cron.log. | Complete (cron must be added by hand in cPanel; live crontab not verified) |
| AWS systemd (parked) | rentos-job@.service plus 4 timers in UTC: rent_generation 18:40, otp_cleanup hourly :07, screenshot_cleanup 03:30, px_cleanup 03:45. No timers for import_cleanup, utility_fixed_bills or db_backup. DEPLOY_AWS.md install steps list only three timers. | Parked |
| MilesWeb doc (superseded) | otp_cleanup hourly, db_backup 02:30 IST, rent_generation, screenshot_cleanup. No lines for import_cleanup, utility_fixed_bills or px_cleanup. | Stale |

Systemd timers are for AWS only. cPanel cron entries must be created by hand on MilesWeb.

---

## 7. owner-web (tenant.crawlup.in)

### 7.1 Boot and routing

Boot order (main.jsx): loadPx, initDebug, loadRuntimeConfig (GET /public/runtime-config, 2.5 s timeout, non blocking), initSentry, render inside AppErrorBoundary. A maintenance flag shows a "Back in a few minutes" page everywhere except /platform.

Top level routes: `/pay/:token` (PayPage, outside AuthProvider), `/platform/*` (PlatformApp, own login and token), everything else under AuthProvider.

| Route | Screen | Signed state |
|---|---|---|
| / | Entry: signed out shows Tenant OS showcase, signed in goes to /home (installed PWA signed out goes to /login) | both |
| /login, /login-host | Login (owner and staff) | signed out |
| /login-tenant | Login, tenant mode | signed out |
| /otp, /register | Otp, Register | signed out |
| * | NotFound | both |
| /properties/new, /account, /team (owner only) | AddProperty, Account, Team | signed in |
| /home /rooms /rooms/add /rooms/:id/edit /properties/settings /rent /activity /tenants /tenants/new /tenants/import /tenancies/new /tenancies/:id/pay /tenancies/:id/rent /tenancies/:id/end /payments/:id /tenants/:id /verify /reports /bills /bills/:id /meters /system-logs /integrations | see screen table | signed in, inside RequireProperty |

Signed in rules: no token redirects to /login. Roles other than owner or staff see "Tenant app coming soon". OwnerOnly screens show an "Owner only" state to staff (the API also refuses).

### 7.2 Screens

| Screen | API use | Status |
|---|---|---|
| Login | request OTP, trusted, password plus TOTP or recovery code; tenant mode shows launching soon | Complete (tenant mode: Stub) |
| Otp | SMS request, WhatsApp send and verify | Complete |
| Register | register, confirm authenticator, backup codes, QR | Complete |
| Dashboard | dashboard, activity, lazy OwnerGraphs (summary) | Complete (a "Reports" quick action is disabled "Coming soon") |
| Rooms, AddRoom | structure CRUD, rate card, meter groups | Complete |
| AddProperty, PropertySettings | create, config, RateCard, UtilitiesTab, PropertyManage | Complete |
| Rent | dashboard, dues, WhatsApp reminder link (client side wa.me) | Complete |
| Activity, SystemLogs | activity and system logs | Complete |
| Tenants, Tenant (split panel at 1024 px and wider) | tenant and tenancy calls | Complete |
| AddTenant | createTenant, scanId (OCR, dormant on live) | Complete |
| ImportTenants | imports API | Complete |
| Assign, RecordPayment, Receipt, ChangeRent, EndTenancy | tenancy and payment calls | Complete |
| Verify | claims list, approve, reject, screenshot, scanPayment | Complete |
| Bills, MeterReading | utilities API, scanBill | Complete |
| Integrations | GET /ocr/status plus static cards; email forward and BBPS show "Needs setup" | Partial |
| Team | staff API | Complete |
| Account | account, password, 2FA method, authenticator, backup codes, trusted devices | Complete |
| PayPage (public) | public pay get and submit; no login, no cookies, no analytics, robots noindex, QR drawn on the tenant's phone | Complete |
| Reports | KPIs, 12 month bars, occupancy line, report cards from `src/mock/`. Tagged "Sample data". Range chips are local state. "All properties", "Export all" and four download buttons disabled "Coming soon". | Mock data |
| NotFound | none | Complete |
| DeskTools search box | disabled, "Search is coming soon" | Stub |

Reports is the only screen that imports src/mock. owner-web/README.md is stale (says Rent, Activity and Tenant use mock data and names a Home.jsx that does not exist).

### 7.3 Tenant OS showcase landing (src/tenantos)

Copy of the company site's /tenant-os page, lazy loaded, wrapped in a `.ts` CSS scope. Includes hero with mode toggle, Showcase tour simulation, Calculator, Pricing (Starter Rs 0 up to 10 units, Pro Rs 299 up to 100, Enterprise Rs 799 unlimited, 20 percent annual discount), Faq, lead drawer. Lead form posts to /api/v1/public/leads. `analytics.js` only pushes to window.dataLayer, and owner-web has no GTM injection or consent banner, so those events go nowhere. Status: Complete (marketing); analytics events Built not wired.

### 7.4 API client

`api/client.js`: base is "" in dev (Vite proxy), VITE_API_BASE_URL in production. Token in localStorage key crawlup_token. Network failure throws status 0. A 401 with a token logs out. Sliding refresh by storing X-Refreshed-Token. 403 PLAN_LIMIT_REACHED raises a window event for the upgrade modal. Public calls use credentials omit. AuthContext verifies the token with GET /auth/me at load. Status: Complete.

### 7.5 PWA and service worker

- Manifest from vite-plugin-pwa: name CrawlUP, standalone, theme #0F2A6B, 192, 512 and maskable icons. registerType prompt.
- `sw.js` (workbox injectManifest): precaches built assets (2 MB cap); every /api/ request is NetworkOnly (no API data cached); navigation falls back to cached index.html; failed documents get offline.html; no push, no background sync.
- PwaStatus: offline banner, "Update available, Reload" (never auto reloads, hourly check), one time iOS install hint.
- Build plugin writes dist/.htaccess. Status: Complete.

### 7.6 Sentry, PX tracker, charts

| Item | Detail | Status |
|---|---|---|
| Sentry | Starts only if a DSN exists (runtime DSN from API first, then VITE_SENTRY_DSN). Scrubs data. AppErrorBoundary fallback with Try again and Reload. | Complete |
| PX tracker (in house) | pxTracker.js queues events, flushes every 10 s (batch 25, cap 200, keepalive fetch on tab hide) to POST /analytics/track. Events: page_view and feature_used keys. Stops on 401 or 403. | Complete |
| Gainsight PX tag | Loaded only if VITE_PX_KEY is set. Identifies by public ids only. Skipped on support sessions. | Complete (optional) |
| Charts | BarChart, LineChart, Donut, Sparkline are hand drawn SVG. OwnerGraphs uses recharts in a lazy chunk with real data. | Complete |

### 7.7 Platform admin UI

PlatformApp.jsx (495 lines), routes: Accounts, accounts/:id, registrations, users, leads, product (ProductHealth), settings (RuntimeSettings), audit. Own login, token in sessionStorage. SupportBanner shows a red read only bar during impersonation. Status: Complete (settings UI not browser checked).

### 7.8 Public files and scripts

- robots.txt disallows app paths but not /system-logs or /integrations. sitemap.xml has 3 URLs. A Google verification file and meta tag exist.
- `scripts/check-320.mjs` (2691 lines): 320 px layout guard needing the dev server, stress seed and dev:sweep. The report file in the repo covers only 1 state, so it was a partial run. Status: Complete (tool).
- README names scripts/make-pwa-icons.py in owner-web, which exists at repo scripts/ only.

---

## 8. site (crawlup.in)

| Route | Page | Status |
|---|---|---|
| / | HomePage (hero simulator, bento, roadmap, showcase, calculator, pricing, portfolio, company, faq, contact) | Complete |
| /tenant-os | RentalOsPage (full product page) | Complete (but see redirect conflict below) |
| /school-os | SchoolOsPage, "coming later" plus waitlist | Stub by design |
| /portfolio | four client sites | Complete |
| /contact | contact details plus LeadForm | Complete |
| /privacy-policy /terms /refund-policy /dpa /acceptable-use /security /grievance | LegalPage from legalContent.js, effective November 2026 | Complete |
| unknown | NotFoundPage, noindex | Complete |
| /rental-os, /rental-saas, /tenant-saas | client side redirect to tenant.crawlup.in, not in sitemap | Complete |

### SEO, sitemap, llms

- `seo-data.js` is the single source (12 indexed routes, five FAQs, JSON-LD for Organization, LocalBusiness, SoftwareApplication, FAQPage, BreadcrumbList).
- generate-sitemap.js writes sitemap.xml; prerender-meta.js writes per route head tags into dist (head only, the body is client rendered). Status: Complete.
- robots.txt allows crawlers including AI agents.
- llms.txt and llms-full.txt are hand written. llms.txt still links https://crawlup.in/rental-os, which now redirects. Status: Partial (stale link).
- The Google Search Console meta falls back to a literal placeholder string if VITE_GSC_TOKEN is not set.

### Leads form

LeadForm (drawer, /contact, home Contact, School OS waitlist) calls `POST {API}/api/v1/public/leads` (default https://api.crawlup.in). Fields: name, email, phone (optional), message, service, consent, website (honeypot). School OS sends service "other". 429 shows a "too many messages" text. No offline queue. Backend CORS must include https://crawlup.in. Status: Complete.

### Analytics and consent

Consent Mode v2 defaults are all denied. GTM or GA4 load only if VITE_GTM_ID or VITE_GA4_ID is set. The banner shows only when an ID is configured. By default no analytics script, cookie or banner exists. Status: Complete (dormant by default).

### Redirects to tenant.crawlup.in

| Where | What | Status |
|---|---|---|
| deploy/cpanel/site.htaccess (live) | https and www to apex; 301 of rental-os, rental-saas, tenant-saas, products, tenant-os, solutions, industries, platform to tenant.crawlup.in; /pricing to app #pricing; /demo to /contact; legacy legal paths; folder index; 404 to index.html | Complete |
| site/vercel.json | www to apex, legacy legal paths, /products and /pricing to app | Complete (not the live host) |
| site/deploy/nginx-crawlup.in.conf | same as vercel | Complete (not the live host) |

Inconsistency: sitemap, seo-data, the prerendered dist/tenant-os page and the nav treat /tenant-os as a real indexable page, but the live site.htaccess 301s /tenant-os to tenant.crawlup.in. On cPanel the page and sitemap entry are unreachable. site/README.md still lists /rental-os and "seven legal pages".

---

## 9. ocr-service

| Item | Detail | Status |
|---|---|---|
| Stack | FastAPI, CPU only. Engines tried in order: PaddleOCR, pytesseract, EasyOCR (optional). Lazy load. | Complete |
| Start | `uvicorn app.main:app --host 127.0.0.1 --port 8001`. OpenAPI docs disabled. | Complete |
| Auth | Header `X-Internal-API-Key` compared in constant time to OCR_INTERNAL_KEY. If the key is unset, everything except /health is refused (401). | Complete |
| GET /health | engine_ready, engine, model_load_state. Open. | Complete |
| POST /extract/payment | UPI screenshot (GPay, PhonePe, Paytm, BHIM): utr_number, extracted_amount_paise, status_detected, confidence, raw_lines. Image only, 5 MB. | Complete |
| POST /extract/id-card | Aadhaar, PAN, driving licence: id_type, full_name, id_last4, dob, confidence. Never the full number. 5 MB. | Complete |
| POST /extract/bill | amount_paise, due_date, units, consumer_no, biller_guess (about 22 boards), confidence. Image or PDF, 10 MB. | Complete |
| POST /extract/document | text, blocks, confidence. Image or PDF, 10 MB. | Complete |
| Safety | Magic byte file sniff, ID masking to last 4 characters (including raw_lines), nothing written to disk, raw text never logged, pixel bomb guard, PDFs capped at 3 pages. | Complete |
| Tests | 18 test functions with mocked OCR text (not run). | Complete |
| Backend link | ocrClient.js posts to it. Code ships inside rentos-api.zip. | Built not wired on live |
| Production use | NO. DEPLOY_CPANEL.md says OCR is "deferred, not deployed" (cPanel Passenger cannot run FastAPI). The live .env deliberately omits OCR_SERVICE_URL and OCR_INTERNAL_KEY. DEPLOY_AWS.md says "not deployed yet". | Built not wired |

Env names: OCR_INTERNAL_KEY (required, missing from .env.example), OCR_SENTRY_DSN, OCR_ENV. A local ocr-service/.env exists (names only inspected).

---

## 10. Deploy and ops

### 10.1 cPanel runbook (live, MilesWeb, docs/DEPLOY_CPANEL.md)

| Step | Action |
|---|---|
| 0 | On the Mac run `scripts/build-cpanel.sh` (Node 22) to produce deploy/dist-cpanel/. |
| A | crawlup.in: remove old Next.js files, keep .well-known and cgi-bin, extract crawlup-site.zip into public_html, upload site.htaccess as .htaccess. |
| B | tenant.crawlup.in: extract tenant-app.zip, upload tenant.htaccess as .htaccess. |
| C | Database and user created with all privileges; host 127.0.0.1:3306, DB_SSL false. |
| D | api.crawlup.in subdomain with AutoSSL. |
| E | Setup Node.js App: Node 22, Production, root rentos-api, startup file app.js; extract rentos-api.zip; create ~/rentos-storage (700); copy env.production.example to .env (600); Run NPM Install. |
| F | `npm run migrate` in the nodevenv shell. |
| G | First owner: `ALLOW_CREATE_OWNER=true node src/db/create_owner.js` (password login). |
| H | Restart (button or touch tmp/restart.txt). |
| I | Cron lines (section 6). |
| J | Smoke tests: /health, /health/db, 401 on /api/v1/properties, pay page not found view. |
| K | Not covered: OCR, SMS/DLT, WhatsApp, lead email SMTP, db_backup. |

The doc is stale: it says 18 migrations (current is 24), and its env block and env.production.example do not list APP_ENCRYPTION_KEY or OTP_PEPPER. Status: Partial.

### 10.2 The three bundles (built 2026-11-26 02:47 by build-cpanel.sh)

| Zip | Contents | Status |
|---|---|---|
| rentos-api.zip (283 KB) | app.js, package.json and lock, src/ (all modules), database/migrations (20 files, 0001 to 0020), scripts/backup.sh, .env.production.example. No .env, node_modules, tests or seed scripts. | Complete (behind source) |
| tenant-app.zip (1.0 MB, 18 files) | owner-web build with VITE_BASE_PATH=/ and VITE_API_BASE_URL=https://api.crawlup.in, sw.js, manifest, offline.html, assets, icons. No .htaccess, no source maps. | Complete (behind source) |
| crawlup-site.zip (826 KB, 44 files) | site build with VITE_APP_URL=https://tenant.crawlup.in, prerendered page folders, sitemap, robots, llms files, favicon, og image. | Complete (current) |

Build guards: fails if the tenant build lacks api.crawlup.in or has localhost:4000; fails if the site build has localhost or app.crawlup.in; fails if any zip contains .env, node_modules, .map, .pem, tests or seeds; scans for a leaked local JWT secret. `deploy/dist-cpanel/` is gitignored.

### 10.3 The two htaccess files

| File | Does | Status |
|---|---|---|
| site.htaccess (crawlup.in, 4.2 KB) | Indexes off; force https and bare domain; block dotfiles except .well-known; 301s for old Next.js paths; folder index rewrite; security headers (nosniff, Referrer-Policy, X-Frame-Options DENY); html no-cache, assets cached 1 year; HSTS commented out | Complete |
| tenant.htaccess (tenant.crawlup.in, 3.5 KB) | https redirect; block dotfiles; SPA fallback; PWA files never rewritten; real 404 for assets; no-referrer on /pay/*; no-cache for sw, index, offline, manifest; HSTS commented out | Complete |

### 10.4 AWS files (parked for later)

The AWS kit is for later and has never been run on AWS (per DEPLOY_AWS.md). The docs describe EC2, RDS MySQL 8.4 and S3; the word "Lightsail" does not appear in the files read, so the Lightsail target is not what the files describe.

| File or set | Detail | Status |
|---|---|---|
| deploy/aws/ (README, backend.env.example, remote_release.sh, bin/rentos-cli, certbot, nginx, systemd) | Server side install, rollback, nginx, units, timers | Parked |
| ecosystem.config.cjs (root) | PM2 crawlup-api and crawlup-ocr | Parked |
| deploy/nginx-crawlup.conf, deploy/setup-ubuntu.sh | Older Ubuntu 24.04 plus PM2 plus Nginx path | Parked |
| scripts/deploy_aws.sh, rollback_aws.sh, smoke_staging.sh, package-release.sh | AWS release tooling (only first lines read) | Parked |
| docs/DEPLOY_MILESWEB.md | Marked superseded; lists only migrations 0001 to 0009 | Stale |
| release/ tarball | Older than all three zips | Stale |

### 10.5 Env vars needed on the live server for a healthy boot (names only)

From envCheck.js, a build from current source needs:

- NODE_ENV=production
- DB_HOST, DB_USER, DB_NAME, DB_PASSWORD
- JWT_SECRET (32+ chars, not a placeholder)
- **APP_ENCRYPTION_KEY** (64 hex or 32 byte base64). Required by current source. The deployed Nov 26 zip does not check it, so a rebuilt zip will refuse to start until it is added.
- CORS_ORIGINS (https origins including tenant.crawlup.in and crawlup.in)
- STORAGE_DRIVER with STORAGE_DIR (absolute) or S3_BUCKET plus AWS_REGION
- DB_SSL (true if the DB host is not loopback, then DB_SSL_CA and a hostname)
- ALLOW_DEV_OTP must not be true
- PLATFORM_ADMIN_ENABLED (only if the platform admin should exist)

Recommended: **OTP_PEPPER** (not enforced; derived from JWT_SECRET if unset), APP_BASE_URL (can live in the vault), TRUST_PROXY_HOPS. Neither APP_ENCRYPTION_KEY nor OTP_PEPPER appears in DEPLOY_CPANEL.md or env.production.example.

---

## 11. Tests

| Item | Detail |
|---|---|
| Runner | `npm test`: pretest (`node tests/setup.js`) then `node --test tests/*.test.js`. Node built in runner plus supertest. |
| Size | 38 test files. Static grep count of top level test or it calls is 632. Memory notes recorded 507 (E1) and 574 (MariaDB run on 2026-11-25). The real runtime total was not verified (nothing was run). |
| Engine | A real MySQL protocol server from backend/.env, database `rental_saas_test` (name must end in `_test`). setup.js creates it and applies all 24 migrations on every run. Dev engine is MySQL 9.4. MariaDB only if env points at one (memory recipe: mariadbd on port 3307). |
| Test env | NODE_ENV=development, dev OTP on, WhatsApp token blank (never calls Meta), fixed APP_ENCRYPTION_KEY and JWT_SECRET, temp storage dir, huge rate limits, RESPONSE_ID_GUARD on. |

Areas covered (grep counts): account 10, analytics 4, audit 34, auth 17, dualmode 25, dues 13, env_check 21, followups 20, hardening 10, import 22, isolation 4, leads 5, linux_case 3, manage 14, mass_assignment 7, multiproperty 63, ocr 12, payment_submission 36, payments 32, phone 7, platform 19, pol1 10, properties 14, ratecard 25, recovery 17, registration 20, rent 28, roles 3, routes 12, runtime_settings 7, session 6, storage_driver 17, system_logs 2, team 17, tenancy 34, utilities 29, whatsapp_otp 10, whatsapp_templates 3. Registry test checks all 157 routes and cross account isolation.

### NOT covered

- MariaDB 10.6 for the newer migrations. The last recorded MariaDB green run (574 tests) predates 0022 to 0024, the vault and WhatsApp OTP. There is no automated engine parity gate.
- Browser click throughs and any owner-web or site tests (none found in scope). The runtime settings UI was not browser checked.
- Real Meta WhatsApp calls, real Slack, SMTP, Sentry delivery; S3 against real AWS (driver tested with a fake client).
- db_backup job and backup.sh (no test).
- Stub jobs (only run.js behaviour).
- otp_cleanup versus auth_otp_code and trusted_device (the job does not touch them).
- Systemd timers, cron lines, Passenger, nginx, htaccess rules.
- OCR service tests exist (18) but were not run, and the backend to OCR path on a live engine is untested.
- Platform act as (refused), a WhatsApp webhook (none), lead notifications (none).

---

## 12. Build status versus live

All three zips were built 2026-11-26 02:47. Whether they were uploaded to the live host is unknown (uncertain). "Changed since" is by file modification time versus the zip.

| Bundle | Source | Changed since zip | Rebuild needed |
|---|---|---|---|
| crawlup-site.zip | site/ | 0 source files | No. Current. |
| tenant-app.zip | owner-web/ | 31 files: package.json and lock, routes.jsx, main.jsx, App.jsx; platform/ (RuntimeSettings, api, PlatformApp, ProductHealth); charts/OwnerGraphs; screens (AddProperty, AddTenant, RecordPayment, Verify, SystemLogs, Dashboard, Login, Rent, Otp, Account); base.css; components (PayLinkCard, PxPageTracker, AppErrorBoundary, SideNav); lib (pxTracker, sentry, runtimeConfig); api (auth, properties, rent) | Yes. Ships PX tracker, runtime settings UI, system logs and later changes. |
| rentos-api.zip | backend/ plus migrations | 47 source files (package.json and lock, .env.example, server.js, app.js, maintenance and error middleware, config/runtimeSettings, env, envCheck, sentry and scrub, db ssl and pool, jobs run and px_cleanup, payments_p1 services and routes, syslog, auth (security, routes, whatsappOtp, service, controller, otp, whatsapp.sender), platform routes and audit, ocr routes, imports.service, runtime_settings, analytics (4 files), audit actions and categories, team abilities) plus 10 test files | Yes. |
| Migrations | database/migrations | Not in the api zip: 0021_system_event_log, 0022_whatsapp_otp, 0023_px_analytics_event, 0024_runtime_settings. Zip has 0001 to 0020. | Yes, then run `npm run migrate` on the server. |

What a deploy of the current source requires (stated, not recommended): rebuild with build-cpanel.sh, upload the api and tenant zips, `npm install` (package.json changed), run migrations 0021 to 0024, and have APP_ENCRYPTION_KEY in the live .env before restart. The new px_cleanup job also needs a cron line. The older release/ tarball (2026-11-24) is an obsolete AWS package.

---

## 13. Known gaps and risks

Pending items only, consolidated, no fixes proposed.

### Built not wired

- `sendRentDueReminder` and the WhatsApp reminder template have no caller. The Rent screen reminder is a client side wa.me link.
- OCR on live: ocr-service, backend OCR client and routes, owner-web scan buttons all exist but OCR is not deployed, so all scans return "not available".
- OCR_SENTRY_DSN in the vault has no consumer in this repo.
- Backend routes with no owner-web caller: meter-group create/update/delete, GET /rooms/:id, bed list and create, DELETE bed, building/floor/room list routes, GET /tenancies list, PATCH /tenancies/:id, PATCH extras, GET /tenancies/:id/upi-link, GET /imports list.
- owner-web showcase analytics events (window.dataLayer) have no consumer.
- Root ecosystem.config.cjs, deploy/aws, deploy/setup-ubuntu.sh, deploy/nginx-crawlup.conf and AWS scripts: parked.
- db/cli_common.connectionOptions(), possibly unused. money.js usage uncertain.

### Stubs

- rent_reminders and lease_expiry_alerts jobs.
- SMTP settings (stored, tested by TCP greeting only, no mail is ever sent).
- WHATSAPP_VERIFY_TOKEN stored, no webhook route.
- Legacy SMS OTP has no provider (production dead end for users with no authenticator or WhatsApp choice, except password login).
- Tenant login and tenant app ("launching soon").
- Platform act as mode (always refused).
- Utility email forwarding and BBPS auto fetch ("needs setup").
- School OS page (waitlist only), mobile/ and web/ folders (README only).
- No billing or self serve plan change. Plans are set by a platform admin.
- Leads are stored only. No alert when a lead arrives.
- Desk search box disabled. Reports download and export buttons disabled.

### Mock data

- Reports screen (KPIs, charts, report cards) runs on src/mock/ data, tagged "Sample data".

### Untested or unverified on the live engine

- MariaDB 10.6 for migrations 0021 to 0024, the vault, WhatsApp OTP and analytics. Last recorded MariaDB green run predates them.
- typeCast list omits metadata_json and meta_json (read back behaviour on MariaDB not verified).
- Real Meta WhatsApp delivery, Slack, Sentry, S3 (never exercised against real services in tests).
- Runtime settings UI not browser checked. No browser click throughs of any screen.
- Whether the live crontab contains the cron lines, and which jobs run on the live host.
- Whether the Nov 26 zips were uploaded, and which migrations the live database has (at best 0001 to 0020).
- Which launcher is live (Passenger, PM2 or systemd): docs say Passenger.

### Config and ops risks

- A rebuilt api zip will not boot without APP_ENCRYPTION_KEY, which neither DEPLOY_CPANEL.md nor env.production.example lists. OTP_PEPPER is unenforced and also unlisted.
- DEPLOY_CPANEL.md says 18 migrations; DEPLOY_MILESWEB.md lists 9 and is superseded; DEPLOY_AWS.md install steps omit the px_cleanup timer; AWS has no timers for import_cleanup, utility_fixed_bills or db_backup; cPanel and MilesWeb docs disagree on otp_cleanup frequency.
- db_backup is scheduled nowhere and untested. Backups rely on the host.
- otp_cleanup does not prune auth_otp_code, expired trusted_device or used user_backup_code rows.
- Rate limits are in memory per process (not shared across instances). Platform routes have no express limiter (uncertain).
- Only CHECK violations are mapped globally. Duplicate key and FK errors become 500 unless a service catches them.
- Migration runner has no transaction, no lock, no checksum.
- tenantScope and scopedRepo are lightly adopted. Isolation rests on per query owner filters, which the route registry and isolation tests exercise.
- Platform reveal returns plaintext secrets to any admin (audited).
- backend/.env.example holds a real looking SENTRY_DSN value. JWT_EXPIRES_IN is a dead variable in the local .env.
- Founder funnel step "First Payment Verified" counts any recorded payment. Some analytics keys and event types have no emitter.

### Docs and content drift

- Root README.md, docs/README.md, backend/README.md, owner-web/README.md and site/README.md are stale in places (MySQL, Flutter and Next.js, Home.jsx, /rental-os, "seven legal pages").
- PROJECT_BRIEFING.md stops at brick E1 (no R1, R2, PX, vault, leads or site bricks).
- /tenant-os is in the sitemap and prerendered but 301ed to the app on the live host. llms.txt links the redirected /rental-os.
- Site Search Console meta writes a placeholder when VITE_GSC_TOKEN is unset.
- robots.txt for owner-web omits /system-logs and /integrations.
- owner-web/public has no make-pwa-icons.py, though its README names it.
- web/test.html is a large pasted junk file. localDriver comment omits pdf.

---

## Files read in full, sampled, and not read

Counts are by the six read passes. "Full" means read end to end (or the stated lines). The rest was sampled.

### Read in full

- database/migrations 0001 to 0024 (0001 first 39 lines in full); backend/src/db pool, ssl, migrate, typeCast, tx, scopedRepo, cli_common; utils/ids.js.
- backend: package.json, .env.example, README, app.js, src/app.js, src/server.js, config/*, middleware/*, http/*, observability/*, storage/*, most utils, auth (routes, controller, service partial, token, security, loginThrottle, errors, otp, whatsapp sender, whatsappOtp, authenticator), platform (routes, auth, session, audit, totp, service), analytics (routes and 3 services), runtime_settings (connectionTests, slack), payments_p1/leads.service, all of src/jobs, route files for properties, tenancy, utilities, ocr, imports, public, account, team, audit, syslog; planLimits, abilities, categories; tests/route_registry, hardening, setup, helpers/env.
- owner-web: package.json, vite.config.js, index.html, main, App, routes, sw.js, api/client, auth, account, AuthContext, lib/pwa, px, pxTracker, sentry, runtimeConfig, appInfo, AppErrorBoundary, PxPageTracker, SampleDataTag, AppShell, mock/*, OwnerGraphs, platform/api, SupportBanner, tenantos Landing, config and lib, screens Reports, Integrations, Tenant, public robots, sitemap, offline.
- site: package.json, vite.config.js, vercel.json, README, index.html, main, App, lib/*, seo-data, scripts, LeadForm, ConsentBanner, Contact, SeoHead, HomePage, SchoolOsPage, LegalPage, NotFoundPage, ContactPage, PortfolioPage, robots, nginx conf.
- ocr-service: README, Dockerfile, requirements x2, .env.example (names), main, masking, filetype, observability, engine, preprocess; backend ocrClient and ocr.routes.
- deploy: cpanel (3 files), aws README, backend.env.example, systemd units and timers, nginx-crawlup.conf, setup-ubuntu.sh, ecosystem.config.cjs, build-cpanel.sh, envCheck.js, DEPLOY_CPANEL.md; root README, .nvmrc, .gitignore, docs/README, mobile and web READMEs.
- Memory file project-mariadb-live-host.md.

### Sampled only

- Service internals (validation rules, edge cases, error codes) for properties, tenancy, ratecard, payments_p1 services, utilities, ocr.service, imports (evaluate, fieldMap, parse, exports, undo), ledger. Exports, routes and key lines checked, not line by line.
- backend seeds and CLIs (headers), utils ist, occupancy, rentMath (first lines), tests/helpers world and fixtures (heads), all test bodies (names and counts by grep).
- owner-web: 27 of the 31 screens (imports and API calls checked by grep), SideNav, BottomNav, PwaStatus, install.js, PlatformApp (route table by grep), ProductHealth, RuntimeSettings, BarChart, LineChart, Donut, Sparkline, tenantos components, check-320.mjs (header), base.css and tokens.css (not opened), most lib helpers (money, ist, debug, rateCard).
- site: legalContent.js (section titles), RentalOsPage (headings), Hero, Nav, Roadmap, Company, llms files (heads), Drawer, Pricing, Portfolio, Bento, Showcase, Calculator, Faq, Footer, FloatingDemo, FloatingWhatsApp.
- ocr-service: extractors.py (316 lines, header and function list), tests (counts).
- deploy and docs: DEPLOY_AWS.md and DEPLOY_MILESWEB.md (headings and greps), STRESS_SEED.md (head), PROJECT_BRIEFING.md (headings), docs/prompts, specs and ui-reference (file names and README head), scripts other than build-cpanel.sh (first lines), remote_release.sh, rentos-cli, certbot hook, AWS nginx files (names), site.htaccess (partly), zip contents (listed with unzip -l only).

### Could not read or not opened

- Real values of any .env (names only by design).
- Contents of zimages/, image.png, database/backups/*.sql, release/ tarball, ocr-service/.venv311 and .pytest_cache, node_modules, dist.
- The live server: live crontab, live .env, live database state, whether zips were uploaded, and which migrations are applied. None are observable from this repo.
