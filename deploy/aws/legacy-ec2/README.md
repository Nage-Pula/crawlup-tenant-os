# deploy/aws: the AWS staging kit (Brick H2)

The step by step guide is [docs/DEPLOY_AWS.md](../../docs/DEPLOY_AWS.md). This folder holds the files it installs on the server. There are no secrets in here: the real settings file lives only on the server (`/etc/rentos/backend.env`).

| File | Goes to (on the server) | What it is |
| --- | --- | --- |
| `nginx/conf.d/rentos-http.conf` | `/etc/nginx/conf.d/` | upstream to Node, rate limit zones, per request `Referrer-Policy` and `X-Robots-Tag` maps |
| `nginx/snippets/*.conf` | `/etc/nginx/snippets/` | TLS, security headers (web app and API), the proxy settings, the HSTS switch |
| `nginx/snippets/rentos-hsts.conf.enable` | copied over `rentos-hsts.conf` in the "Turn on HSTS" step | the HSTS header, off until you decide |
| `nginx/sites-available/00-rentos-bootstrap.conf` | `/etc/nginx/sites-available/` | used once, so Let's Encrypt can reach port 80 before a certificate exists |
| `nginx/sites-available/app.crawlup.in.conf` | `/etc/nginx/sites-available/` | the web app: static files, cache rules, single page app fallback |
| `nginx/sites-available/api.crawlup.in.conf` | `/etc/nginx/sites-available/` | the API: TLS, 6 MB uploads, limits, proxy to `127.0.0.1:4000` |
| `systemd/rentos-api.service` | `/etc/systemd/system/` | the API as user `rentos`, restart on failure, hardening |
| `systemd/rentos-job@.service` | `/etc/systemd/system/` | runs one job once (`rentos-job@rent_generation`) |
| `systemd/rentos-*.timer` | `/etc/systemd/system/` | when each job runs (UTC, with the IST time in the comment) |
| `certbot/reload-nginx.sh` | `/etc/letsencrypt/renewal-hooks/deploy/` | reloads Nginx after a certificate renewal |
| `bin/rentos-cli` | `/usr/local/bin/` | runs `migrate`, `create-owner`, `reset-owner-password`, `job`, `check-env` as the app user with the production settings |
| `backend.env.example` | template for `/etc/rentos/backend.env` | every setting, with comments |
| `remote_release.sh` | not installed: streamed over ssh by the deploy scripts | unpack, `npm ci`, switch `current`, migrate, restart, health check, roll back |

From the repo root: `scripts/package-release.sh`, `scripts/deploy_aws.sh`, `scripts/rollback_aws.sh`, `scripts/smoke_staging.sh`.
