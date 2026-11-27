> **Note: the live target is now AWS Lightsail ([DEPLOY_AWS.md](DEPLOY_AWS.md)). This cPanel runbook is kept only for reference.**

# Deploy to MilesWeb cPanel (crawlup.in, tenant.crawlup.in, api.crawlup.in)

Step by step, in order. You do every click and upload yourself. Nothing in this repo holds a password, a database password, a JWT secret or a server login, and none of it is ever typed into a chat or a file in the repo.

**What goes where**

| Address | What it is | Where it runs | Upload |
| --- | --- | --- | --- |
| `https://crawlup.in` | company site (static) | document root of crawlup.in | `crawlup-site.zip` + `site.htaccess` |
| `https://tenant.crawlup.in` | owner app and the public `/pay/<token>` page (static) | document root of tenant.crawlup.in | `tenant-app.zip` + `tenant.htaccess` |
| `https://api.crawlup.in` | the backend (Node 22 under Passenger) | cPanel "Setup Node.js App" | `rentos-api.zip` |
| OCR | deferred this round | not deployed | none |

Leave every other app and domain in the cPanel home alone (the other node and python apps, `admin.crawlup.in`, `test.crawlup.in`). Only the three above belong to this project.

Placeholders used below: `CPUSER` is your cPanel username (the folder `/home/CPUSER`), `DB_NAME`, `DB_USER`, `DB_PASSWORD` are the MySQL values you made in cPanel.

## 0. Build the bundles on your Mac (once per release)

- [ ] In the repo folder run `scripts/build-cpanel.sh` (needs Node 22; it builds everything with the right addresses and refuses a bundle that still points at localhost).
- [ ] It writes `deploy/dist-cpanel/` with: `rentos-api.zip`, `tenant-app.zip`, `crawlup-site.zip`, `site.htaccess`, `tenant.htaccess`. Keep that folder open, you upload from it.

The bundles are built for these addresses: owner app `https://tenant.crawlup.in`, API `https://api.crawlup.in`, base path `/`. They are baked in at build time, so a different address means a rebuild.

## A. crawlup.in: delete the old site, upload the new one

cPanel, **File Manager**, open the document root of `crawlup.in` (usually `public_html`). In Settings (top right) tick **Show Hidden Files (dotfiles)**.

- [ ] DELETE these old Next.js items (only these): `index.html`, `index.txt`, `404`, `404.html`, `_next`, `__next._index.txt`, `__next._full.txt`, `__next._tree.txt`, `__next.__PAGE__.txt`, `__next._head.txt`, `solutions`, `industries`, `pricing`, `contact`, `platform`, `admin`, `demo`, `terms`, `privacy`, `sitemap.xml`, `robots.txt`, `crawlup-logo.svg`, `icon.svg`, `next.svg`, `globe.svg`, `vercel.svg`, `file.svg`, `window.svg`.
- [ ] KEEP `.well-known` and `cgi-bin` untouched (AutoSSL needs `.well-known`). If an old `.htaccess` is there it is replaced in the last step of this section.
- [ ] Upload `crawlup-site.zip` into the root, select it, **Extract**, extract into the root itself (not a sub folder), then delete the zip. You should now see `index.html`, `assets`, `privacy-policy`, `tenant-os`, `contact`, `sitemap.xml`, `robots.txt`, `llms.txt` directly in the root.
- [ ] Upload `deploy/cpanel/site.htaccess` and rename it to `.htaccess` (overwrite the old one).
- [ ] Check: `https://crawlup.in` shows the new site, and `https://crawlup.in/privacy-policy` opens (no trailing slash added).

## B. tenant.crawlup.in: the owner app

File Manager, open the document root of `tenant.crawlup.in`.

- [ ] KEEP `.well-known` and `cgi-bin`. `.user.ini` and `php.ini` may be deleted (static app, no PHP).
- [ ] Upload `tenant-app.zip` into the root, **Extract** into the root itself, delete the zip. You should see `index.html`, `sw.js`, `manifest.webmanifest`, `offline.html`, `assets` directly in the root.
- [ ] Upload `deploy/cpanel/tenant.htaccess` and rename it to `.htaccess` (overwrite).
- [ ] Check: `https://tenant.crawlup.in` shows the login screen (sign in will not work until step H).

## C. MySQL (already created)

The database, its user and the password already exist in cPanel and were all created by you. They are never written in this repo.

- [ ] Open **MySQL Databases** and confirm the user is added to the database with **ALL PRIVILEGES** (the migration needs CREATE, ALTER, INDEX and REFERENCES as well as the usual four).
- [ ] Have these three values ready for step E, copied from your own notes: `DB_NAME`, `DB_USER`, `DB_PASSWORD`. Host is `127.0.0.1`, port `3306`, and `DB_SSL` is `false` (the database is on the same server).

## D. Create the api.crawlup.in subdomain

- [ ] cPanel, **Domains** (or **Subdomains**), **Create A New Domain**: `api.crawlup.in`. Leave the document root at the default (for example `/home/CPUSER/api.crawlup.in`). Do not tick "share document root". Passenger serves the API through the Node app, not from that folder.
- [ ] **SSL/TLS Status**: run AutoSSL for `api.crawlup.in` and wait until it shows a valid certificate (a few minutes).

## E. Create the Node.js app for api.crawlup.in

cPanel, **Setup Node.js App**, **Create Application**. Fill exactly:

| Field | Value |
| --- | --- |
| Node.js version | `22` |
| Application mode | `Production` |
| Application root | `rentos-api` (a new folder in the home, NOT inside `public_html`) |
| Application URL | `api.crawlup.in` (leave the path after it empty) |
| Application startup file | `app.js` |

- [ ] Click **Create**, then click **Stop App**.
- [ ] File Manager, open `/home/CPUSER/rentos-api`. Upload `rentos-api.zip`, **Extract** into that folder itself, delete the zip. You should see `app.js`, `package.json`, `package-lock.json`, `src`, `database`, `scripts` directly in it (and the hidden file `.env.production.example`).
- [ ] Create the screenshot folder: File Manager, in `/home/CPUSER` create a folder `rentos-storage`, then right click, **Change Permissions**, set `700`. It must be outside every web folder.
- [ ] Create the settings file. Copy `.env.production.example` to `.env` in `/home/CPUSER/rentos-api` (right click, **Copy**), edit `.env` and replace every `REPLACE_ME`. Then right click `.env`, **Change Permissions**, `600`.
- [ ] Back in **Setup Node.js App**, open the app and click **Run NPM Install** (or use step F's shell and run `npm ci --omit=dev`). Wait for it to finish with no error.

**Why a `.env` file and not the panel.** The migration (F), the owner command (G) and the cron jobs (I) run from a shell, and a shell does not see variables typed into the Node.js App screen. The app reads `.env` from its own folder, so one file serves the web app and all three. Keep this file as the only place for these values (do not type the same names into the panel as well, two copies drift apart). The file lives in `rentos-api`, outside every web folder, so it cannot be downloaded. Never upload it anywhere, never paste it in a chat.

### The settings block (this is the whole `.env`)

```
NODE_ENV=production
TZ=UTC
JWT_SECRET=<a fresh random string, 32 or more characters, made by you>
CORS_ORIGINS=https://tenant.crawlup.in,https://crawlup.in
APP_BASE_URL=https://tenant.crawlup.in
TRUST_PROXY_HOPS=1
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=<DB_NAME>
DB_USER=<DB_USER>
DB_PASSWORD=<DB_PASSWORD>
DB_SSL=false
STORAGE_DRIVER=local
STORAGE_DIR=/home/CPUSER/rentos-storage
PLATFORM_ADMIN_ENABLED=false
ALLOW_INTERNATIONAL_PHONES=false
```

What each line is for:

- `JWT_SECRET`: signs every login. Make it on your Mac with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` and paste the output. If it ever leaks, replace it and everyone is signed out. The app refuses to start if it is shorter than 32 characters or a placeholder.
- `CORS_ORIGINS`: the two browser origins allowed to call the API: the owner app and the company site (its enquiry form posts to the API). No wildcard, no trailing slash, https only.
- `APP_BASE_URL`: the address tenants open. Pay links are built from it, and it must be one of the `CORS_ORIGINS`.
- `TRUST_PROXY_HOPS=1`: one proxy (Passenger) in front, so rate limiting sees the real visitor address.
- `DB_*`: the MySQL values from step C. `DB_SSL=false` because the database is on this server.
- `STORAGE_*`: payment screenshots are kept in that folder.
- Not set on purpose: `PORT` (Passenger provides it, the app listens on it and falls back to 4000 only when it is absent), `ALLOW_DEV_OTP` (production refuses to start with it), `OCR_SERVICE_URL` and `OCR_INTERNAL_KEY` (OCR is deferred, scans answer "not available" and every scan screen lets people type the values).

If the app refuses to start, it prints the NAMES of the wrong variables (never the values) in the app's log: Setup Node.js App, the app, or `stderr.log` in `rentos-api`.

## F. Run the migrations on the live database

> **If an earlier `npm run migrate` failed partway (it failed at 0008 with `FUNCTION RANDOM_BYTES does not exist`):** the live MariaDB 10.6 database may now hold a few half created tables. No real data exists yet, so reset it before running again:
>
> 1. cPanel, **MySQL Databases**: delete the database `mrcuygdh_tenantcrawlup`, then create it again with the same name, and add the same user with **ALL PRIVILEGES** (same user and password, so `.env` stays valid). Alternatively, in phpMyAdmin select the database, tick **Check all** and choose **Drop**, which empties it.
> 2. Stop the app and upload the new `rentos-api.zip` over the `rentos-api` folder (it does not contain `.env`).
> 3. In the Terminal (line copied from Setup Node.js App): `npm ci --omit=dev`
> 4. `npm run migrate`, which must now print `applied:` for all files down to `applied: 0018_leads.sql`.
>
> The migrations and the app now run on both MariaDB 10.6 (the live host) and MySQL 9.4 (development).

- [ ] In **Setup Node.js App**, open the app. At the top it shows a line starting with `source /home/CPUSER/nodevenv/rentos-api/22/bin/activate && cd /home/CPUSER/rentos-api`. Copy it.
- [ ] Open cPanel **Terminal**, paste that line, press Enter. Your prompt now shows `(nodevenv:...)`.
- [ ] Run:

```
npm run migrate
```

(the same as `node src/db/migrate.js`).

- [ ] It prints `applied: 0001_init.sql` and so on, down to `applied: 0018_leads.sql`, then `Migrations complete.` That is 18 files. Run it again and it prints `skipped:` for all 18: it is safe to repeat.
- [ ] If it prints `Migration failed:` with an access denied or privilege message, go back to step C and give the user all privileges, then run it again.

## G. Create the first owner (SMS login is not live yet)

In the same Terminal (still inside the app environment), run this one command. It asks questions and the password is typed hidden:

```
ALLOW_CREATE_OWNER=true node src/db/create_owner.js
```

- [ ] Answer: account name (the PG business name), owner name, phone (10 digit Indian mobile), type `yes`, then the password twice (at least 8 characters). Use a strong password and keep it in your own password manager.
- [ ] It prints `Created account ... Password login works now, no SMS needed.`
- [ ] Sign in at `https://tenant.crawlup.in`: enter the phone, tap **Use password instead**, enter the password.

**Expected, not a bug:** the one time code (SMS OTP) login does not work yet. No SMS provider or DLT registration is connected, so the OTP path cannot send a code. Password login is the way in until DLT SMS is added.

## H. Restart the Node app

- [ ] **Setup Node.js App**, open the app, click **Restart** (or **Start App** if it is stopped). Or in the Terminal: `touch /home/CPUSER/rentos-api/tmp/restart.txt`.
- [ ] Repeat this step after any change to `.env` or after uploading a new `rentos-api.zip`.

## I. Cron jobs

cPanel, **Cron Jobs**. First look at the server time zone (cPanel shows it, or run `date` in the Terminal) because cron uses server time. Times below are given for an India (IST, +05:30) server and for a UTC server.

The jobs are safe to run twice (each takes an internal lock and does nothing the second time), so a plain daily schedule is fine. In every line, `NODE` is the node binary of the app environment: `/home/CPUSER/nodevenv/rentos-api/22/bin/node` (the path is also visible inside the `source ...` line at the top of the Node.js App screen). Every line starts with `cd` into the app folder, which is how the job finds `.env`.

First create the log folder: File Manager, `/home/CPUSER`, new folder `rentos-logs`.

Worked example (rent generation, daily at 00:10 IST):

```
10 0 * * * cd /home/CPUSER/rentos-api && /home/CPUSER/nodevenv/rentos-api/22/bin/node src/jobs/run.js rent_generation >> /home/CPUSER/rentos-logs/cron.log 2>&1
```

- [ ] Add these four lines (one cron entry each; pick the column that matches the server time zone):

| Job | IST server | UTC server | What it does |
| --- | --- | --- | --- |
| `rent_generation` | `10 0 * * *` | `40 18 * * *` | makes each month's rent rows (after 00:05 IST) |
| `otp_cleanup` | `30 1 * * *` | `0 20 * * *` | removes expired login codes |
| `screenshot_cleanup` | `30 3 * * *` | `0 22 * * *` | removes old payment screenshots |
| `import_cleanup` | `45 3 * * *` | `15 22 * * *` | removes old import files |
| `px_cleanup` | `45 3 * * *` | `15 22 * * *` | prunes product analytics events older than 180 days |

Each line is the schedule, then `cd /home/CPUSER/rentos-api && /home/CPUSER/nodevenv/rentos-api/22/bin/node src/jobs/run.js JOBNAME >> /home/CPUSER/rentos-logs/cron.log 2>&1`.

- [ ] Optional but recommended (utility bills): `utility_fixed_bills`, IST `20 0 * * *`, UTC `50 18 * * *`. It makes each month's fixed utility bill once.
- Database backups are handled by cPanel and the host for this round, and the `db_backup` cron will be added later once `mysqldump` is confirmed available. Do not add a `db_backup` cron line now.
- [ ] Next day, open `rentos-logs/cron.log` in File Manager: each run is one line like `job=rent_generation status=ok rows=...`. `status=skipped_locked` is also fine.

## J. Smoke test

In a browser or with `curl`:

- [ ] `https://crawlup.in` loads the company site, and `https://crawlup.in/privacy-policy` loads the privacy page.
- [ ] `https://tenant.crawlup.in` loads the login screen.
- [ ] `https://api.crawlup.in/health` shows `{"status":"ok",...}`.
- [ ] `https://api.crawlup.in/health/db` shows `{"db":true}`.
- [ ] An API route without a token answers 401: `curl -i https://api.crawlup.in/api/v1/properties` (first line `HTTP/2 401`).
- [ ] A bad pay link shows the not found state: open `https://tenant.crawlup.in/pay/xxxx` (the app's "link not found" view, not a server error page).
- [ ] The owner signs in with phone plus password (step G) and the dashboard loads.
- [ ] The company site contact form sends (needs `https://crawlup.in` in `CORS_ORIGINS`, already in the block above). If the browser console says "origin not allowed", recheck that line and restart (step H).
- [ ] If sign in fails with a network error: check `https://api.crawlup.in/health` first, then the `CORS_ORIGINS` line, then restart (step H).

When all of it works, optionally turn on HSTS: in each `.htaccess` remove the `#` in front of the `Strict-Transport-Security` line. Do it only after HTTPS is confirmed everywhere, because browsers then refuse plain http for a year.

## K. Not covered yet

- OCR (document and meter scanning): deferred. cPanel Passenger is built for WSGI apps and the OCR service is FastAPI (ASGI), so it needs another host. Until then `OCR_SERVICE_URL` stays unset and every scan screen falls back to typing the values.
- SMS one time code login and DLT registration: not connected, so tenant and owner OTP login do not work. Password login for owners does.
- WhatsApp automation: not connected.
- Email for leads: enquiries are saved by the API. Email notification only works if SMTP settings are provided, and none are set here.
- The database backup job (`db_backup`) is not in the cron list above because it needs `mysqldump` and cPanel's own backups may serve you better. Use cPanel **Backup** or **Backup Wizard** until you decide.
- Links that still say the old app name: none remain in the site code. The planning docs under `docs/prompts/` and the AWS kit under `deploy/aws/` still mention `app.crawlup.in` and are not used for this deploy.

## Updating later

Rebuild with `scripts/build-cpanel.sh`, then: site or app, delete the old `assets` folder and upload the new zip contents over the root (keep `.htaccess`, `.well-known`, `cgi-bin`); API, stop the app, upload `rentos-api.zip` over the folder (it does not contain `.env`, so yours stays), run **Run NPM Install** if `package.json` changed, run `npm run migrate` if there are new files in `database/migrations`, then restart (step H).
