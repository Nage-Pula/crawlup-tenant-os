# CC Prompt: Brick PA1, platform super admin and support impersonation (BACKEND + A SEPARATE ADMIN UI)

Fresh CC session. Best run after staging. Builds on S1 (route registry, role matrix, JWT), the audit log, and all account data.

Standing rules: read each file before editing, no em or en dashes anywhere, no git commands, Node 22, integer paise, UTC stored, public UUIDs only, mass-assignment guard, audit in the same transaction, every new route in backend/tests/route_registry.js and the role matrix, dev DB backup before the migration, all existing tests stay green. Keep it efficient: edit directly in default mode, no plan step, do not re-read files already read, and in the report give only counts, changed file names and key diffs. FIRST, check whether unused MCP servers are enabled in this CC session (about 21k tokens per request); if any are on and not needed, say so in the report.

Security rules that bind this brick:
A. Platform admins are CrawlUP staff, NOT users inside any owner_account. Separate table, separate login. They never appear in an account's user list.
B. Impersonation is READ ONLY by default: every write returns 403. A separate, explicit, time boxed "act as" is built later; leave it behind a feature flag, off by default.
C. Full audit: every admin login, account opened, impersonation start and end, and every action during impersonation goes to an append only platform_audit with admin id, target account, reason and time. Sessions are short (default 30 min) and expire.
D. The owner can see it: each impersonation writes an entry the owner reads in their own Activity as "CrawlUP support viewed your account on <time>".
E. No secrets on screen: never show password hashes, tokens, full ID numbers or UPI VPAs in the admin UI; the account privacy rules still apply.

Audit first (read only, 10 lines): login and JWT and requireAuth (S1), the role matrix and route registry, the audit service, how owner-web reads the current account, and whether any admin concept exists.

Backend (migration, guarded): platform_admin (id, public_id, email UNIQUE, name, password_hash, totp_secret, status, created_at, last_login_at; 2FA required); platform_audit (id, public_id, admin_id, action, target_account_id NULL, target_user_id NULL, reason VARCHAR(200) NULL, meta JSON with no PII, created_at; append only). First admin: a create_platform_admin CLI (TTY only, bcrypt, prints the TOTP setup once, idempotent, never in any seed, guarded by an env flag). Reuse the login throttle. The whole /platform surface is behind PLATFORM_ADMIN_ENABLED (off by default) and an optional IP allowlist. Separate auth: POST /platform/auth/login (email, password, TOTP); tokens carry a padm claim and a scope, are short lived, and are rejected by the normal app and the reverse. Admin API (all audited): GET /platform/accounts, GET /platform/accounts/:id, PATCH /platform/accounts/:id (plan, status, limits, feature flags), GET /platform/audit, GET /platform/stats. Impersonation: POST /platform/accounts/:id/impersonate { reason } returns a short lived READ ONLY token scoped to that one account; any write is 403; POST /platform/impersonation/end. Every route in the registry and role matrix; a normal owner or staff token gets 404 or 403 on every /platform route, a platform token must not work on normal routes.

Admin UI (separate surface, desktop first, usable at 320): /platform in owner-web: login with 2FA, accounts list with search, plan and status, account detail (plan, status, limits, flags, recent audit), a global audit view, and View as support, which opens the owner app read only with a persistent red banner "Viewing <account> as support, read only. Exit." Exit ends the session. No destructive actions in PA1.

Tests: separate admin login and 2FA; platform token refused on normal routes and owner token on platform routes; list and detail hide secrets; PATCH audited; impersonation read only, every write 403, start and end write both audit rows, the session expires; no numeric ids leak; registry and role matrix updated; migration twice a no-op; existing tests green.

Verify and report (short): npm test twice with counts, migration twice after backup, a curl walk (login, list accounts, impersonate read only, blocked write, end, audit rows shown), files changed, deviations, the MCP check result, open questions. Stop.
