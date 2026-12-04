# Deploy: the renter (tenant) app

The renter app is `tenant-web`, a separate Vite React PWA. It uses the same backend (api.crawlup.in) and the same database as the host app.
It is served on the SAME domain as the host app, under `/my/` (https://tenant.crawlup.in/my/). Tenant Login is https://tenant.crawlup.in/login-tenant,
which sends the renter on to it. No other subdomain is used.

How a renter gets in (see docs/AUTH_REDESIGN.md): the host switches the app on for the renter and shares the app link and the first password. The renter signs in
once with that password, then registers (one WhatsApp code, a Google account, a password of their own). After that, signing in is the mobile number and the password
(or Google). Forgot password sends one WhatsApp code, or uses the Google Authenticator app when the number is not on WhatsApp.

## 1. Backend (api.crawlup.in)
1. `rsync` the `backend/` folder and `database/migrations/` as usual.
2. Backend env: `CORS_ORIGINS` already holds `https://tenant.crawlup.in` (the renter app is on that origin). Set `TENANT_APP_URL=https://tenant.crawlup.in/my` (used in the invite text).
3. `npm ci --omit=dev`, `npm run migrate` (applies 0026 and 0029), `pm2 restart` the API.
4. WhatsApp: the Meta settings of Platform > Settings are used only for the registration code, the forgot password code, and an optional second step.
5. Google: set `GOOGLE_CLIENT_ID` (and `GOOGLE_CLIENT_SECRET`) in Platform > Settings > Sign in with Google. Add `https://tenant.crawlup.in` under Authorized JavaScript origins of the OAuth client.

## 2. Host app (owner-web)
`npm ci && npm run build`, then `rsync` `dist/` to `/var/www/crawlup/owner-web/` as usual. Do NOT set `VITE_TENANT_APP_URL` in production: Tenant Login then stays on `/login-tenant`,
which redirects to `/my/`. (`VITE_TENANT_APP_URL` is only for local development, for example `http://localhost:5174`.)

## 3. Renter app (tenant-web)
1. `cd tenant-web && npm ci`
2. `VITE_API_BASE_URL=https://tenant.crawlup.in VITE_BASE_PATH=/my/ VITE_OWNER_APP_URL=https://tenant.crawlup.in VITE_SENTRY_DSN=<its own Sentry project, optional> npm run build`
3. `rsync -az --delete dist/ <server>:/var/www/crawlup/my/`
4. nginx: deploy/aws/nginx-crawlup.conf already holds the `/login-tenant` redirect and the `/my/` locations in the tenant.crawlup.in server block. Copy it, then `nginx -t && systemctl reload nginx`.
   (On cPanel hosting, serve the `dist/` folder under `/my/` of the same site; the build writes an `.htaccess`.)

## 4. Switch it on for a renter
Host app > Tenants > the tenant > Renter app > switch on. "Prepare invite" gives a WhatsApp message with the link. The renter opens the link, signs in with the mobile number and the first password, and finishes registration.
A renter who forgets the password and whose number is not on WhatsApp can register the Google Authenticator app; if neither works, the host makes a new password (Renter app > New password) and the renter signs in with it.

## Checks
`npm run check:320` in `tenant-web` (needs the dev server, a development backend with NO WhatsApp token, and the stress owner from `cd backend && npm run seed:stress`; see the script header).
