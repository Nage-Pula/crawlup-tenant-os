# CC Prompt: Brick DEPLOY1, publish to MilesWeb cPanel (build bundles, htaccess, runbook)

Fresh CC session. You cannot reach the server: you only build production bundles on this Mac, write the deploy .htaccess files and env templates, and write one exact runbook. Nage does every cPanel click and upload himself. Do NOT ask for or store any password, DB password, JWT secret or server credential anywhere in the repo.

Standing rules: read each file before editing, no em dashes and no en dashes anywhere, no git commands, Node 22, no secrets committed, all existing tests stay green (run them, report the count), 320px not affected. The hosting target is cPanel on CloudLinux (MilesWeb), not AWS.

## The live server
Shared cPanel with many unrelated apps (leave them alone). Only these belong to this project:
- crawlup.in: document root, currently an OLD Next.js static export. Overwrite with the company site.
- tenant.crawlup.in: document root, almost empty. The owner app (static SPA) goes here.
- api.crawlup.in: does NOT exist yet. Nage creates it as a cPanel Node.js App for the backend.
- admin.crawlup.in and test.crawlup.in: out of scope.
Node selector 18, 20, 22, 24: use 22. MySQL is local (host 127.0.0.1).

## Final architecture
- crawlup.in: static company site (site/dist)
- tenant.crawlup.in: static owner app and public /pay/:token page (owner-web/dist)
- api.crawlup.in: Node 22 backend under Passenger (backend, app.js is the startup file)
- OCR: DEFERRED. OCR_SERVICE_URL unset, ocr_available false, scan screens fall back to manual entry.

## Audit first (read only), then continue
app.js and PORT; production env list; owner-web API env name and base path; site env names and SPA routing; every hardcoded app URL; migrations list and runner; package-release.sh and DEPLOY_MILESWEB.md; cron job runner and names; boot with OCR unset.

## Part 1: URL consistency
App origin https://tenant.crawlup.in and API origin https://api.crawlup.in everywhere, driven by env, never hardcoded. Backend APP_BASE_URL=https://tenant.crawlup.in, CORS_ORIGINS=https://tenant.crawlup.in,https://crawlup.in.

## Part 2: three upload bundles into deploy/dist-cpanel/ (git ignored)
rentos-api.zip (app.js, src, database migrations and runner, needed scripts, package files, .env.production.example with placeholders; no node_modules, tests, dev files, .env), tenant-app.zip (contents of owner-web/dist, VITE API URL https://api.crawlup.in, base /), crawlup-site.zip (contents of site/dist with sitemap, robots.txt, llms.txt). Print size and top level of each.

## Part 3: .htaccess files in deploy/cpanel/
site.htaccess (HTTPS, SPA fallback, no-cache for index and service worker and manifest, immutable hashed assets, security headers, gzip, 301s for old routes that exist) and tenant.htaccess (same, plus the public /pay path, pay page stays noindex). No Passenger .htaccess for the API. HSTS only as a commented line.

## Part 4: runbook docs/DEPLOY_CPANEL.md
Mark docs/DEPLOY_MILESWEB.md superseded. Ordered steps with a checkbox each: A delete and keep on crawlup.in, B tenant.crawlup.in, C MySQL, D create api subdomain, E Node.js App fields and the env block, F migrations, G first owner via create_owner CLI (OTP not live, expected), H restart, I cron lines, J smoke test, K what is not covered.

## Verify and report (short)
Full test count on Node 22, URL files changed, app.js PORT change if needed, zip names and sizes, the two .htaccess files, OCR absent boot confirmation, what could not be verified without the server, open questions. Do not deploy, do not run git, do not start OCR or SMS work.
