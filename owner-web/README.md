# CrawlUP owner-web

Mobile first web app for property owners and staff. React 18, Vite, JavaScript. Talks to the backend over REST only.

## Run

    cp .env.example .env
    npm install
    npm run dev      # http://localhost:5173, /api is proxied to http://localhost:4000
    npm run build    # output in dist/

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| VITE_API_BASE_URL | http://localhost:4000 | Backend origin for production builds. In dev the Vite proxy is used instead. |
| VITE_BASE_PATH | / | Public path the app is served from, for example /owner/ for a subfolder. Used for assets, the router basename and the .htaccess rules. |

## Deploying to Apache shared hosting

The app uses BrowserRouter, so deep links such as /rooms/add need a server fallback to index.html. The build writes `dist/.htaccess` with a RewriteBase and fallback rule that match VITE_BASE_PATH. Set VITE_BASE_PATH before building, then upload the contents of `dist/` (including the hidden .htaccess) to that folder.

## App entry (Brick U5)

- `/` is the public Home page for signed-out visitors (`src/screens/Home.jsx`). A signed-in owner is sent to `/home` (the dashboard, or the Add property wizard when the owner has no property yet). There is no splash and no onboarding.
- `Log in` and `Get started` on Home open `/login`. Back from login returns to Home. A protected page opened while signed out redirects to `/login` and returns there after sign in (router state `from`, see `src/lib/returnTo.js`).
- The installed app (`display-mode: standalone` or `navigator.standalone`) skips Home: signed out goes to `/login`, signed in to the dashboard.
- Any unknown address shows the Not found screen (`src/screens/NotFound.jsx`).
- The Install button lives on Home (after `beforeinstallprompt`, otherwise iPhone and Android steps as plain text) and in the signed-in menu. The login screens show no install hints.

## Installable app (PWA)

The build is an installable web app (`vite-plugin-pwa`, `injectManifest`, worker source in `src/sw.js`). It works on any `VITE_BASE_PATH`: the manifest `start_url`, `scope` and `id` and the worker scope follow it.

- The worker precaches the app shell and built files only. Every request with `/api/` in its path goes straight to the network and is never stored. Navigations get the cached `index.html`, with `offline.html` as the last resort.
- A new worker waits until the person taps Reload in the "Update available" bar. Nothing reloads by itself.
- The worker is only built and registered in production builds. `npm run dev` has no service worker.
- Icons live in `public/` and are generated once from `crawlup-logo.png` with `python3 scripts/make-pwa-icons.py` (needs Pillow). Run it only when the logo changes.
- Check a build locally with `npm run build` then `npm run preview`, and look at DevTools, Application tab (Manifest, Service Workers, Cache Storage).

## Layout rules

320px wide is the smallest supported screen and everything must work there with no compromise: nothing clipped, nothing overlapping, nothing too small to tap, every state readable. 375px is not a target, it is only one of the widths in the sweep.

- Every new or changed screen must pass `npm run check:320` before it is called done. The guard needs the dev server, the backend started with `npm run dev:sweep` (high API rate limit) and the stress data (`cd backend && npm run seed:stress`, see `docs/STRESS_SEED.md`).
- It visits every route and overlay at 320x568, 320x720, 375x667, 390x844 and 768x1024 and checks: no page level horizontal scroll, no element outside the screen, no clipped text, no overlap, tap targets of at least 44 by 44, nothing hidden under the bottom nav or banners, text of at least 11px (sentences at least 14px, form fields at least 16px), fields stay visible when focused, Telugu text keeps its line height, and a 200 percent zoom run.
- A part of a screen that is meant to scroll sideways (a row of chips, for example) is marked `data-scroll-x` and shows an edge fade. Nothing else may extend past the screen. Intentional stacking is marked `data-overlap-ok`, and a tap target that cannot reach 44px for a stated reason is marked `data-tap-ok` and listed in the brick report.
- Names that are cut with an ellipsis must carry a `title` with the full text. Long names otherwise wrap (`overflow-wrap: anywhere`).
- Do not set `user-scalable=no` or `maximum-scale=1`. Below 320px the page may scroll sideways but must not overlap or hide primary buttons.
- Definition of done for every later UI brick (T2 and after): run `npm run check:320` and report the result.

## Data

Auth, properties, structure, floors and rooms are live. Rent, Activity and Tenant screens use sample data from `src/mock/` and are tagged "Sample data" in the UI. Money is integer paise everywhere and converted to rupees only for display. Timestamps are UTC in and shown in IST.
