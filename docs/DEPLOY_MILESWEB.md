> **SUPERSEDED (Brick DEPLOY1).** The live deploy target is MilesWeb cPanel with three addresses (crawlup.in, tenant.crawlup.in, api.crawlup.in). Follow [DEPLOY_CPANEL.md](DEPLOY_CPANEL.md). This older guide is kept for reference only and is no longer maintained (it assumed `app.` and `api.` subdomains and Node 20).
>
> Earlier note (Brick H2): The deployment target is now AWS (EC2, RDS, S3). Follow [DEPLOY_AWS.md](DEPLOY_AWS.md). This MilesWeb guide is kept for reference only and is no longer maintained: its cron times, `.htaccess` and Passenger steps do not apply on AWS. The legacy zips can still be built with `scripts/package-release.sh --target milesweb`.

# Deploying to MilesWeb shared hosting (cPanel, Passenger)

Written for the person doing the first deploy and every later release. Plain steps, in order.

## How to read the "Assumption" markers

Nothing in this guide was tested on a real MilesWeb server. Everything about MilesWeb is an assumption until you confirm it. Each one is marked **ASSUMPTION** where it appears, and all of them are collected in section 11 ("What to confirm on the server"). Tick them off on the first deploy and correct this document if one is wrong.

Placeholders you replace: `CPANELUSER` (your cPanel username), `example.com` (your domain), `DBNAME`, `DBUSER`, `STRONG_PASSWORD` (a long random password you create, never written in any file in this repo).

What the host gives us (as stated by the brief): Phusion Passenger through cPanel "Setup Node.js App", MySQL on the same host, a static frontend in a subdomain folder, no workers, queues, WebSockets, Docker or PM2, scheduled work only through cPanel cron. We build on our own machine, upload zips, and run only `npm install --production` on the server.

---

## 1. Domain layout

Pick one. Recommended: two subdomains.

| Option | Frontend | API | Good | Bad |
| --- | --- | --- | --- | --- |
| A (recommended) | `https://app.example.com` | `https://api.example.com` | Clean separation. The API app root is outside the web folder. Easy to move the API later. | Cross origin, so CORS must be right (`CORS_ORIGINS=https://app.example.com`). Two AutoSSL certificates. |
| B | `https://example.com/` and `https://example.com/app/` | `https://example.com/api/` served by Passenger on a path | One origin, no CORS. | Passenger on a sub path next to a static site and `.htaccess` rewrites can clash. The frontend base path and the API path must not overlap. Harder to debug. |

**Decided: option A (`app.` and `api.` subdomains).** This guide uses it. If you ever switch to B, build the frontend with `--base-path /app/` and set `--api-url https://example.com` (the API routes already start with `/api/v1`), and confirm the Passenger path mapping.

Steps in cPanel:

1. Subdomains: create `app.example.com` (document root e.g. `/home/CPANELUSER/app.example.com`) and `api.example.com`. For the API subdomain the document root only holds what Passenger needs, because the Node app is attached to this domain in section 3. Do not put the Node source in the document root.
2. SSL: open "SSL/TLS Status" and run AutoSSL for both subdomains. Wait until both show a valid certificate.
3. Force HTTPS: the frontend `.htaccess` in section 5 forces HTTPS for `app.example.com`. For `api.example.com`, add the same redirect (see 5.4) in the document root `.htaccess` of that subdomain, or use the "Force HTTPS Redirect" toggle in "Domains" if your cPanel has it.

**ASSUMPTION:** AutoSSL issues certificates for new subdomains automatically and quickly, and MilesWeb's plan includes it.

---

## 2. Database

Create the database and a dedicated user in cPanel "MySQL Databases" (cPanel prefixes names with your username, so the real names look like `CPANELUSER_rental`).

1. Create database `CPANELUSER_rental` (this is `DBNAME`).
2. Create user `CPANELUSER_rentapp` (this is `DBUSER`) with `STRONG_PASSWORD`.
3. Add the user to the database. In the privileges screen choose only what is needed.

Normal running needs only: SELECT, INSERT, UPDATE, DELETE. Migrations additionally need: CREATE, ALTER, INDEX, REFERENCES. Backups with `--routines` may need extra read rights (see the assumption below).

If the cPanel privilege screen only offers "ALL PRIVILEGES" or a checkbox list, use the checkbox list and tick:

- For migration time: SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES (and DROP is not needed).
- After migrations finish, return to the screen and untick CREATE, ALTER, INDEX, REFERENCES if you want the app user at the minimum. Tick them again before the next release that includes migrations.

The same thing as SQL, for a terminal or a host that allows it (shared hosts often do not allow `GRANT`; use cPanel if it fails):

```sql
-- Run once as a privileged user. Placeholders only.
CREATE USER 'DBUSER'@'localhost' IDENTIFIED BY 'STRONG_PASSWORD';

-- Day to day:
GRANT SELECT, INSERT, UPDATE, DELETE ON `DBNAME`.* TO 'DBUSER'@'localhost';

-- Only while running migrations:
GRANT CREATE, ALTER, INDEX, REFERENCES ON `DBNAME`.* TO 'DBUSER'@'localhost';
-- ...and to take them away again afterwards:
REVOKE CREATE, ALTER, INDEX, REFERENCES ON `DBNAME`.* FROM 'DBUSER'@'localhost';

FLUSH PRIVILEGES;
```

Set `DB_HOST=localhost` (MySQL is on the same host). Tables use utf8mb4.

### Running the migrations

The migration files are in `database/migrations/` inside the backend zip: `0001_init.sql`, `0002_auth.sql`, `0003_property_structure.sql`, `0004_login_hardening.sql`, `0005_password_changed_at.sql`, `0006_activity_log.sql`, `0007_dual_mode_structure.sql`, `0008_property_types_config.sql`, `0009_activity_property.sql`. There is no ORM and no prisma. Migration 0004 adds an index on `user(phone)` and the `login_throttle` table for the password lockout. Migration 0005 adds `user.password_changed_at` (the time of the last password change, used to end older sessions). Migration 0006 creates the `activity_log` table (the audit trail, see below). Migration 0007 adds the flat (apartment) columns to `room` and the optional rent override to `bed` (see "Apartments and PGs" below); it only adds columns and a key, existing rooms stay as rooms rented by the bed. Migration 0008 adds the new property types, the `property_config` table (one row per property, filled in for every existing property), `room.unit_category`, the granular rent bases (it renames `per_unit` to `per_flat` and gives those rooms the `flat` category) and three CHECK constraints (see "Property types and per property settings" below); the CHECK constraints are enforced on MySQL 8.0.16 or newer and MariaDB 10.2 or newer, older MySQL (5.7) accepts and ignores them, so the application checks the same rules itself. Migration 0009 adds `activity_log.property_public_id` (the public id of the property a row is about, NULL for sign in and account rows) with an index, and fills it once for the existing rows; that backfill is the only UPDATE ever run against `activity_log`, the application itself still only inserts and reads. They need the INDEX, CREATE and ALTER rights listed above (and REFERENCES for 0006's foreign keys), and all are safe to run twice.

Option 1, terminal (recommended, because it records what was applied in the `_migrations` table and skips files already applied): in the cPanel Terminal, enter the Node environment (the command is shown at the top of the Node.js App screen, see section 3), then:

```
cd /home/CPANELUSER/rental-saas-api
npm run migrate
```

The migration tool tries `CREATE DATABASE IF NOT EXISTS`. On shared hosting that is normally denied for the app user, and the tool prints a note and carries on with the database you created in cPanel.

Option 2, phpMyAdmin (if there is no terminal): select the database, open the "Import" tab, import `0001_init.sql`, then `0002_auth.sql`, then `0003_property_structure.sql`, then `0004_login_hardening.sql`, then `0005_password_changed_at.sql`, then `0006_activity_log.sql`, then `0007_dual_mode_structure.sql`, then `0008_property_types_config.sql`, then `0009_activity_property.sql`, in that order. Importing by hand does not fill the `_migrations` table, so a later `npm run migrate` would try to run them again. After a manual import, run this once in the SQL tab so the tool knows they are done:

```sql
CREATE TABLE IF NOT EXISTS `_migrations` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(191) NOT NULL,
  `applied_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_migrations_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO `_migrations` (`name`) VALUES ('0001_init.sql'), ('0002_auth.sql'), ('0003_property_structure.sql'), ('0004_login_hardening.sql'), ('0005_password_changed_at.sql'), ('0006_activity_log.sql'), ('0007_dual_mode_structure.sql'), ('0008_property_types_config.sql'), ('0009_activity_property.sql');
```

(Confirm the exact file names in the folder before running the insert.) Take a backup before every migration (section 8.2).

### Creating the first owner account (there is no signup yet)

Use the `create-owner` command. It runs in the cPanel Terminal, inside the Node environment, from the application root, after the migrations. It is interactive and refuses to run unless you set `ALLOW_CREATE_OWNER=true` for that one command:

```
cd /home/CPANELUSER/rental-saas-api
ALLOW_CREATE_OWNER=true node src/db/create_owner.js
```

(`ALLOW_CREATE_OWNER=true npm run create-owner` does the same.) It asks, in order: account name (the PG business name), owner name, phone, then asks you to confirm by typing `yes`, then asks for a password twice.

- The phone is normalised: a 10 digit number becomes `+91` plus the digits, and anything else must be `+` and a country code and number (E.164, 10 to 15 digits). The normalised number is shown before you confirm.
- The password is typed at a hidden prompt (nothing appears while you type), must be at least 8 characters, and is stored only as a bcrypt hash. It is never accepted as a command argument (the command refuses any argument), never read from the environment, never printed and never logged.
- It creates the owner account (plan `trial`, status `active`) and the owner user in one transaction.
- It is safe to run again: if that phone already exists in an account with that exact name, it prints "Nothing to do", changes nothing and does not touch the password. To change a password later, use a separate step (not covered here).
- It needs a real terminal. It refuses to run when input is piped, because the password could not be hidden.
- Do not add `ALLOW_CREATE_OWNER` to `.env`. Typing it in front of the command keeps it off disk and off by default.

After this, password login works with no SMS: open `https://app.example.com`, choose password login, enter that phone and password. This is how the first real login works until SMS exists (a later brick). OTP login still needs SMS, so it cannot deliver codes on the server yet.

### Resetting an owner password

Use `reset-owner-password` when an owner forgot the password. Same rules as `create-owner`: terminal only, hidden prompts, no arguments, and it refuses unless you set `ALLOW_CREATE_OWNER=true` for that one command:

```
cd /home/CPANELUSER/rental-saas-api
ALLOW_CREATE_OWNER=true node src/db/reset_owner_password.js
```

It asks for the phone, shows the account name and asks you to type `yes`, then asks for the new password twice (at least 8 characters). If the same phone owns several accounts it asks for the exact account name first. It changes only `password_hash` and also clears the password lockout for that phone, so the owner can log in straight away. It also records `password_changed_at`, so every session signed in before the reset is refused within about a minute (the app caches the user check for at most 60 seconds). New logins work straight away.

### Changing a password from the app

`POST /api/v1/auth/set-password` with `{"password": "...", "currentPassword": "..."}`. A user who already has a password must send `currentPassword`; a wrong one answers 403 (not 401, so the app does not sign the user out) and counts in the same lockout as password login. A user with no password yet can set one with the normal token. A successful change ends all other sessions and the response includes a fresh `token` for the current one. The owner-web app has no screen for this yet.

### Apartments and PGs (rent by the bed or by the whole flat)

One property can hold both. Each room has a rent basis:

- `per_bed` (PGs and hostels): the room has beds and `base_rent_paise` is the monthly rent PER BED. A single bed can have its own rent (`bed.rent_paise`), otherwise it uses the room rent.
- `per_flat` (apartments, called `per_unit` before migration 0008): the room is a whole flat with no beds, `base_rent_paise` is the monthly rent of the WHOLE FLAT, and `capacity` is the maximum number of occupants (1 to 20). BHK, area in sq ft and furnishing are optional details of a flat.

Every other basis (`per_shop`, `per_office`, `per_house`, `per_sqft`) is also a whole unit with no beds; `per_desk` is bed based like `per_bed` (a desk is a bed row). Which kinds a property may hold is in the next section. A room with beds cannot become a whole unit until its beds are removed, and a whole unit can become a room with beds (its BHK, area and furnishing are cleared and no beds are created). Once tenancies exist the basis can no longer be changed for a room that has any. The structure endpoint reports occupancy for beds and for whole units separately (never added together), with whole percentages rounded half up.

### Property types and per property settings

A property has one of seven types: `pg`, `hostel`, `residential`, `independent_house`, `commercial`, `mixed_use`, `coworking`. The type decides which unit kinds (`room.unit_category`) it may hold and how each is rented (`room.rent_basis`). The table lives in one place (`backend/src/modules/properties/unitRules.js`), is enforced on create AND update, and the API reports it as `allowed_units` on every property so a client never copies it:

| Property type | Allowed unit_category : rent_basis |
|---|---|
| pg, hostel | room : per_bed |
| residential | flat : per_flat or per_sqft |
| independent_house | house : per_house, flat : per_flat |
| commercial | shop : per_shop or per_sqft, office : per_office or per_sqft |
| mixed_use | shop, office, flat, room, house, each with its own basis from the rows above |
| coworking | room (a desk hall) : per_desk, cabin : per_office, office : per_office or per_sqft |

A create body may leave out `unit_category` and `rent_basis`: the main kind of the type fills them in (a PG gets a room by the bed). A mixed use property, or a basis that fits two kinds, needs `unit_category`. A wrong pair is `400 unit_category not allowed for this property type` or `400 rent_basis not allowed for this unit_category`. Changing the type of a property that already holds units the new type does not allow is `409`. `per_sqft` needs `area_sqft` above 0 and clearing it is refused; `base_rent_paise` is then the rate per sq ft and `monthly_rent_paise` (in every room response) is rate times area, in integer paise.

Each property has one `property_config` row (`GET` and `PATCH /properties/:propertyId/config`, `PATCH` is owner only because a UPI VPA redirects rent money): `unit_label` and `unit_label_plural` (display only), `upi_vpa` and `upi_payee_name` (the VPA falls back to the owner account default, the payee to `owner_account.payee_name`), `gst_enabled` with `gst_rate_bps` (0 to 2800), `escalation_enabled` with `escalation_pct_bps` (0 to 5000) and `escalation_cycle_months` (1 to 60), and `proration_enabled`. Nothing that touches money switches on by itself, for any property type: a new property starts with GST off (rate 0) and the yearly rent increase off, and the host turns each one on with a plain toggle (day based part months, `proration_enabled`, starts on). Turning GST on needs a rate above 0 (400 otherwise); turning it off keeps the stored rate but units that inherit resolve as off. A unit can override the GST (`gst_override` true or false, `gst_rate_bps_override`; null, the default, inherits the property) and every room response carries `gst: {enabled, rate_bps, source: "unit" | "property"}`. A unit override ON works while the property GST is off, and an override ON with no rate is a 400 while the property rate is 0. Changing the config never touches existing units, tenancies or charges. `GET /api/v1/dashboard?property_id=<id>|all` reports occupancy in separate groups (`beds`, `flats`, `shops_offices`, `desks`, zero groups left out) and, for `all`, a `by_property` list; an id the account does not own is `404`.

### Account UPI details, and who may add a property

`GET /api/v1/account/me` returns `{account: {public_id, name, plan, status}}` for every signed in role, and for the owner only also `default_upi_vpa` and `payee_name` (null when not set). `PATCH /api/v1/account/me` is owner only (staff and tenants get 403) and accepts only `default_upi_vpa` (name@bank, at most 100 characters, the same rule as the per property config) and `payee_name` (at most 100 characters); `null` or an empty string clears a value, any other field is `400 field not allowed: <name>`. The change is recorded as `account.update` with the VPA value redacted. `POST /api/v1/properties` is owner only (staff get 403); staff can still read and edit the structure.

### Audit trail (activity log)

Every successful change to properties, buildings, floors, meter groups, rooms and beds (create, update, delete), and every successful sign in or password change, writes one row to the `activity_log` table: who (the user and role, never the phone number), what, when (UTC), and for updates the old and new values of the fields that changed. Failed logins, failed requests and updates that change nothing are not recorded. Owners read it with `GET /api/v1/activity` (staff and tenants get 403): newest first, `limit` (default 25, maximum 100), `before` (the `next_cursor` of the previous page), and the filters `entity_type`, `action`, `from` and `to` (ISO 8601, UTC). The list never returns the IP address, the browser string, the changed values, the property link or internal numeric ids. The optional filter `property_id=<uuid>` (migration 0009) returns only the rows about that property and everything inside it (building, floor, meter group, room, bed, settings), including rows of things deleted later; a malformed, repeated, empty or foreign id is `404 {"error": "property not found"}`.

- The table is append only: the application only inserts and reads. Deleting an owner account deletes that account's log with it (cascade), and deleting a user keeps their rows with the actor cleared.
- If an audit insert fails, the request still succeeds and the server log gets one line `audit record failed action=... code=...` (never the values). Inside a transaction (room, bed and property create, building delete, room update) the row commits or rolls back together with the data.
- Every response carries an `X-Request-Id` header (a valid incoming UUID is reused). It is stored on the audit rows, so a row can be matched to a request.
- Not recorded yet: the `create-owner` and `reset-owner-password` commands (they run without a web request).

### Password lockout

Five wrong password attempts for one phone within 15 minutes lock that phone for the next 15 minutes (HTTP 429), whatever the IP address, and a successful login clears the count. The answer is identical for phones that do not exist. If an owner is locked out, either wait 15 minutes or run `reset-owner-password`.

---

## 3. Node.js app in cPanel ("Setup Node.js App")

Create the application with these values.

| Field | Value |
| --- | --- |
| Node.js version | Pick Node 20 or 22 (the repo's `.nvmrc` files pin 22 for local work). Do not pick 24: on the development machine Node 24.7.0 crashed intermittently on exit (exit code 139, about 12 percent of runs of a tiny script), which would make cron jobs report spurious failures, and 18, 20 and 22 did not. `package.json` declares `"node": ">=18"`. Booting, `/health`, password and OTP login and a cron job were run locally on Node 18.20.8, 20.20.0 and 24.7.0 (22 was only checked for the exit behaviour). **ASSUMPTION:** MilesWeb offers Node 20 or 22. |
| Application mode | Production |
| Application root | `rental-saas-api` (resolves to `/home/CPANELUSER/rental-saas-api`, outside any web folder) |
| Application URL | `api.example.com` (leave the path empty) |
| Application startup file | `app.js` |

`app.js` at the root of the backend zip just loads `src/server.js`. Passenger requires a startup file and takes over the listening socket.

### Environment variables

Two ways to give the app its settings. This guide uses a `.env` file because cron jobs cannot see variables typed into the cPanel screen.

**Use a `.env` file in the application root, mode 600**, and do not also type the same names into the cPanel screen (two sources drift apart). The file is read from the working directory of the process, so the app must be started from the application root and cron lines must `cd` there first (they do, see section 6).

**ASSUMPTION:** Passenger starts the app with the application root as the working directory.

Create the file on the server (File Manager or terminal), then run `chmod 600 .env`. Names only, fill the values yourself and never paste real values into a chat, ticket or document:

```
NODE_ENV=production
TZ=UTC
DB_HOST=localhost
DB_PORT=3306
DB_USER=
DB_PASSWORD=
DB_NAME=
JWT_SECRET=
SESSION_IDLE_MINUTES=60
SESSION_MAX_HOURS=168
OTP_EXP_MINUTES=5
CORS_ORIGINS=https://app.example.com
TRUST_PROXY_HOPS=1
RATE_LIMIT_AUTH_MAX=20
RATE_LIMIT_AUTH_WINDOW_SECONDS=900
RATE_LIMIT_API_MAX=600
RATE_LIMIT_API_WINDOW_SECONDS=900
BACKUP_DIR=/home/CPANELUSER/rental-saas-backups
STORAGE_DIR=/home/CPANELUSER/rental-saas-files
APP_BASE_URL=https://app.example.com
```

Rules:

- Do not set `PORT`. Passenger decides how the app listens. **ASSUMPTION:** the app's `listen` call is intercepted by Passenger, so the default port in the code is harmless.
- Phones are accepted only as Indian mobile numbers (10 digits starting with 6, 7, 8 or 9). Leave `ALLOW_INTERNATIONAL_PHONES` unset until you need other countries; `true` opens it. The demo phones from the seed are rejected in production.
- `AUTH_CACHE_TTL_SECONDS` (optional, default and maximum 60): how long "this user and account are still active" is remembered per user. A deactivated user or suspended account loses access within that time.
- `SESSION_IDLE_MINUTES` (60, never lower) is how long a sign in lasts after the last activity. While the person keeps using the app a fresh token is issued, up to `SESSION_MAX_HOURS` (168) from the sign in. Then the authenticator code is asked again.
- Do not set `ALLOW_DEV_OTP` and do not set `ALLOW_SEED_IN_PRODUCTION` on the server. With `NODE_ENV=production` (or unset, which also means production) the API never returns the OTP in a response.
- `JWT_SECRET` must be at least 32 random characters and not a placeholder, or the app refuses to start. Generate one on your own machine: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Never reuse the local development secret.
- Payment screenshots (Brick P1): `STORAGE_DIR` is a folder OUTSIDE every web folder (never under `public_html`), created by the app with mode 0700; files get random names and are only ever read through the logged in API. Back it up with the database if you want screenshots kept (the job `screenshot_cleanup` deletes them after 90 days). `APP_BASE_URL` is the address tenants open (with the base path if the app is under one, for example `https://example.com/owner`, no trailing slash): the payment link sent to a tenant is `APP_BASE_URL/pay/<token>`. Public pay page limits can be tuned with `RATE_LIMIT_PUBLIC_IP_MAX`, `RATE_LIMIT_PUBLIC_TOKEN_MAX`, `RATE_LIMIT_PUBLIC_SUBMIT_IP_MAX`, `RATE_LIMIT_PUBLIC_SUBMIT_TOKEN_MAX`, `RATE_LIMIT_PUBLIC_WINDOW_SECONDS` (the defaults are fine).
- `CORS_ORIGINS` is a comma separated list of exact origins with no trailing slash and no wildcard. Empty means no browser cross origin call is allowed.
- `TRUST_PROXY_HOPS=1` makes the app read the visitor IP from `X-Forwarded-For` for rate limiting. See section 11 to verify.
- `BACKUP_DIR` must be outside `public_html` and every web folder. The backup job refuses a path containing `public_html`, `public`, `www`, `htdocs` or `html`.

---

## 4. Upload, install, restart

On your own machine, build the release (never on the server):

```
scripts/package-release.sh --api-url https://api.example.com --base-path /
```

(or put `VITE_API_BASE_URL` and `VITE_BASE_PATH` in `release.env.local`, which is git ignored and read literally). The script refuses a localhost API URL, builds `owner-web`, and writes two zips to `release/`:

- `backend-<UTC timestamp>.zip`: `src/` (without `src/db/seed.js`), `package.json`, `package-lock.json`, `app.js`, `.env.example`, `database/migrations/`, `scripts/backup.sh`.
- `owner-web-<UTC timestamp>.zip`: the built site including `.htaccess`.

It prints both file lists and sizes and fails if it finds `.env`, `node_modules`, backups, seeds, source maps, logs or keys. Look at the lists before uploading.

First deploy of the backend:

1. cPanel File Manager: go to `/home/CPANELUSER/rental-saas-api`, upload the backend zip, extract it there, delete the zip.
2. Create `.env` as in section 3 and `chmod 600 .env`.
3. `mkdir -p tmp` (Passenger watches `tmp/restart.txt`).
4. Install dependencies, in the terminal inside the Node environment:
   ```
   cd /home/CPANELUSER/rental-saas-api
   npm install --production
   ```
   (or the "Run NPM Install" button on the Node.js App screen). **ASSUMPTION:** `bcryptjs` and the other dependencies are pure JavaScript, so no compiler is needed on the server. This is true for the listed dependencies, but confirm that `npm install` completes.
5. Run the migrations (section 2).
6. Restart the app: press "Restart" on the Node.js App screen, or `touch tmp/restart.txt`.
7. Check `https://api.example.com/health` (section 9).

Every later release: take a backup, follow section 8 (the folder swap used for rollback), re-run migrations if the release has new files, restart.

---

## 5. Frontend upload

1. Extract `owner-web-<UTC>.zip` into the `app.example.com` document root. Keep `.htaccess` (it is a hidden file; in File Manager enable "Show Hidden Files").
2. `.htaccess` sends every request that is not a real file or folder to `index.html`, so deep links like `/rooms/add` survive a refresh. It was generated for the base path you passed (`RewriteBase`).
3. Check a deep link: log in, open Rooms, press the browser refresh. The page must reload, not show a 404 from Apache.
4. HTTPS redirect: put these lines at the top of the `.htaccess` of `app.example.com` (and the document root of `api.example.com`), above the existing block:
   ```
   RewriteEngine On
   RewriteCond %{HTTPS} off
   RewriteRule ^(.*)$ https://%{HTTP_HOST}/$1 [R=301,L]
   ```
   If the base path is not `/`, keep the existing `RewriteBase` line from the generated file directly after `RewriteEngine On` in the existing block.

**ASSUMPTION:** `mod_rewrite` and `.htaccess` overrides are enabled (normal for cPanel Apache, but MilesWeb may use LiteSpeed, which also reads `.htaccess`).

### Installable app (PWA)

The frontend is an installable web app: owners can add it to the phone or computer home screen. It needs HTTPS (section 1, AutoSSL), because browsers only run a service worker on a secure origin.

What the zip contains for this: `manifest.webmanifest`, `sw.js` (the service worker), `offline.html`, the icons (`pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png`, `apple-touch-icon.png`) and `assets/`. Upload all of them next to `index.html`. The manifest and worker follow the base path you built with (`/` or a folder such as `/owner/`).

What the service worker does, so you can explain it to an owner:

- It stores the app itself (screens, scripts, icons) so the app opens quickly and a screen that was open stays visible when the connection drops. A banner says "You are offline".
- It never stores anything from the API. Tenant, rent and account data is always fetched live, and nothing of it is kept on the device by the app. Offline, data screens show their normal error state.
- When you upload a new release, the person sees a small "Update available" bar with a Reload button. The app never reloads by itself, so nobody loses a half filled form. "Later" hides the bar until the next visit.
- The "Install app" item appears in the account menu only when the browser offers installation and the app is not installed yet. On iPhone and iPad (no install button exists there) a one line hint, "Share, then Add to Home Screen", is shown once and can be dismissed.

The generated `.htaccess` keeps this working: `sw.js`, `index.html`, `offline.html` and the manifest are served with `Cache-Control: no-cache` (so a release is noticed at once), the manifest gets the `application/manifest+json` type, and these files plus anything under `assets/` are never rewritten to the app page (a worker or script served as HTML would be rejected, and an old script must be a real 404).

After each frontend upload, if an owner still sees the old version, open the site once and tap Reload on the update bar. Do not upload `.map` files (the package script already leaves them out).

**ASSUMPTION:** the host serves `.js` files as JavaScript and honours `mod_headers` (if `mod_headers` is missing, the `no-cache` lines are skipped, and a stale `sw.js` can delay updates by up to the browser's own limit of 24 hours).

---

> **Brick S1 (release note): everybody signs in again.** The login token no longer carries the numeric database ids (`uid`, `aid`), only public ids. A token issued before this release is refused with the plain `401 {"error":"unauthorized"}` and the web app then sends the person to the login screen, so on the day this version goes live every signed in owner and staff member signs in once more (OTP or password). No data changes and nothing is lost. Also new in this release: a limit above 100 on any list is cut to 100, a malformed id in a query string is a 400 (`property_id is invalid`), and a malformed id in a path is a 404 like any unknown id.

## 6. Cron jobs

Jobs live in `src/jobs/` and run as `node src/jobs/run.js <jobName>`. Each job takes a MySQL named lock (`GET_LOCK`), so two overlapping runs do not both work; the second one prints `status=skipped_locked` and exits 0. Each job prints one line with no personal data:

```
job=otp_cleanup status=ok rows=3 truncated=0 durationMs=77 at=2026-11-22T17:23:01.013Z
```

Exit code 0 means success (including skipped and not implemented), non zero means failure.

### Before adding cron lines

1. Find the node binary path. In the Node.js App screen, cPanel shows a command such as `source /home/CPANELUSER/nodevenv/rental-saas-api/20/bin/activate && cd /home/CPANELUSER/rental-saas-api`. The node binary is then `/home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node`. **ASSUMPTION:** this layout (CloudLinux Node selector) is what MilesWeb uses; confirm with `which node` after activating.
2. Make a log folder outside the web root: `mkdir -p /home/CPANELUSER/rental-saas-logs && chmod 700 /home/CPANELUSER/rental-saas-logs`. The job lines hold no personal data, but keep the log private anyway.
3. Check the server time zone (section 11). The schedules below are given for IST (Asia/Kolkata, UTC+05:30) and for a UTC server. cPanel cron uses the server time zone.

### Cron lines (cPanel, Cron Jobs, "Common Settings: Custom")

`otp_cleanup`, every hour at minute 7. Deletes OTP rows older than 24 hours, and password lockout rows that have no active lock and whose window started more than 24 hours ago, in batches.

```
7 * * * * cd /home/CPANELUSER/rental-saas-api && /home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node src/jobs/run.js otp_cleanup >> /home/CPANELUSER/rental-saas-logs/cron.log 2>&1
```

`db_backup`, daily at 02:30 IST. If the server runs on IST use `30 2 * * *`. If the server runs on UTC, 02:30 IST is 21:00 UTC the previous day, so use `0 21 * * *`:

```
30 2 * * * cd /home/CPANELUSER/rental-saas-api && /home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node src/jobs/run.js db_backup >> /home/CPANELUSER/rental-saas-logs/cron.log 2>&1
```

`rent_generation` (Brick T1), once a day, **after 00:05 IST**. For every active tenancy it makes the rent and extra charges that are missing up to the current IST month, applies due rent changes and yearly increases, and puts any advance credit against the new charges. It is safe to run twice (a second run makes nothing) and safe next to a payment being recorded (each tenancy is handled under the same lock a payment takes). Run it a little after midnight IST so the new month is already "today" in India: if the server runs on IST use `10 0 * * *` (00:10), if it runs on UTC then 00:10 IST is 18:40 UTC the previous day, so use `40 18 * * *`. If a run is missed, the next one catches up every missing month, nothing is lost.

```
10 0 * * * cd /home/CPANELUSER/rental-saas-api && /home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node src/jobs/run.js rent_generation >> /home/CPANELUSER/rental-saas-logs/cron.log 2>&1
```

Its line reads `job=rent_generation status=ok rows=<charges made> truncated=0 tenancies=<how many looked at> escalations=<rent increases applied> ...`. A non zero exit code means at least one tenancy failed (the others were still done); the log shows the error code.

`screenshot_cleanup` (Brick P1), once a day, any time (03:30 is fine). Payment screenshots sent by tenants are deleted from `STORAGE_DIR` 90 days after the owner approved the claim, and 30 days after a rejection; the claim itself (UTR, amount, decision) stays, only the picture goes. Safe to run twice and to miss a day.

```
30 3 * * * cd /home/CPANELUSER/rental-saas-api && /home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node src/jobs/run.js screenshot_cleanup >> /home/CPANELUSER/rental-saas-logs/cron.log 2>&1
```

Its line reads `job=screenshot_cleanup status=ok rows=<files deleted> truncated=0 ...`. It needs the same `STORAGE_DIR` as the app (see "Payment screenshots" in the environment section).

Reserved jobs (they only print `status=not_implemented` and exit 0). Do not schedule them yet. When they are built they should run in small batches (the shared limits are `JOB_BATCH_SIZE`, `JOB_MAX_ROWS`, `JOB_TIME_LIMIT_SECONDS`):

- `rent_reminders`
- `lease_expiry_alerts`

(`invoice_generation` was renamed and built as `rent_generation`.)

Notes:

- cPanel cron does not receive the variables typed in the Node.js App screen. That is why the app reads `.env` from the application root and every line starts with `cd` to it.
- `JOB_TIME_LIMIT_SECONDS` defaults to 50 seconds for `otp_cleanup`, 300 for `rent_generation` and 600 seconds for `db_backup`. A watchdog stops a job that runs 5 seconds past its limit with a non zero exit code. **ASSUMPTION:** MilesWeb does not kill cron processes sooner than that.
- `db_backup` calls `scripts/backup.sh` with `bash`, which calls `mysqldump`. **ASSUMPTION:** both are installed and allowed for cron on the plan.
- The cron log grows. Either truncate it from time to time or add a monthly cron line `0 4 1 * * : > /home/CPANELUSER/rental-saas-logs/cron.log`.
- cPanel can email the output of every cron run. Set the cron email in "Cron Jobs" to an address you read, or add `>/dev/null` only after you trust the job. Keeping the email on for the first week is a cheap way to see the first runs.

---

## 7. Monitoring (Better Stack free tier)

Documentation only, nothing is installed in the app.

1. Create a free Better Stack account and a "Monitor" of type HTTP(S) for `https://api.example.com/health`.
2. Check interval: 3 to 5 minutes. Alert by email to an address you read.
3. Expect HTTP 200 and the text `"status":"ok"`.
4. `/health` returns only `status`, `time` and `uptimeSeconds`. It does not touch the database, so it stays cheap and cannot be used to probe your data. Do not point the monitor at `/health/db`: that route checks the database, is not rate limited, and is meant for you to call by hand. It is open to anyone for now; restricting it with a token is planned for later.
5. Side effect: a ping every few minutes may keep the Passenger process warm so the first real visitor does not wait for a cold start. This is not guaranteed; Passenger and the host decide when to stop an idle process.
6. Optional second monitor: the frontend URL `https://app.example.com/`.

What is not covered here: error tracking (Sentry) and log shipping. Those belong to Brick U3.

**ASSUMPTION:** the Better Stack free tier still allows the interval and email alerts above; check the plan page when you sign up.

---

## 8. Backups, offsite copies, restore

### 8.1 What exists

- The `db_backup` cron job (section 6) writes a plain `.sql` dump to `BACKUP_DIR` every day, file mode 600 inside a folder with mode 700, named `DBNAME_YYYYMMDDTHHMMSSZ.sql` (UTC time in the name).
- Retention is automatic: the newest 7 daily files plus the newest file of each of the last 8 weeks. Files that do not match that naming pattern are never deleted.
- Plain `.sql` files take disk space. Check the folder size after a week against your quota.

### 8.2 Manual backup, any time (do this before every migration and release)

```
cd /home/CPANELUSER/rental-saas-api
/home/CPANELUSER/nodevenv/rental-saas-api/20/bin/node src/jobs/run.js db_backup
```

Confirm the printed line says `status=ok` and that a new file appears in `BACKUP_DIR`.

### 8.3 Security rules for backups

A backup holds phone numbers and password hashes.

- Never store it in `public_html`, any subdomain folder, or anywhere served by a web server. The job enforces this for `BACKUP_DIR`.
- Never commit it. The repo `.gitignore` already ignores `database/backups/`.
- File mode 600, folder mode 700.
- Anything that leaves the server must be encrypted first (for example `gpg --symmetric --cipher-algo AES256 file.sql`, with the passphrase kept in a password manager and never next to the file).

### 8.4 Offsite copies (documented, not automated)

A backup on the same host is lost together with the host. Keep an offsite copy.

Option (a), manual weekly download (the simplest, works anywhere):

1. Once a week, in cPanel File Manager (or SFTP), download the newest `.sql` file from `BACKUP_DIR`.
2. Encrypt it on your own machine, store the encrypted copy in a private cloud folder, delete the plain copy.

Check on MilesWeb: Can File Manager or SFTP reach the folder outside `public_html`? Is SFTP or SSH available on the plan? Does the host's own backup (JetBackup or similar) exist and what is its retention (it is an extra layer, not a replacement)?

Option (b), automated upload with rclone to cloud storage (only if the host allows it):

1. Install `rclone` in your home folder (a single binary, no root), configure a remote with `rclone config` (the credentials land in `~/.config/rclone/rclone.conf`; set that file to mode 600).
2. Encrypt before upload, either with an rclone `crypt` remote or with `gpg` in a small wrapper script.
3. Add a cron line after the backup time, for example 02:50 IST, that copies `BACKUP_DIR` to the remote.

Check on MilesWeb: Is running a downloaded binary allowed in the home folder? Is outbound HTTPS from cron allowed to the cloud provider? Are long running or high bandwidth processes limited (CPU, memory, "entry processes", bandwidth)? Is SSH needed for the first `rclone config` (it needs a terminal and sometimes a browser for the login step)?

### 8.5 Restore procedure

Restoring replaces the current data with the data in the backup. Everything entered after the backup time is lost. Do it only on purpose.

1. Do it at a quiet time, because writes made during the restore can be lost or cause errors.
2. Take a fresh backup first (section 8.2), so the restore itself can be undone.
3. Pick the file to restore. Check that it is not empty and ends with a line like `-- Dump completed`.
   ```
   ls -l /home/CPANELUSER/rental-saas-backups/
   tail -n 2 /home/CPANELUSER/rental-saas-backups/DBNAME_YYYYMMDDTHHMMSSZ.sql
   ```
4. Restore (the dump drops and recreates each table, so the database may stay as it is):
   ```
   MYSQL_PWD='the db password' mysql --host=localhost --user=DBUSER --default-character-set=utf8mb4 DBNAME < /home/CPANELUSER/rental-saas-backups/DBNAME_YYYYMMDDTHHMMSSZ.sql
   ```
   Typing the password inline puts it in your shell history; prefer entering it at the prompt with `-p` instead of `MYSQL_PWD=` when working on a shared terminal. phpMyAdmin "Import" also works for small dumps (it may time out on large ones).
5. The restore needs CREATE and DROP rights. The day to day app user does not have DROP. Use a privileged user for the restore or temporarily grant what is needed (**ASSUMPTION:** your cPanel plan lets you grant DROP to the app user for a moment, or lets you import through phpMyAdmin using the cPanel account).
6. Restart the app (`touch tmp/restart.txt`) and run the smoke test (section 9).

### 8.6 Monthly restore test

Once a month, prove a backup can actually be restored, on a scratch database, never on the live one:

1. In cPanel create a throwaway database `CPANELUSER_restoretest` and give the app user rights on it.
2. Restore the newest backup into it with the command above, changing `DBNAME` to the scratch name.
3. Check that tables exist and counts look sane, for example `SELECT COUNT(*) FROM user;` and `SELECT COUNT(*) FROM owner_account;`.
4. Drop the scratch database and remove the user's rights on it.
5. Note the date and the result in your own log.

---

## 8b. Release folder swap and rollback

Keep the previous release on disk so a bad release can be undone in a minute. The application root name stays `rental-saas-api` always, because cPanel ties the app to that path.

### Deploying a new release (swap)

```
cd /home/CPANELUSER
# 0. back up the database first (section 8.2)
mv rental-saas-api rental-saas-api.prev
mkdir rental-saas-api
# upload and extract the new backend zip into rental-saas-api (File Manager)
cp rental-saas-api.prev/.env rental-saas-api/.env
chmod 600 rental-saas-api/.env
mkdir -p rental-saas-api/tmp
cd rental-saas-api
npm install --production        # inside the Node environment
npm run migrate                 # only if the release added migrations
touch tmp/restart.txt
```

Delete older `.prev` folders once you are sure the new release is fine, so only one previous release is kept.

### Rolling back the code

```
cd /home/CPANELUSER
mv rental-saas-api rental-saas-api.bad
mv rental-saas-api.prev rental-saas-api
touch rental-saas-api/tmp/restart.txt
```

The previous folder still has its own `.env` and its own `node_modules`. The cron lines keep working because the path name is unchanged.

**ASSUMPTION:** `node_modules` inside the previous release folder is a real folder that still works after renaming. cPanel's Node selector sometimes makes `node_modules` a link into the `nodevenv` folder; if so, both releases share dependencies, and a rollback after a dependency change needs `npm install --production` again.

### When the database changed

Migrations only go forward. If the bad release ran a migration that changed tables, rolling the code back alone may not work. In that case roll the code back and restore the latest backup taken before the release (section 8.5). That discards data written since the backup, so decide with care.

### Rolling back the frontend

Keep the previous `owner-web-<UTC>.zip` on your own machine. To roll back, delete the files in the `app.example.com` folder (keep `.htaccess`) and extract the previous zip there.

---

## 9. Smoke test checklist (after every deploy)

Run in this order. Replace the domains.

1. `curl -s https://api.example.com/health` returns `{"status":"ok","time":"2026-01-01T00:00:00.000Z","uptimeSeconds":N}` and nothing else. `time` is the server clock in UTC ISO format; compare it with the real time to catch a wrong server clock.
2. `curl -s https://api.example.com/health/db` returns `{"db":true}`.
3. Real login from `https://app.example.com` with the owner created by `create-owner` (section 2), using password login. A wrong password must show an error, not a crash.
4. No `devCode`: `curl -s -X POST https://api.example.com/api/v1/auth/request-otp -H 'Content-Type: application/json' -d '{"phone":"9999999999"}'` returns `{"requested":true,"expiresInSeconds":N}` with no `devCode` key. Note that this inserts one OTP row; the cleanup job removes it later.
5. CORS rejects another origin: `curl -s -i https://api.example.com/health -H 'Origin: https://evil.example.org'` returns `403` and `{"error":"origin not allowed"}`. With `-H 'Origin: https://app.example.com'` it returns 200 and an `access-control-allow-origin` header.
6. Per visitor rate limit: the three login routes share one limit of 20 per 15 minutes per visitor IP, and step 4 already used one. Send 21 wrong logins quickly, each with a DIFFERENT made up phone so the per phone lockout (step 7) does not answer first. The last one or two return `429` with `{"error":"too many requests, please try again later"}`. If it never returns 429, `X-Forwarded-For` handling is wrong (see section 11).
   ```
   for i in $(seq 1 21); do curl -s -o /dev/null -w "%{http_code} " -X POST https://api.example.com/api/v1/auth/login-password -H 'Content-Type: application/json' -d "{\"phone\":\"90000000$(printf %02d $i)\",\"password\":\"wrong-password\"}"; done; echo
   ```
   Wait 15 minutes (or restart the app) to clear the limit.
7. Per phone lockout: send 6 wrong logins for ONE made up phone (never a real owner, it locks that phone for 15 minutes). The first five return 401 `{"error":"invalid credentials"}` and the sixth returns `429` with `{"error":"too many attempts, try again later"}`, also when you change the IP.
   ```
   for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w "%{http_code} " -X POST https://api.example.com/api/v1/auth/login-password -H 'Content-Type: application/json' -d '{"phone":"9000000099","password":"wrong-password"}'; done; echo
   ```
8. Malformed JSON gives 400: `curl -s -i -X POST https://api.example.com/api/v1/auth/login-password -H 'Content-Type: application/json' -d '{"phone":'` returns `400` and `{"error":"invalid json"}`.
9. Deep link refresh on `https://app.example.com/rooms/add` after logging in (no Apache 404).
10. HTTP goes to HTTPS: `curl -sI http://app.example.com/` shows a 301 to `https://`.
11. Cron ran once: after the first scheduled time, `tail /home/CPANELUSER/rental-saas-logs/cron.log` shows an `otp_cleanup` line with `status=ok`, and the next morning shows a `db_backup` line with `status=ok` and a new file in `BACKUP_DIR`.
12. Better Stack shows the monitor as "Up".
13. Installable: open `https://app.example.com` in Chrome, then DevTools, Application tab. Manifest shows no errors and the three icons, Service Workers shows `sw.js` as activated and running, and the Manifest panel says the page is installable. `https://app.example.com/sw.js` must download as JavaScript (not HTML) and `https://app.example.com/manifest.webmanifest` as `application/manifest+json`.
14. Offline: in DevTools, Network tab, tick Offline and reload `https://app.example.com/rooms/add`. The app shell loads and the "You are offline" notice shows. Cache Storage must hold one `workbox-precache` cache and no URL containing `/api/`.

---

## 10. Known gaps (not part of this deploy brick)

These exist in the code today and are tracked, not fixed here:

- A password change (set-password, `reset-owner-password`) ends older sessions, and a suspension or deactivation also applies, within about a minute because every request re-checks the user and account. One gap: a token issued in the same second as the password change is still accepted (the comparison is in whole seconds).
- The "user and account are active" cache is per process. With several Passenger processes each one re-checks on its own schedule (still at most 60 seconds).
- No signup endpoint, so the first owner is created with the `create-owner` command (section 2).
- The in-memory rate limiter lives inside one process and resets on restart. If Passenger runs several processes, each has its own counter. Accepted for now; a database backed limiter is planned for when the app scales.
- `/health/db` is open and unlimited; a token restriction is planned.
- Error tracking and log shipping (Brick U3), SMS (so OTP delivery), tenancy and rent logic.

---

## 11. What to confirm on the server

Tick each one on the first deploy. Every item is an assumption this repository could not verify.

Application behaviour:

- [ ] **Trust proxy and client IP (`TRUST_PROXY_HOPS`), verified with the 429 test in section 9, step 6.** Behind MilesWeb's proxy, the app sees the visitor IP via `X-Forwarded-For` with exactly one proxy hop (`TRUST_PROXY_HOPS=1`). Test: the 429 smoke test above works per visitor, and one visitor does not lock out everyone. If every visitor shares one IP, or the header is spoofable, change `TRUST_PROXY_HOPS`.
- [ ] **PWA files served correctly.** `sw.js` and `manifest.webmanifest` are real files (not rewritten to `index.html`), `sw.js` answers with a JavaScript type and `Cache-Control: no-cache`, and the manifest with `application/manifest+json` (section 9, step 13).
- [ ] **Passenger startup file.** Passenger runs `app.js` as the startup file and `/health` answers through it.
- [ ] **Working directory.** The app process starts in the application root, so `.env` is found.
- [ ] **Listening.** The app's `listen(PORT)` works under Passenger without setting `PORT`.
- [ ] **Restart.** `touch tmp/restart.txt` restarts the app (and the "Restart" button works).
- [ ] **Node versions offered by MilesWeb.** Write down which versions cPanel lists and which you chose. Choose 20 or 22, not 24 (intermittent exit crash seen locally, see section 3). The code needs 18 or newer (`engines`). `npm install --production` succeeds and the smoke test passes.
- [ ] **Database host.** With `DB_HOST=localhost` the app connects. The code resolves `localhost` to IPv4 first (needed on Node 18). If you still see `ECONNREFUSED`, try `DB_HOST=127.0.0.1` and check that the MySQL grants still match.
- [ ] **Server time zone.** What time zone does cron use (`date` in the terminal)? The `db_backup` schedule above depends on it (IST: `30 2 * * *`, UTC: `0 21 * * *`). The app itself uses `TZ=UTC`, and stores times in UTC. The cron time zone and the app time zone are separate things.
- [ ] **Memory and process limits.** Memory (RAM) per account, number of processes, CPU limits, and whether an idle app is stopped (cold start time). A cold start that is too slow, or a memory kill, would show up as random 503 errors.
- [ ] **Number of Passenger processes.** One or several? It decides how the in-memory rate limiter behaves.
- [ ] **Outbound HTTPS.** The server can make outbound HTTPS calls (needed later for SMS and Sentry). Test with `curl -sI https://example.org`.

Database:

- [ ] **MySQL or MariaDB, and the version.** `SELECT VERSION();`
- [ ] **`GET_LOCK` works** for the app user (the cron jobs rely on it). Test: `SELECT GET_LOCK('t', 0);` then `SELECT RELEASE_LOCK('t');`.
- [ ] **App user rights.** The user can do what section 2 lists, and `npm run migrate` works with the temporary CREATE/ALTER/INDEX/REFERENCES rights.
- [ ] **App user has the INDEX privilege** during migrations (migration 0004 creates `idx_user_phone`) and the `login_throttle` table was created (`SHOW TABLES LIKE 'login_throttle';`).
- [ ] **`mysqldump --routines` privilege.** The backup includes routines and triggers, which may need extra rights on some hosts. If `db_backup` fails with a permission error, remove `--routines` from `scripts/backup.sh` (the schema has no stored routines at the moment; `--triggers` is also unused today).
- [ ] **`bash` and `mysqldump` are available inside cron jobs** (run `which bash mysqldump` and test one cron run; cron often has a shorter PATH than the terminal), and `mysql` for restores.

Cron and files:

- [ ] **Cron works** with the lines in section 6, and the node path from the nodevenv folder is right.
- [ ] **Cron minimum interval and job count limits** on the plan (some hosts forbid running every minute, which does not matter here).
- [ ] **Cron email or logging.** Where output goes and whether the cron log file can be written.
- [ ] **Disk quota** is enough for 7 daily plus 8 weekly plain `.sql` files, with growth.
- [ ] **Backup folder.** `BACKUP_DIR` is outside every web served folder; `ls -ld` shows `drwx------`; files show `-rw-------`.
- [ ] **`.htaccess`.** `mod_rewrite` and `.htaccess` are honoured for the frontend, and the HTTPS redirect works.
- [ ] **AutoSSL** issued both certificates and renews them.
- [ ] **`node_modules` handling** in the cPanel Node selector (real folder or link into `nodevenv`), which decides how safe the rollback swap is.

Offsite backup (only for option b):

- [ ] Running `rclone` from the home folder is allowed.
- [ ] Outbound uploads from cron are allowed and not bandwidth limited.
- [ ] SSH access exists for the first configuration.

Monitoring:

- [ ] Better Stack free tier still offers a 3 to 5 minute interval with email alerts.
- [ ] A ping every few minutes does not itself cause trouble with the host's resource limits.

---

## Quick reference

| Task | Command or place |
| --- | --- |
| Build release | `scripts/package-release.sh --api-url https://api.example.com --base-path /` |
| Restart backend | `touch tmp/restart.txt` in the application root |
| Run migrations | `npm run migrate` in the application root |
| Reset an owner password | `ALLOW_CREATE_OWNER=true node src/db/reset_owner_password.js` in the application root |
| Create first owner | `ALLOW_CREATE_OWNER=true node src/db/create_owner.js` in the application root |
| Manual backup | `node src/jobs/run.js db_backup` |
| Health check | `https://api.example.com/health` |
| Logs | `/home/CPANELUSER/rental-saas-logs/cron.log` (cron), Passenger and Apache logs in cPanel "Errors" or the host log folder (**ASSUMPTION:** location to confirm) |
