# CC Prompt: Brick U6, manage units and properties, Team (staff), Account settings (BACKEND + OWNER-WEB)

Fresh CC session. AWS work is parked: do not touch deploy files. Builds on T1, T2, S1 (route registry and role matrix), P1.

Standing rules: read each file before editing, no em or en dashes anywhere, no git commands, Node 22, money as integer paise, owner_account_id isolation (404 across accounts), public UUIDs only, mass-assignment guard, audit rows in the same transaction, every new route added to backend/tests/route_registry.js, 320px held with no compromise (text 11px min, body 14px, inputs 16px, tap targets 44px), QUICK guard mode only (320x568 and 390x844) plus --flows, dev DB backup before any migration, all 422 existing tests stay green.

## Audit first (read only, 12 lines, then continue)
What edit, inactive and delete controls exist today for property, building, floor, room and bed (UI and API), how bed status is edited, how staff users are created today (probably only by seed or CLI), the login path for staff, how requireAuth caches user status (60 s) and whether deactivating a user takes effect at once, what /account/me returns and what screens use it, whether a change password screen exists (set-password API), and the nav and More sheet structure.

## 1. Manage units and properties (owner and staff can edit, owner only can delete or deactivate property)
- Each unit card (bed room, whole unit, desk hall) gets a menu: Edit, Mark inactive or Active, Delete. Edit uses the same form as Add with values filled, and respects T0b rules (rent_basis and unit_category cannot change when beds or tenancy history exist: show the API 409 text plainly).
- Delete: show a confirm dialog that says what will be removed. On 409 (tenancy history below) show the reason and offer Mark inactive instead. Inactive units disappear from Assign pickers but stay in history.
- Beds: owner and staff can set a vacant bed to Reserved and back. Occupied and vacant stay automatic (T1 rule): the control must not offer them. Show the 409 text if the API refuses.
- Floors and buildings: rename, add floor, add building, delete with the same 409 handling. If these already exist, only fix gaps.
- Property: rename, edit address fields, Mark inactive (hide from switcher lists but keep history), Delete (owner only, 409 explanation). Inactive properties are listed under a collapsed "Inactive" group in the switcher menu and in Property settings.
- Backend gaps found in the audit may be closed here (list them first): for example PATCH status inactive on every level with the history rules, and consistent 409 messages.

## 2. Team (staff users), owner only
Backend:
- GET /staff, POST /staff { name, phone }, PATCH /staff/:staffId { name?, status: active|inactive }. Phone follows the Indian mobile rules and the unique-per-account key; duplicates return 409. role is always staff. The owner cannot deactivate or edit their own account here. Deactivating a staff user ends their access immediately (invalidate the status cache) and existing tokens stop working on the next request.
- Audit actions staff.create, staff.update, staff.deactivate (no phone in clear beyond the last 4 digits in the summary).
- Staff sign in with the normal phone login (OTP in dev, password after they set one). No invitation SMS or email in this brick.
Owner-web: a Team screen (owner only, in nav and More sheet): list with name, phone, status, added date; Add staff; Deactivate and Reactivate with a confirm. Plain copy that says what staff can and cannot do: staff can add tenants, assign, record payments, approve or reject UTR claims and edit units; staff cannot reverse payments, change rent, end tenancy, archive tenants, see Activity, change settings or manage the team. Read this list from one constants file shared with the role matrix test so the copy cannot drift.
- Out of scope, say so in the report: staff limited to chosen properties (later brick), temporary passwords, invite messages.

## 3. Account screen (all signed-in users)
- Profile: name, phone (read only), role, account name.
- Owner only: default UPI ID and payee name (use the existing /account/me, same VPA pattern and length rules as the wizard, with a short explanation that properties can override it).
- Change or set password (existing set-password API: current password required when one exists, show the lockout and error messages plainly).
- Install app section (reuse the existing logic, no popups), Log out (clear local state and the cached property choice), support email, app version.
- Staff see the same screen without the owner-only parts.

## Tests
Backend: staff create, update, deactivate with isolation (second owner 404), duplicate phone 409, self deactivate refused, deactivated staff token returns 401 on the next call, staff cannot call any /staff route (403), role matrix and route registry updated, audit rows with the phone masked, delete and inactive rules per level with and without tenancy history, bed reserve toggle rules. Owner-web: guard states for each new screen and dialog in owner and staff mode, and --flows: edit a unit, mark inactive then active, delete with history (409 message), reserve and unreserve a bed, add staff, sign in as staff and see the limited nav, deactivate staff, change password.

## Verify and report (short)
npm test twice on Node 22 with counts, migration if any (applied twice, second a no-op, after backup), curl walk with temporary rows removed and dev counts restored, guard results, files changed, API gaps closed, deviations and why, open questions. Stop. Do not start Reports, SMS, WhatsApp or the tenant app.
