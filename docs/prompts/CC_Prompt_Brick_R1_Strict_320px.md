# Brick R1: Strict 320px (no compromise) audit, fix and permanent guard for owner-web

Rule from the owner: the smallest supported screen is 320px wide and everything must work there with no compromise. Not just "no horizontal scroll": nothing clipped, nothing overlapping, nothing too small to tap, every state readable. Every screen, every state, every flow. The 375px width is NOT a target, it is only one of the widths used in the sweep. Frontend only (owner-web), no backend changes except a development stress seed.

## Rules for this whole brick

1. Audit before edit. Complete Step 0 and print its report before changing any file.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, docs, UI copy.
4. Do not redesign. The approved look is in `docs/ui-reference/` (mobile screens were designed at 320px). Fix layout bugs, do not change colors, fonts or structure unless a screen cannot fit at 320px, in which case use the smallest change that works and list it.
5. Existing behaviour on wider screens (tablet rail, desktop sidebar and grids) must not regress. All existing backend and frontend checks must still pass.
6. Never print secret values. Development database only for the stress seed, run `scripts/backup.sh` first, keep the seed behind the production guard.
7. If something cannot be done at 320px without a trade off, stop and list it under "Open questions" instead of guessing.

## Step 0: Audit (read only)

Report in 25 lines or fewer:

1. Every CSS rule that sets a minimum width, fixed width, fixed height, `overflow: hidden`, `white-space: nowrap`, `text-overflow`, negative margins, absolute positioning, `100vw` or `100vh`, in `base.css` and any component styles (list the risky ones with file and line).
2. The current breakpoint structure and what happens below 768px.
3. The routes list (`routes.jsx`) and every distinct screen state: loading, empty, error, long data, overlays (property switcher sheet, More sheet, user menu, install and update banners, offline notice, onboarding, account picker in OTP).
4. Whether an automated width check already exists from earlier bricks and where.
5. The viewport meta tag, and how the app behaves with browser text zoom at 200% (WCAG reflow, equal to a 160px wide layout at 100%, report what is realistic).

## Part 1: Stress data (development only)

1. Create `npm run seed:stress` (backend, development only, refuses in production, idempotent). It creates a separate owner account "Stress Test Owner" (phone `+910000000099`, listed in the demo phones allowed outside production) with data designed to break layouts:
   - A property named "Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station" and one with a single very long word name.
   - Floors labelled "Ground floor" and "Floor 12", a room named "Room 1204 A Block Deluxe", 4 sharing with 4 beds, a room with 20 beds, a flat "Flat 301" with BHK "3BHK", area 100000 sq ft and the longest furnishing label, a meter group with a long name.
   - Amounts up to ₹1,23,45,678.50 equivalents in paise (stay inside integer limits), one tenant named "Venkata Satyanarayana Murthy Chittibabu" (long name, no spaces breaking), a name in Telugu script, and a name with 60 characters.
   - Empty property (no rooms) and a property with only flats and one with only beds, so every empty state can be reached.
2. Document in `docs/` how to log in as that owner. It must never run against the production database.

## Part 2: Automated 320px guard (permanent)

Create `owner-web/scripts/check-320.mjs` and the npm script `npm run check:320` (headless Chrome, same approach as earlier browser checks, dev server plus backend must be running, it logs in with the stress owner using the dev OTP). It must be deterministic and print a clear table. It visits every route, opens every overlay listed in Step 0, and for each (route, state) at these viewports: 320x568 (smallest phone, short height), 320x720, 375x667, 390x844, 768x1024:

1. No page level horizontal scroll: `document.documentElement.scrollWidth <= innerWidth`.
2. No element extends beyond the viewport on the right or left, except elements inside a container that is deliberately scrollable (carousel, chip row, table wrapper) which is allowed only when marked with `data-scroll-x` (add that attribute to every intentional case and report the list).
3. No clipped text: for every element with text, `scrollWidth > clientWidth` while its computed `overflow-x` is hidden or clip, and `text-overflow` is not `ellipsis` on purpose, is a failure. Truncation with ellipsis is allowed only for names and must have a `title` or an accessible full text.
4. No overlap: bounding boxes of sibling interactive elements and of text blocks must not intersect (ignore intentional stacking marked `data-overlap-ok`).
5. Tap targets: every `button`, `a`, `input`, `select`, `[role=button]` has a hit area of at least 44 by 44 CSS pixels (width at least 44 for icon buttons, small inline text links need a padded hit area of at least 44 tall). Report each offender with a selector.
6. Fixed or sticky elements (bottom nav, banners, sheets) never cover the last interactive element of the page: scroll to the bottom and confirm the last button is fully visible above the bottom nav and the on screen safe area.
7. Text size: no text below 11px, body text 14px or more, form inputs 16px or more (prevents iOS zoom on focus).
8. Forms: focus each input and confirm the field and its label stay visible and nothing shifts sideways. Open `select` controls.
9. Language: run the same checks with the Telugu name data visible (line height must not clip glyphs).
10. 200 percent zoom check: emulate a 640px wide viewport with device scale factor 1 and text scale 2 (or an equivalent 160px wide emulation if realistic) and report only blocking problems, content must remain reachable by vertical scroll.
11. The script exits with a non zero code if any check fails and writes a short report to `owner-web/check-320-report.txt` (not committed, add to ignore rules) and screenshots to a git ignored folder.

## Part 3: Fix everything the guard finds

1. Run the guard, list every failure grouped by screen, then fix at the root cause (shared components and `base.css` first, then screens). Typical fixes to expect: `min-width: 0` on flex and grid children, `flex-wrap`, `overflow-wrap: anywhere` for long names, `minmax(0, 1fr)` in grids, replacing fixed widths with `max-width: 100%`, stacking rows into columns at narrow widths, larger hit areas with padding instead of bigger visuals, shortening labels with CSS only where truncation is acceptable.
2. Specific screens that must be checked by hand in the report, with a one line result each at 320x568: Splash (3 onboarding steps), Login (phone, password toggle, account picker), OTP (six boxes, resend text, account picker), Dashboard (PG only, flats only, mixed with two stacked donuts, empty property form), Rooms (bed room cards with 4 and 20 beds, flat card with long labels, mixed list, floor tabs overflow with 12 floors, summary tiles, legend), Add room and Add flat (segmented control, chips, steppers, selects, BHK Other input, preview card), Rent, Tenants list and Tenant detail, Reports and Activity (charts, chips, tables turned into cards), More sheet, property switcher sheet, user menu, install page, update banner, offline notice, iOS hint, error screen, 404.
3. Charts (hand written SVG): axis labels must not overlap or clip at 320px (reduce label count or rotate), legends wrap.
4. The viewport meta must allow zoom (do not set `user-scalable=no` or `maximum-scale=1`).
5. Anything that cannot fit even after the fix (for example 12 floor tabs) becomes an intentional horizontal scroll area marked `data-scroll-x` with visible edge fade or arrow, and is listed in the report.
6. Below 320px (for example 280px foldable front screens): the layout may scroll horizontally but must not overlap or hide primary buttons. State what you verified.

## Part 4: Make the rule permanent

1. Add a "Layout rules" section to `owner-web/README.md` and `PROJECT_BRIEFING.md`: 320px is the minimum, every new screen must pass `npm run check:320`, intentional scroll areas use `data-scroll-x`.
2. Add the check to the standing definition of done for later bricks (T2 and all new UI): "run `npm run check:320` and report the result".
3. If a `site/` folder exists (company site) or is added later, give it the same script (`site/scripts/check-320.mjs` or a shared one) so the public pages are held to the same rule.

## Verification (stop after this and report)

1. `npm run check:320` output summary: number of routes and states checked, viewports, failures before the fixes and after (must be zero after), and the list of `data-scroll-x` areas.
2. `npm run build` passes on Node 20 and 22. Existing browser checks from Briefs U2 and T0 still pass at 768, 1024 and 1366 (re-run them).
3. Dash scan passes for `owner-web/src`, `backend/`, `scripts/` and `docs/`.
4. Prove the guard can fail: temporarily add a fixed width of 340px to one component, confirm the guard fails with a clear message, then remove it.
5. Report PASS, FAIL or NOT TESTED for each item with how you tested it. Do not claim the UI looks correct, Nage will check 320px by eye.

Then print files created or changed, the list of fixes by screen, deferred items, and "Open questions".

## Out of scope

Redesigns, new screens, backend features (only the stress seed), the Flutter app, desktop layout changes beyond fixing regressions.
