# Deploying CrawlUP to AWS Lightsail (one instance plus managed MySQL)

Written for Nage, running every step by hand over SSH. Ordered steps, each with checkboxes. This file replaces the earlier EC2 plus systemd plus S3 guide (kept for reference in [legacy/DEPLOY_AWS_EC2_STAGING.md](legacy/DEPLOY_AWS_EC2_STAGING.md)). [DEPLOY_CPANEL.md](DEPLOY_CPANEL.md) is kept for reference only.

**What is verified and what is not.** Prepared and checked on the Mac: both frontend builds (with the production addresses baked in), the PM2 file, the unit and timer files. **Nothing here was run on the server.** The nginx file could not be syntax checked on the Mac (no nginx installed), so step I runs `nginx -t` before anything is reloaded. Console labels, package names and the CA bundle address are written from documentation: if the console or the server shows something different, trust it and fix this file.

No secret belongs in this repo, in a chat, or in this file. The real settings live only in `backend/.env` on the server.

---

## 0. The picture

```
   crawlup.in, www          tenant.crawlup.in               api.crawlup.in
        |                          |                              |
        +--------------------------+------------------------------+
                                   v
              Lightsail instance 65.2.198.58 (Ubuntu, 1 GB RAM, 2 vCPU, Mumbai)
                nginx :80/:443 (TLS from certbot)
                  crawlup.in      -> /var/www/crawlup/site       (static, from site/dist)
                  tenant.crawlup.in -> /var/www/crawlup/owner-web (static SPA, from owner-web/dist)
                  api.crawlup.in  -> 127.0.0.1:4000  (PM2: crawlup-api, Node 22)
                systemd timers -> node src/jobs/run.js <job>   (UTC, IST noted in each file)
                                   |  TLS, caching_sha2_password
                                   v
                Lightsail managed MySQL 8.4.13 (remote)
```

OCR (PaddleOCR) is a separate step, `docs/DEPLOY_OCR_AWS.md`, done after the API is live. Until then it is not installed and the app falls back to typing the values by hand.

On the instance:

| What | Where |
| --- | --- |
| App folder | `/home/ubuntu/crawlup` (`backend/`, `database/migrations/`, `scripts/`, `deploy/aws/`, `ecosystem.config.cjs`) |
| Settings file | `/home/ubuntu/crawlup/backend/.env` (chmod 600) |
| Screenshots | `/home/ubuntu/crawlup-storage` (chmod 700, outside every web folder) |
| Database CA bundle | `/home/ubuntu/crawlup/certs/rds-ap-south-1-bundle.pem` |
| Company site files | `/var/www/crawlup/site` |
| Owner app files | `/var/www/crawlup/owner-web` |
| nginx file | `/etc/nginx/sites-available/crawlup` |

Values you must have before you start (only you know them from the Lightsail console):

- [ ] the SSH key file for the instance (for example `~/Downloads/LightsailDefaultKey-ap-south-1.pem`, `chmod 400` it)
- [ ] the managed database **endpoint name** (a host name, never its IP), the master user name, and the master password
- [ ] an email address for certificate expiry notices (certbot step)

---

## A. DNS and the Lightsail firewall

- [ ] At your DNS provider create four **A** records, all to `65.2.198.58`: `crawlup.in`, `www.crawlup.in`, `tenant.crawlup.in`, `api.crawlup.in`. Remove any older record that points these names elsewhere (the cPanel host).
- [ ] Lightsail console, the instance, **Networking**, IPv4 Firewall: rules for **SSH 22**, **HTTP 80** and **HTTPS 443** exist. (Certbot needs 80 open, even after you have certificates.)
- [ ] The public IP is a **static IP** attached to the instance (Networking tab), so it does not change on a restart. (unverified: label in the console)
- [ ] On the Mac, wait for DNS: `dig +short crawlup.in tenant.crawlup.in api.crawlup.in www.crawlup.in` shows `65.2.198.58` four times. Do not run certbot (step J) until it does.

## B. Bootstrap the instance

On the Mac, log in (answer `yes` to the host key question):

```bash
KEY=~/Downloads/LightsailDefaultKey-ap-south-1.pem      # your key file
ssh -i "$KEY" ubuntu@65.2.198.58
```

Everything from here to step K, marked "on the server", is typed in that SSH session.

- [ ] (on the server) Update and install the packages. `mysql-client` is for the optional backup job and for creating the database user; `build-essential` is for npm packages that compile:

  ```bash
  sudo apt update && sudo apt -y upgrade
  sudo apt -y install nginx build-essential curl rsync mysql-client
  # git is optional (nothing here pulls from git): sudo apt -y install git
  ```

- [ ] (on the server) Add 1 GB of swap. Lightsail Ubuntu has none, and `npm ci` can run out of memory on 1 GB:

  ```bash
  sudo fallocate -l 1G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
  free -h        # Swap: 1.0Gi
  ```

- [ ] (on the server) Install Node 22 with nvm for the `ubuntu` user, then PM2:

  ```bash
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  source ~/.nvm/nvm.sh
  nvm install 22 && nvm alias default 22
  node -v        # v22.x
  npm install -g pm2
  ```

- [ ] (on the server) Create the folders. The web roots are under `/var/www` on purpose: `/home/ubuntu` is closed to nginx's user.

  ```bash
  mkdir -p ~/crawlup/certs ~/crawlup/database/migrations ~/crawlup/scripts ~/crawlup/deploy/aws
  mkdir -p ~/crawlup-storage && chmod 700 ~/crawlup-storage
  sudo mkdir -p /var/www/crawlup/site /var/www/crawlup/owner-web
  sudo chown -R ubuntu:ubuntu /var/www/crawlup
  ```

- [ ] (on the server) The firewall on the instance (`ufw`) is off by default on Lightsail and the Lightsail firewall in step A does the job. Do not enable `ufw` unless you first run `sudo ufw allow OpenSSH`.

## C. Upload from the Mac (rsync)

The two dists are built here on the Mac, not on the 1 GB server. They are already built in this repo with the production addresses; to rebuild them, from the repo root:

```bash
(cd owner-web && VITE_API_BASE_URL=https://api.crawlup.in VITE_BASE_PATH=/ npm run build)
(cd site && VITE_APP_URL=https://tenant.crawlup.in VITE_API_BASE_URL=https://api.crawlup.in npm run build)
```

- [ ] (on the Mac) Upload. Run from the repo root. `.env`, `node_modules`, `tests` and local database dumps are never sent:

  ```bash
  cd /Users/npula/Desktop/Projects/rental-saas
  KEY=~/Downloads/LightsailDefaultKey-ap-south-1.pem
  HOST=ubuntu@65.2.198.58
  SSH="ssh -i $KEY"

  # 1. The API (not .env, not node_modules, not tests)
  rsync -az --delete -e "$SSH" \
    --exclude node_modules --exclude .env --exclude '.env.*' --exclude tests --exclude dev --exclude '*.log' --exclude .DS_Store \
    backend/ $HOST:/home/ubuntu/crawlup/backend/

  # 2. Migrations (the app looks for ../../database/migrations) and the backup script
  rsync -az --delete -e "$SSH" database/migrations/ $HOST:/home/ubuntu/crawlup/database/migrations/
  rsync -az -e "$SSH" scripts/backup.sh $HOST:/home/ubuntu/crawlup/scripts/backup.sh

  # 3. PM2 file, nginx file, units and timers
  rsync -az -e "$SSH" ecosystem.config.cjs $HOST:/home/ubuntu/crawlup/ecosystem.config.cjs
  rsync -az --delete -e "$SSH" --exclude legacy-ec2 deploy/aws/ $HOST:/home/ubuntu/crawlup/deploy/aws/

  # 4. The two built dists (no .htaccess: that file is for the old host)
  rsync -az --delete -e "$SSH" --exclude .htaccess owner-web/dist/ $HOST:/var/www/crawlup/owner-web/
  rsync -az --delete -e "$SSH" --exclude .htaccess site/dist/      $HOST:/var/www/crawlup/site/
  ```

- [ ] Check on the server: `ls /var/www/crawlup/owner-web/index.html /var/www/crawlup/site/privacy-policy/index.html /home/ubuntu/crawlup/backend/src/server.js /home/ubuntu/crawlup/database/migrations | tail -3` lists them, and `ls -a /home/ubuntu/crawlup/backend | grep -c '^.env$'` is `0` (no `.env` yet, that is next).

## D. Install the backend dependencies

- [ ] (on the server)

  ```bash
  cd ~/crawlup/backend && source ~/.nvm/nvm.sh
  npm ci --omit=dev --no-audit --no-fund
  ```

  It finishes without errors. If it is killed (out of memory), confirm the swap from step B and run it again.

## E. The server settings file (`backend/.env`)

Start from the template (no secrets in it): `~/crawlup/deploy/aws/backend.env.example`.

- [ ] (on the server) Create the managed database user. Connect as the master user (it prompts for the master password; use the endpoint from the console; the server certificate is checked in step E.2, so this first connection uses `--ssl-mode=REQUIRED`):

  ```bash
  mysql -h YOUR-DB-ENDPOINT -P 3306 -u MASTER_USER -p --ssl-mode=REQUIRED
  ```

  ```sql
  CREATE DATABASE IF NOT EXISTS rental_saas CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
  CREATE USER 'crawlup_app'@'%' IDENTIFIED BY 'CHOOSE_A_24_PLUS_CHARACTER_PASSWORD_OF_LETTERS_AND_DIGITS';
  GRANT ALL PRIVILEGES ON rental_saas.* TO 'crawlup_app'@'%';
  FLUSH PRIVILEGES;
  EXIT;
  ```

  (The default `caching_sha2_password` plugin of MySQL 8.4 is what the app's driver expects, nothing to change.) If the connection times out, the instance cannot reach the database yet: in the Lightsail console enable **VPC peering** for the region (Account, Advanced) and make sure the database is not set to block this instance. (unverified: console labels)

- [ ] **E.2** (on the server) Download the CA bundle for the database certificate (so the app can verify the server). The Connect tab of the database in the console says which CA is used; for Mumbai the regional RDS bundle is:

  ```bash
  curl -fsSL -o ~/crawlup/certs/rds-ap-south-1-bundle.pem https://truststore.pki.rds.amazonaws.com/ap-south-1/ap-south-1-bundle.pem
  grep -c 'BEGIN CERTIFICATE' ~/crawlup/certs/rds-ap-south-1-bundle.pem      # more than 0
  ```

  (unverified: the address. If the download fails, take the CA certificate from the database's Connect tab in the console and put it at that same path.) Quick start only, if you cannot get the bundle yet: leave `DB_SSL_CA` out and set `DB_SSL_REJECT_UNAUTHORIZED=false` (encrypted but the server is not verified). Verify it as soon as you can.

- [ ] (on the server) Generate the three secrets, copy each into a password manager **now**, then create the file:

  ```bash
  openssl rand -hex 32     # APP_ENCRYPTION_KEY  (64 hex characters)
  openssl rand -hex 32     # OTP_PEPPER
  openssl rand -hex 48     # JWT_SECRET
  cp ~/crawlup/deploy/aws/backend.env.example ~/crawlup/backend/.env
  chmod 600 ~/crawlup/backend/.env
  nano ~/crawlup/backend/.env
  ```

- [ ] Every name below is set in `backend/.env`. **Mandatory** ones are the ones the app refuses to start without (it prints the names that are wrong, never the values):

  | Name | Value | |
  | --- | --- | --- |
  | `NODE_ENV` | `production` | |
  | `PORT`, `HOST` | `4000`, `127.0.0.1` | nginx is the only way in |
  | `TRUST_PROXY_HOPS` | `1` | one proxy (nginx) |
  | `DB_HOST` | the managed endpoint **name** | **mandatory**, not an IP address |
  | `DB_PORT` | `3306` | |
  | `DB_USER` | `crawlup_app` (or your choice) | **mandatory** |
  | `DB_PASSWORD` | the password you chose above | **mandatory** |
  | `DB_NAME` | `rental_saas` | **mandatory** |
  | `DB_SSL` | `true` | **mandatory** for a remote database |
  | `DB_SSL_CA` | `/home/ubuntu/crawlup/certs/rds-ap-south-1-bundle.pem` | or `DB_SSL_REJECT_UNAUTHORIZED=false` as the quick start |
  | `JWT_SECRET` | the 48 byte hex value | **mandatory**, 32 or more characters |
  | `APP_ENCRYPTION_KEY` | the 64 hex characters | **mandatory** |
  | `OTP_PEPPER` | the second 64 hex characters | **mandatory** in practice: back it up |
  | `CORS_ORIGINS` | `https://tenant.crawlup.in,https://crawlup.in` | **mandatory**, https origins, no path, must include the `APP_BASE_URL` origin |
  | `APP_BASE_URL` | `https://tenant.crawlup.in` | https |
  | `STORAGE_DRIVER` | `local` | **mandatory** |
  | `STORAGE_DIR` | `/home/ubuntu/crawlup-storage` | **mandatory** and absolute when local |
  | `PLATFORM_ADMIN_ENABLED` | `true` only if you want the platform console | off by default; see step L |

  Never set `ALLOW_DEV_OTP`. Leave `OCR_SERVICE_URL` unset until `docs/DEPLOY_OCR_AWS.md`.

- [ ] (on the server) Check the settings load: `cd ~/crawlup/backend && source ~/.nvm/nvm.sh && node -e "require('./src/config/env'); console.log('environment OK')"` prints `environment OK`. If it lists names, fix those lines and run it again.

## F. Migrate the database

- [ ] (on a re-deploy, first) In the Lightsail console create a **snapshot** of the managed database. Migrations only go forward, rolling the code back does not undo them.
- [ ] (on the server)

  ```bash
  cd ~/crawlup/backend && source ~/.nvm/nvm.sh
  npm run migrate
  ```

  The output lists `applied: ...` lines and ends with `Migrations complete.` The last file applied (or skipped as already applied) is `0025_rent_reminder_log.sql`.
- [ ] Confirm: `mysql -h YOUR-DB-ENDPOINT -u crawlup_app -p --ssl-mode=REQUIRED rental_saas -e "SELECT COUNT(*) FROM _migrations"` shows 25.

## G. Create the first owner

SMS login is not live, so the first owner is created from the command line. The password is typed at a hidden prompt and never stored in a file or in your shell history.

- [ ] (on the server, in a real terminal)

  ```bash
  cd ~/crawlup/backend && source ~/.nvm/nvm.sh
  ALLOW_CREATE_OWNER=true node src/db/create_owner.js
  ```

  Answer: account name, owner name, phone (10 digit Indian mobile), password. Safe to run again for another owner. To reset a password later: `ALLOW_CREATE_OWNER=true node src/db/reset_owner_password.js`.

## H. Start the API under PM2

- [ ] (on the server)

  ```bash
  cd ~/crawlup && source ~/.nvm/nvm.sh
  pm2 start ecosystem.config.cjs
  pm2 status                                  # crawlup-api online (and nothing else)
  curl -s http://127.0.0.1:4000/health        # {"status":"ok",...}
  curl -s http://127.0.0.1:4000/health/db     # {"db":true}
  ```

  If it is not online: `pm2 logs crawlup-api --lines 40` (the settings problems are listed by name).
- [ ] Survive a reboot:

  ```bash
  pm2 save
  pm2 startup systemd -u ubuntu --hp /home/ubuntu
  ```

  The last command prints one line that starts with `sudo env PATH=...`. **Copy that line and run it**, then `pm2 save` once more. (Test it later with `sudo reboot`, wait a minute, log in, `pm2 status`.)

## I. nginx

- [ ] (on the server)

  ```bash
  sudo cp ~/crawlup/deploy/aws/nginx-crawlup.conf /etc/nginx/sites-available/crawlup
  sudo ln -sf /etc/nginx/sites-available/crawlup /etc/nginx/sites-enabled/crawlup
  sudo rm -f /etc/nginx/sites-enabled/default
  sudo nginx -t
  ```

  `nginx -t` must say `syntax is ok` and `test is successful`. If it names a line, **do not reload**: fix the file here and in the repo, rsync it again (step C.3), repeat.
- [ ] `sudo systemctl reload nginx`
- [ ] Check each site over plain http before TLS (the `Host` header picks the block):

  ```bash
  curl -sI -H 'Host: tenant.crawlup.in' http://127.0.0.1/ | head -3          # 200
  curl -sI -H 'Host: tenant.crawlup.in' http://127.0.0.1/login | head -3      # 200 (SPA fallback)
  curl -sI -H 'Host: crawlup.in' http://127.0.0.1/privacy-policy | head -3    # 200
  curl -s  -H 'Host: api.crawlup.in' http://127.0.0.1/health                  # {"status":"ok",...}
  ```

## J. TLS with certbot

- [ ] (on the server) Install and issue one certificate for all four names. Use your own email:

  ```bash
  sudo apt -y install certbot python3-certbot-nginx
  sudo certbot --nginx -d crawlup.in -d www.crawlup.in -d tenant.crawlup.in -d api.crawlup.in \
    --agree-tos -m YOUR_EMAIL --no-eff-email --redirect
  ```

  Certbot adds the 443 blocks, the certificate paths and the http to https redirects to `/etc/nginx/sites-available/crawlup`. It fails if DNS (step A) or port 80 is not ready.
- [ ] `sudo nginx -t && sudo systemctl reload nginx`
- [ ] Auto renew is on: `systemctl list-timers | grep certbot` shows a timer, and `sudo certbot renew --dry-run` ends with `Congratulations, all simulated renewals succeeded`.
- [ ] HSTS stays off for now (the line is commented in the nginx file). Turn it on only after everything works over https and you accept that browsers will refuse plain http for a year.

## K. systemd timers for the jobs

Each timer starts `crawlup-job@<job>.service`, which runs `node src/jobs/run.js <job>` from the backend folder as `ubuntu`, reading `backend/.env`. Times are UTC, with the IST time written in each file.

| Job | When (UTC) | IST | What it does |
| --- | --- | --- | --- |
| `rent_generation` | daily 18:40 | 00:10 | makes the new month's rent rows |
| `otp_cleanup` | hourly at :07 | :37 | removes expired login codes |
| `screenshot_cleanup` | daily 03:30 | 09:00 | removes old payment screenshots |
| `import_cleanup` | daily 22:15 | 03:45 | removes draft imports older than 7 days |
| `px_cleanup` | daily 03:45 | 09:15 | prunes product analytics rows older than 180 days |
| `utility_fixed_bills` | daily 18:50 | 00:20 | makes each month's fixed utility bill once |
| `rent_reminders` | **hourly, minute 35 UTC** | hourly | Automatic rent reminders from each host's schedule (Account > Rent reminders). Must run hourly, not daily. No catch up after downtime, by design |
| `db_backup` | daily 20:30 | 02:00 | **optional**, see below |

- [ ] (on the server) Install the service (its three placeholders are filled in here) and the seven timers, enable and start them:

  ```bash
  source ~/.nvm/nvm.sh
  cd ~/crawlup/deploy/aws/systemd
  sudo sh -c "sed -e 's#__APP_USER__#ubuntu#g' -e 's#__APP_DIR__#/home/ubuntu/crawlup#g' -e 's#__NODE_BIN__#$(command -v node)#g' crawlup-job@.service > /etc/systemd/system/crawlup-job@.service"
  JOBS="rent_generation otp_cleanup screenshot_cleanup import_cleanup px_cleanup utility_fixed_bills rent_reminders"
  for j in $JOBS; do sudo cp crawlup-$j.timer /etc/systemd/system/; done
  sudo systemctl daemon-reload
  for j in $JOBS; do sudo systemctl enable --now crawlup-$j.timer; done
  ```

- [ ] Verify the files: `systemd-analyze verify /etc/systemd/system/crawlup-job@.service /etc/systemd/system/crawlup-*.timer` prints nothing (no warnings about the units).
- [ ] Verify they are scheduled: `systemctl list-timers 'crawlup-*'` lists seven timers with a NEXT time.
- [ ] Run one by hand: `sudo systemctl start crawlup-job@otp_cleanup.service; journalctl -u crawlup-job@otp_cleanup -n 5 --no-pager` shows a line like `job=otp_cleanup status=ok rows=0`. (`status=skipped_locked` is also fine.)
- [ ] **Optional backup** (the managed database also has Lightsail snapshots, which are the main safety net). To add a `mysqldump` job: set `BACKUP_DIR=/home/ubuntu/crawlup-backups` in `backend/.env`, make sure `mysqldump --version` works (step B installed `mysql-client`), then `sudo cp ~/crawlup/deploy/aws/systemd/crawlup-db_backup.timer /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now crawlup-db_backup.timer`, and run `sudo systemctl start crawlup-job@db_backup.service` once to see a dump appear. The app user needs the privileges `mysqldump` uses (the `ALL` grant above covers it). The dump connection is encrypted when the server offers TLS. (unverified on this server)
- [ ] After a Node upgrade (`nvm install` of a newer 22) repeat the `sed` line above: the service file holds the absolute path of node.

## L. Smoke test

Replace nothing: these are the real addresses.

- [ ] `curl -s https://api.crawlup.in/health` shows `"status":"ok"`.
- [ ] `curl -s https://api.crawlup.in/health/db` shows `{"db":true}`.
- [ ] `curl -sI http://crawlup.in | head -3` redirects to https; `curl -sI https://www.crawlup.in | head -3` redirects to `https://crawlup.in/`.
- [ ] `https://tenant.crawlup.in` in a browser shows the Tenant OS showcase landing page. `https://tenant.crawlup.in/login` loads (no 404) and a hard refresh on it still loads.
- [ ] Sign in as the owner from step G on `tenant.crawlup.in` (phone and password). The dashboard opens and shows no network error in the browser console (CORS is correct).
- [ ] `https://crawlup.in` loads and `https://crawlup.in/privacy-policy` loads. `https://crawlup.in/pricing` redirects to `https://tenant.crawlup.in/#pricing`.
- [ ] Open `https://crawlup.in/contact`, submit the lead form once. It shows its success message (this is a cross origin call from `crawlup.in` to `api.crawlup.in`, so it proves `CORS_ORIGINS`).
- [ ] Platform admin and Leads (only if you want it): in `backend/.env` set `PLATFORM_ADMIN_ENABLED=true`, then on the server `cd ~/crawlup/backend && source ~/.nvm/nvm.sh && ALLOW_CREATE_PLATFORM_ADMIN=true node src/db/create_platform_admin.js` (email, name, hidden password; the authenticator secret is shown **once**, scan it now), then `pm2 restart crawlup-api`. Open `https://tenant.crawlup.in/platform`, sign in with the password and authenticator code, open **Leads**: the lead from the previous box is listed.
- [ ] `pm2 status` shows `crawlup-api` online and `free -h` shows memory not exhausted.

## M. Restart, update and rollback notes

- **Restart the API:** `pm2 reload crawlup-api` (or `pm2 restart crawlup-api --update-env` after changing `.env`). Logs: `pm2 logs crawlup-api`. Nginx: `sudo nginx -t && sudo systemctl reload nginx`.
- **Ship a new version:** on the Mac rebuild the dists if the frontend changed and repeat step C. For backend changes then on the server: `cd ~/crawlup/backend && source ~/.nvm/nvm.sh && npm ci --omit=dev && npm run migrate && pm2 reload crawlup-api` (snapshot the database before `npm run migrate`, step F). The dists need nothing on the server: nginx serves the new files at once (`index.html`, `sw.js` and the manifest are never cached).
- **Roll back the code:** on the Mac check out or restore the previous version of the repo, rebuild the dists, repeat step C and `pm2 reload crawlup-api`. Keep a copy of the working backend folder on the server before an upgrade: `tar czf ~/backend-$(date -u +%Y%m%dT%H%M%SZ).tgz -C ~/crawlup --exclude=node_modules backend`.
- **Migrations are forward only.** Rolling the code back does not undo them. To undo a bad migration, restore the Lightsail snapshot taken in step F (this loses what was written after it).
- **APP_ENCRYPTION_KEY is forever.** It encrypts the settings vault (Platform > Settings: WhatsApp token, SMTP password, Sentry DSN). If it is lost or changed, every stored setting becomes unreadable and must be entered again. Keep it, `OTP_PEPPER` and `JWT_SECRET` in a password manager. Changing `JWT_SECRET` signs everyone out.
- **After a reboot:** `pm2 status` shows `crawlup-api` online, `systemctl list-timers 'crawlup-*'` shows the timers. If PM2 did not come back, repeat the `pm2 startup` line in step H.
- **OCR:** follow `docs/DEPLOY_OCR_AWS.md` (2 GB RAM plus swap, venv, PM2 app `crawlup-ocr` capped at 900 MB). `ecosystem.config.cjs` starts it only when `ocr-service/.venv` exists.

## N. Things that could not be verified from the Mac

- the nginx file (`nginx -t` in step I is the first real check) and certbot's edit of it
- the CA bundle address, the managed database VPC peering and the exact console labels
- `mysqldump` over TLS against the managed database (only if you enable the backup timer)
- the unit and timer files under a real systemd (`systemd-analyze verify` in step K is the first check)
