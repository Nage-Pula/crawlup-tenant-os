# CrawlUP company site (crawlup.in)

A standalone Vite and React site that builds to static files. It is separate from the app (`owner-web`, served at tenant.crawlup.in) and shares no code with it, only the brand colors. Nothing here changes the app.

## Run and build

- `npm install`, `npm run dev` (local).
- `npm run build` runs three steps: `scripts/generate-sitemap.js` (writes `public/sitemap.xml`), `vite build`, then `scripts/prerender-meta.js` (writes `dist/<route>/index.html` for every route with its own title, description, canonical, social tags and JSON-LD).
- Serve `dist/` with nginx or any static host. Host config: `deploy/nginx-crawlup.in.conf` and `vercel.json` (www to apex, trailing slash, legacy paths).

## Routes

`/`, `/rental-os`, `/school-os`, `/portfolio`, `/contact`, `/privacy-policy`, `/terms`, `/refund-policy`, `/dpa`, `/acceptable-use`, `/security`, `/grievance`. Real paths, handled by a small History API router (`src/lib/router.jsx`). Old `#/privacy` and `#/terms` links are redirected. To add a page, add it to `ROUTES` in `src/seo-data.js` (title 50 to 60 characters, description 150 to 160), then to `src/App.jsx`. The sitemap, head tags and JSON-LD follow from that one list.

## Content

- Menus, plans, portfolio and all corporate facts are in `src/config.js`. Plan prices and unit limits must stay in step with the app.
- The seven legal pages are in `src/legalContent.js`. Keep them true to what the app does.
- FAQ text is in `src/seo-data.js` and feeds both the page and the FAQPage JSON-LD.
- `public/llms.txt` and `public/llms-full.txt` are hand written summaries for AI search. Keep them in step with the site.
- No PAN, bank detail or Aadhaar belongs anywhere in this repo.

## Environment (all optional, build time)

- `VITE_API_BASE_URL`: the API for the forms (default `https://api.crawlup.in`). Add `https://crawlup.in` to `CORS_ORIGINS` on the API.
- `VITE_GTM_ID` or `VITE_GA4_ID`: switches analytics on. Consent Mode v2 defaults to denied, and a consent banner appears. With neither set there is no analytics script, no cookie and no banner.
- `VITE_GSC_TOKEN`: Google Search Console verification token (otherwise a placeholder meta tag is written).

## Behaviour notes

- The hero simulator, the product tour tabs and the calculator are simulations with sample data. They never call the API.
- The only API call is `POST /api/v1/public/leads`. That endpoint has no `school_os` service value, so the School OS waitlist sends `service: other` with a message that names School OS.
- Analytics events (`src/lib/analytics.js`): cta_click, demo_request_submit, pricing_plan_select, whatsapp_contact_click, phone_call_click, calculator_interact.
- Client demo and staging subdomains must send `X-Robots-Tag: noindex, nofollow`. The site also sets noindex itself on any host other than crawlup.in.
- The site uses the system font stack, so there is no web font to preload.
