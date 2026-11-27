# Brick L1: Public company site (crawlup.in), install page, leads and legal pages

Builds the public home page of CrawlUP IT Services as a fast static site, adds the `/install` page and the first public API endpoint (lead capture). The approved design is in `docs/ui-reference/site/` (`home-desktop.html` at 1280px and `home-mobile.html` at 320px). Read both files and the README there first, they are the source of truth for structure, copy, spacing, colors and animation intent.

## Domain layout (decided)

- `crawlup.in` (and `www`, redirected to the root): this static marketing site.
- `app.crawlup.in`: the Rental OS app (owner-web, PWA).
- `api.crawlup.in`: the Node API.

## Rules for this whole brick

1. Audit before edit. Complete Step 0 and print its report before changing any file.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, docs, copy. Use commas, periods, colons or parentheses.
4. Never put these on the site, in the repo, or in any output: PAN, bank account numbers, personal phone numbers, personal email addresses, certificate scans. The only registration detail shown is the Udyam number in the footer.
5. Never print secret values. Run `scripts/backup.sh` before touching the development database. Migrations are idempotent, use the next free number.
6. The marketing site is plain HTML, CSS and a little vanilla JavaScript. No framework, no CSS library, no animation library. It lives in a new top level folder `site/` and must not change the owner-web build.
6b. 320px is the hard minimum, with no compromise (same rule as the app, see Brick R1). Everything on the site must work at 320px wide: no horizontal page scroll, no clipped or overlapping text, 44px tap targets, form inputs 16px or larger. Add `site/scripts/check-320.mjs` (headless Chrome, checks from Brick R1 Part 2 adapted to the static site, viewports 320x568, 320x720, 375x667, 768x1024, 1366x768, carousels marked `data-scroll-x`) and run it as part of verification.
7. The public lead endpoint must be abuse resistant (Part 4). All existing backend tests must still pass, `npm test` twice in a row.
8. Do not claim anything on the site that is not built. Each feature card and plan feature has a status (`live` or `soon`) read from one config file, rendered as a chip ("Coming soon" for `soon`). Use the statuses from the design files.
9. If something is unclear or conflicts with the code, stop and list it under "Open questions" instead of guessing.

## Step 0: Audit (read only)

Report in 15 lines or fewer: how owner-web routes `/`, `/login` and the onboarding today, whether an `/install` route exists, the current CORS allow list code, how rate limiters are registered, the migration numbers in use, and whether `docs/ui-reference/site/` exists.

## Part 1: The static site (`site/`)

Files: `index.html`, `privacy.html`, `terms.html`, `404.html`, `css/site.css`, `js/site.js`, `js/config.js`, `img/` (logo, favicons, og image), `robots.txt`, `sitemap.xml`, `.htaccess`.

1. `js/config.js` holds all settings in one object: `appUrl` (https://app.crawlup.in), `apiUrl` (https://api.crawlup.in), `supportEmail` (support@crawlup.in), `legalEntity` ("CrawlUP IT Services"), `udyamNumber` ("UDYAM-AP-04-0129464"), `registeredOffice` ("Guntur, Andhra Pradesh, India"), the feature, plan and product lists with statuses, and the portfolio projects. Page content is rendered from this config (or kept in static HTML with the statuses patched in by `site.js`), so flipping `soon` to `live` later is a one line change.
2. Sections and copy exactly as in the design: nav, hero, Rental OS features (6 cards), pricing (3 plans), other products (2), our work (4 projects), contact band, footer. Keep the headline "Smart software products built for real world operations." and the "Trusted by businesses across India, Canada and Qatar" line as designed.
3. Responsive: 320px up to 1440px and wider (content max width 1280px centered). No horizontal scroll of the page at any width.
4. Mobile (below 768px): the features, pricing and our work lists are horizontal swipe carousels (`scroll-snap-type: x mandatory`, hidden scrollbar, next card peeking). The page itself never scrolls sideways. A dot indicator below each carousel follows the scroll position (update on the `scroll` event with `requestAnimationFrame`, or `IntersectionObserver`), and a "Swipe" hint is shown. Desktop (768px and up) uses the grid layouts from the design. Carousels are keyboard reachable (focusable container, arrow keys scroll).
5. Animations (CSS first, JS only to trigger): hero text fade up with staggered delays, floating chips in the hero visual, slowly shifting hero gradient, pulsing primary button, nudging arrow, card hover lift, and reveal on scroll for sections using `IntersectionObserver` (add a class once, never re-hide). Everything is disabled under `prefers-reduced-motion: reduce`, and content must be fully visible when JavaScript is off.
6. Header: logo, links (Rental OS, Pricing, Products, Our work, Contact), "Rental SaaS login" (to `appUrl/login`) and "Explore Rental SaaS" (to the Rental OS section). On mobile, show the logo and a short "Rental login" button, plus a menu button that opens a simple full width panel with the links (close on link click and on Escape).
7. Install visibility: the footer keeps the "Install the app" block (Android and iPhone steps) and a button linking to `appUrl/install`. Keep a short "Open the app" link beside the login button.
8. Pricing buttons say "Request early access" and scroll to the contact band, which has the lead form (Part 4) in addition to the email button. Free plan too.
9. Fonts: self host Inter and Space Grotesk as woff2 (use `@fontsource` packages as a dev tool to copy the files, or download them) with `font-display: swap`, no requests to Google Fonts. Preload the two most used weights. Images are small, the logo is served at the sizes used (provide 1x and 2x or SVG if you can trace it cleanly, otherwise optimised PNG), all with `alt` text and width and height attributes.
10. Accessibility: semantic landmarks, one `h1`, skip link, visible focus rings, 44px touch targets, color contrast 4.5:1 or better (the design tokens already pass, keep them), `aria-label` on icon only buttons, carousels announced with `role="region"` and an accessible name.
11. Footer exactly as designed: company name and copyright, "Udyam registered micro enterprise, UDYAM-AP-04-0129464. Registered office: Guntur, Andhra Pradesh, India.", links to Privacy Policy, Terms of Service, Rental SaaS login and the support email.
12. SEO: unique `title` and `meta description`, canonical URL, Open Graph and Twitter card tags with a generated `og:image` (1200 by 630, brand gradient with the logo and headline, create it with a script and commit the PNG), JSON-LD `Organization` and `SoftwareApplication` (name, url, logo, address locality Guntur, email, no phone, no PAN), `sitemap.xml`, `robots.txt`, favicons (32, 180 apple touch, 192 and 512 for the manifest), `theme-color`. `404.html` branded with a link home.

## Part 2: Legal pages

1. Write `privacy.html` and `terms.html` in plain, readable English using the same design tokens. They must be real working pages (the footer links point to them), with an effective date and the legal entity name from `config.js`.
2. Privacy Policy must follow India's Digital Personal Data Protection Act 2023 in structure: who we are (data fiduciary), what we collect (owner and staff account data, tenant names and phone numbers entered by owners, last four digits of ID proofs only, rent and payment records, audit logs, lead form data, technical data like IP address and device type for security and error monitoring), why (providing the service, security, support), legal basis and consent for the lead form, who processes data (hosting provider, error monitoring when enabled, SMS and WhatsApp providers when added), retention, security measures in plain words (account isolation, hashed passwords, access logs), rights of data principals (access, correction, erasure, grievance redressal, nominee) and how to exercise them by email, a grievance contact (support email), children's data, changes to the policy. State clearly that owners are responsible for the tenant data they enter and that CrawlUP processes it on their behalf.
3. Terms of Service: what the service is, accounts and acceptable use, that CrawlUP records payments entered by owners and does not collect, hold or move rent money, fees and changes to pricing with notice, availability and support, data ownership and export, termination, limitation of liability, governing law (India) and place of jurisdiction as a config value `jurisdiction` (default "Courts of Andhra Pradesh, India", list it in Open questions).
4. Both pages end with a short line "Last updated: <date>". In your report state that these texts are a starting draft that must be reviewed by a lawyer before launch. Do not add a "draft" banner to the pages.

## Part 3: `/install` page in owner-web (public route)

1. Add a public route `/install` to owner-web (outside the signed in shell, same design tokens, works from 320px to desktop).
2. The page shows the logo, a short heading, and: an "Install app" button that appears only when the browser has fired `beforeinstallprompt` (Android Chrome and desktop Chrome and Edge), iPhone steps with small inline icons ("Tap Share, then Add to Home Screen"), a note for other browsers, and an "Open the app" button to `/login`. When the app is already installed (display mode standalone) show "You already have the app" and a link to open it.
3. Login screen: add one small inline text link "Install the app" under the form (no banner, no popup). Reuse the existing install helper from the PWA brick.
4. The iOS "Add to Home Screen" hint must appear only after the user is signed in, never on `/`, `/login`, `/otp` or `/install` (the install page already explains it). If the earlier PWA tweak for this is not done, do it here.
5. Keep the service worker rules from Brick U3 (never cache `/api`).

## Part 4: Lead capture (backend, public)

1. Migration: table `lead`: `id` BIGINT UNSIGNED PK, `public_id` CHAR(36) unique, `name` VARCHAR(120), `phone` VARCHAR(20) (E.164, Indian rules, use the existing normaliser), `beds_count` INT UNSIGNED null (1 to 100000), `message` VARCHAR(500) null, `source` VARCHAR(40) default 'site', `consent_at` DATETIME(3) (UTC, required), `ip_hash` CHAR(64) null (SHA-256 of IP plus a server side secret salt from env `LEAD_IP_SALT`, never the raw IP), `user_agent` VARCHAR(255) null, `status` ENUM('new','contacted','closed') default 'new', `created_at`, `updated_at`. This table is not scoped to an owner account (leads are prospects), so it is not exposed through any authenticated route.
2. `POST /api/v1/leads` (public, no auth): body `{name, phone, beds_count?, message?, consent: true, website?}`. Strict field map, rejects unknown fields. `website` is a honeypot field: when filled, return the same success response and store nothing. `consent` must be exactly `true`. Response `{received: true}` with 201 for new, and the same body for a duplicate (same phone in the last 24 hours updates nothing and creates nothing, so the endpoint cannot be used to learn which numbers already exist). Never return the lead id.
3. Abuse protection: its own rate limiter (per IP, for example 5 per hour) and a per phone limit (3 per day), both returning 429 `{error}` with `Retry-After`. Request body size limit 2 KB for this route. Trim and length limit every field, strip control characters, store no HTML.
4. CORS: allow only the site origins from the existing `CORS_ORIGINS` list plus `SITE_ORIGINS` (new env, comma separated, for example `https://crawlup.in,https://www.crawlup.in`) for this route.
5. Notification: when `LEAD_NOTIFY_EMAIL` and SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) are set, send a plain text email with name, masked phone (last 4 digits visible), beds count and message, after the response is sent, best effort, failure logged without personal data. When not configured skip silently. Use `nodemailer`. Never put secrets in logs.
6. A CLI `npm run leads` lists leads (id as public id, name, phone, beds, status, time in IST) and `npm run leads -- --status contacted <public_id>` updates the status. It reuses the interactive safety style of the other CLI tools (requires `ALLOW_CREATE_OWNER=true`-style guard named `ALLOW_LEADS_CLI=true`, prints a warning that output contains personal data).
7. Audit and Sentry: leads are not account scoped so no audit row. Errors are reported to Sentry only as 5xx, with no body and no phone number.
8. Add the new env variables to `.env.example` and the deploy doc.

## Part 5: Site form behaviour

1. The contact band form (name, mobile, number of beds, optional message, consent checkbox with a link to the Privacy Policy, hidden honeypot field) submits with `fetch` to `apiUrl/api/v1/leads`. States: idle, sending (button disabled, spinner), success (thank you message, form cleared), validation errors inline per field, rate limited message, network error with retry. Client side validation mirrors the server (Indian mobile, beds number).
2. With JavaScript off, the form falls back to showing the support email.
3. Do not store or log form values in the browser.

## Part 6: Hosting files and deployment

1. `site/.htaccess`: force HTTPS, redirect `www` to the root domain, serve `404.html` for missing pages, long cache (one year, immutable) for fingerprinted or versioned assets and fonts, short cache for HTML, gzip or brotli where available, and security headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (disable camera, microphone, geolocation), `X-Frame-Options: SAMEORIGIN`, and a Content Security Policy that allows only self hosted scripts, styles and fonts plus a `connect-src` for the API origin. Do not enable HSTS in the file, document how and when to enable it after HTTPS is confirmed.
2. `scripts/package-site.sh` builds a zip `release/site-<timestamp>.zip` (no git, no `.env`, no source maps, no design reference files) in the same style as `package-release.sh`, and prints the file list and size.
3. Extend `docs/DEPLOY_MILESWEB.md` with: the three domain layout, creating the `crawlup.in` document root and uploading the site zip, DNS records to check, AutoSSL for all three hostnames, setting `SITE_ORIGINS` and `CORS_ORIGINS` on the API, `LEAD_IP_SALT` and SMTP variables, and a smoke test list (home page loads on mobile, carousels swipe, login link opens the app, install page works, lead form creates a lead, rate limit returns 429, legal pages load).

## Part 7: Tests and verification (stop after this and report)

1. Backend tests (extend the suite, `_test` database guard): lead create success, duplicate phone within 24 hours returns the same body and creates one row, honeypot stores nothing, invalid phone, missing consent, unknown field, oversized body, per IP and per phone rate limits, CORS for allowed and disallowed origins, response never contains an id, `ip_hash` is not the raw IP, CLI refuses without its guard. `npm test` passes twice, also on Node 22.
2. Site checks in headless Chrome (as in earlier bricks), at 320, 375, 768, 1024, 1366 and 1440 widths: no horizontal page scroll, the three carousels scroll and their dots update, the mobile menu opens and closes, reveal animations leave all content visible, with `prefers-reduced-motion` emulated nothing animates, with JavaScript disabled content is readable. If no browser is available say NOT TESTED and list what you checked in code.
3. A link checker script over `site/`: every internal link and anchor resolves, every image exists, every page has one `h1`, title and description.
4. Lighthouse or an equivalent check if available (performance, accessibility, SEO, best practices). Otherwise say NOT RUN.
5. owner-web: build passes on Node 20 and 22, `/install` renders at 320px to desktop, the install button only appears after the browser event (synthetic event is fine for the test), iOS hint rule verified.
6. Dash scan passes for `site/`, `backend/`, `owner-web/src`, `scripts/`, `docs/`, tests and migrations. Confirm no PAN, bank account, personal phone or personal email string appears anywhere in `site/` or the repo docs (search for the digits and addresses from the certificates only if I paste them, otherwise search for patterns: a 10 character PAN pattern, 12 to 18 digit account numbers, and `gmail.com`).
7. Report PASS, FAIL or NOT TESTED for each item with how you tested it. Do not claim the site looks correct, Nage will compare it with the design files.

Then print files created or changed, deferred items, and "Open questions" (include the jurisdiction value, the lawyer review of the legal pages, who answers the support email, SMTP provider choice).

## Out of scope

Blog or CMS, analytics scripts and cookie banners (no tracking in this brick), signup, payments or billing, the WhatsApp integration, the admin UI for leads, any new product screens.
