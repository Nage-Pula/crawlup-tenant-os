# Brick T0: Dual mode properties (PGs by the bed, apartments by the whole flat)

CrawlUP Rental OS must natively support both PGs and hostels (rent per bed) and residential apartments (rent per whole flat) in the same code base and database. This brick changes the property structure only: database, structure APIs, and the owner-web screens for rooms, flats and occupancy. It runs BEFORE Brick T1. Tenancy, tenants, rent and payments stay in T1 (already updated for this dual mode).

## Rules for this whole brick

1. Audit before edit. Complete Step 0 and print its report (including the exact SQL and API changes you will make) before changing any file. Then apply the changes.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, docs, tests, UI copy. Use commas, periods, colons or parentheses.
4. Money is integer paise. Validate money fields as integers.
5. Run `scripts/backup.sh` before touching the development database. Migrations are idempotent. Use the next free migration number (expected `0007`, check the folder).
6. Tenant isolation first. Every query is scoped by `owner_account_id`, cross account access answers `404`, public ids only in the API.
7. Keep the strict field map style from Brick P0: unknown or immutable fields return `400 field not allowed: <name>`, parent keys can never be changed through PATCH.
8. Existing PG and hostel behaviour must not change. All existing tests must still pass. `npm test` must pass twice in a row.
9. If something is unclear or conflicts with the code, stop and list it under "Open questions" instead of guessing.

## Step 0: Audit (read only)

Report in 20 lines or fewer, then list the exact SQL and API changes you will make:

1. The current `room` and `bed` tables, the strict field maps for rooms and beds, and how `sharing_type`, `capacity`, `autoCreateBeds` and the bed capacity limits (P0b) work today.
2. How `GET /properties/:id/structure` builds its response and where occupancy is computed.
3. Which owner-web screens and components show rooms, beds, occupancy and the words "room" or "bed" (Dashboard, Rooms, AddRoom, SideNav, BottomNav, PageHeader, mock data).
4. How many existing rooms belong to properties of type `residential` (report only, do not convert them).

## Part 1: Database (new migration)

1. `room` table:
   - `rent_basis ENUM('per_bed','per_unit') NOT NULL DEFAULT 'per_bed'`.
   - `bhk VARCHAR(20) NULL` (examples: 1RK, 1BHK, 2BHK, 3BHK).
   - `area_sqft INT UNSIGNED NULL`.
   - `furnishing ENUM('unfurnished','semi_furnished','fully_furnished') NULL`.
   - The database default stays `per_bed`. A column default cannot depend on another table, so the SERVICE picks the default when a room is created without `rent_basis`: `per_unit` when the property type is `residential`, `per_bed` for `pg` and `hostel`.
   - Existing rooms stay `per_bed`. Do not auto convert anything.
2. `bed` table: add `rent_paise BIGINT UNSIGNED NULL` (optional per bed rent override, NULL means use the room rent). Also add `UNIQUE (id, room_id)` so Brick T1 can reference `(bed_id, room_id)` with a composite foreign key.
3. Meaning of existing columns, document it in a comment and in `PROJECT_BRIEFING.md`:
   - `room.base_rent_paise` is the monthly rent per bed for `per_bed` rooms and the monthly rent of the whole flat for `per_unit` rooms.
   - For `per_unit` rooms `capacity` means the maximum number of occupants (1 to 20, default 1), `sharing_type` is stored as `custom` and ignored, and the room has no bed rows.
4. Rent resolution order (used by T1): an explicit tenancy rent, then `bed.rent_paise`, then `room.base_rent_paise`. Add a small pure helper `effectiveBedRentPaise(bed, room)` and unit test it.

## Part 2: Backend API

1. `POST /floors/:floorId/rooms` and `PATCH /rooms/:roomId` strict field maps accept `rent_basis`, `bhk`, `area_sqft`, `furnishing`.
   - Validation: `bhk` is trimmed, 1 to 20 characters from letters, digits, spaces, dot and plus, stored uppercase. `area_sqft` is an integer from 1 to 100000. `furnishing` is the enum.
   - For a `per_bed` room, sending `bhk`, `area_sqft` or `furnishing` returns `400 field not allowed for per_bed rooms: <name>`.
   - For a `per_unit` room: no beds are created (ignore `autoCreateBeds` and `bedLabelStyle`), `sharing_type` is forced to `custom`, `capacity` is the maximum occupants, the response is `{room}` with `beds: []`.
2. Changing `rent_basis` on an existing room: `per_bed` to `per_unit` returns 409 while the room has beds ("remove the beds first"). `per_unit` to `per_bed` is allowed and creates no beds automatically (owner adds beds). Once Brick T1 exists the change is refused with 409 when the room has any tenancy history, write the check so T1 can plug in (a function `roomHasTenancyHistory`, returning false for now).
3. `POST /rooms/:roomId/beds` on a `per_unit` room returns `409 {error: "a flat has no beds"}`.
4. `POST` and `PATCH` for beds accept `rent_paise` (integer or null) only for beds of `per_bed` rooms. Existing bed capacity rules stay.
5. `GET /properties/:id/structure`:
   - Each room carries `rent_basis`, `bhk`, `area_sqft`, `furnishing`, `occupancy_status` (`vacant` for now, T1 will derive `occupied` and `notice` from the open tenancy) and `tenant` (null for now, T1 fills the primary tenant name).
   - Each bed carries `rent_paise` (the override) and `effective_rent_paise`.
   - Add a property level `occupancy` object: `{ beds: {total, occupied, vacant, reserved, percent}, units: {total, occupied, vacant, percent} }`. Beds count only beds of `per_bed` rooms, units count only `per_unit` rooms. Percent is an integer, round half up, and 0 when the total is 0. Do not mix beds and units into one number.
6. Delete rules from earlier bricks apply to flats too. Audit rows (`room.create`, `room.update`) include the new fields in `changes`.
7. Keep every existing response shape working for existing clients (new fields are additions).

## Part 3: owner-web (frontend)

The UI mode is NOT chosen by the login. It follows the data of the selected property (property type and each room's `rent_basis`), because one owner can have a PG and an apartment building at the same time. The property switcher shows a small type badge (PG, Hostel, Apartments).

1. Add `src/lib/terms.js` (single source for wording):
   - A property with only `per_bed` rooms: "Rooms and beds", "Add room".
   - A property with only `per_unit` rooms: "Flats", "Add flat".
   - A property with both: "Rooms and flats", "Add room or flat".
   - Navigation labels in SideNav, BottomNav and PageHeader use it. Empty properties use the property type default (residential means "Flats").
2. Add room or flat form (`AddRoom`):
   - A segmented control "Beds in a room" and "Whole flat". The default follows the property type (residential means whole flat) and can be changed.
   - Beds in a room: unchanged form (name, floor, sharing chips, rent per bed, meter group, bed label style, bed preview).
   - Whole flat: flat number or name, floor, BHK select (1RK, 1BHK, 2BHK, 3BHK, 4BHK, Other with a free text input), area in sq ft, furnishing select, monthly rent for the whole flat (rupees to paise with integer math, as before), maximum occupants (stepper 1 to 20), meter group. Hide sharing chips, bed label style and the bed preview. Show a preview card "Whole flat, one lease" with the entered BHK, area and rent.
   - Server errors shown inline as before.
3. Rooms screen:
   - Per bed rooms keep the current card.
   - Flat card: "Flat 301", a line "2BHK, 1,050 sq ft, Semi furnished", rent "₹18,000 / month", an occupancy chip (Vacant for now, T1 will show Occupied and the tenant name), no bed chips. Same card style and tokens as the bed room cards.
   - Summary tiles follow the content: beds properties show Total beds, Occupied, Vacant. Flats properties show Total flats, Occupied, Vacant. A property with both shows both groups with clear labels.
   - Legend shows only what applies (bed states for beds, Vacant and Occupied for flats).
4. Dashboard occupancy:
   - Real data from the structure `occupancy` object. If the property has only beds, one donut for beds. Only flats, one donut for flats. Both, two compact donuts side by side (mobile: stacked) labelled "Beds" and "Flats". Never add beds and flats together.
   - The Rooms tile reads "Rooms" or "Flats" or "Rooms and flats" from `terms.js`.
   - Sample data tags and mock cards stay as they are.
5. Create property form: property type options are PG, Hostel and Residential apartments (check what exists and keep it). Show the type badge in the switcher and the property list.
6. Use the existing design tokens and the HTML references in `docs/ui-reference/`. No new colors. Keep 320px to desktop layouts working, no horizontal scroll.
7. Do not build tenancy, tenant or rent screens here (Brick T2).

## Part 4: Tests

1. Update existing property and room tests where the response gains new fields.
2. New backend tests (use the `_test` database guard):
   - Create a residential property, create a 2BHK flat (`per_unit`) with bhk, area and furnishing: no beds are created, default `rent_basis` is `per_unit` for a residential property and `per_bed` for a PG, `capacity` is max occupants.
   - `per_bed` room rejects `bhk`, `area_sqft`, `furnishing` with 400. A flat ignores `autoCreateBeds`.
   - Adding a bed to a flat gives 409. Bed `rent_paise` override works only on per_bed rooms, negative or decimal values are 400.
   - `rent_basis` change rules: per_bed to per_unit refused while beds exist, per_unit to per_bed allowed.
   - `effectiveBedRentPaise`: override wins, null falls back to the room rent.
   - Structure endpoint: a property with both PG rooms and flats reports separate `beds` and `units` occupancy with correct integer percentages and no mixing.
   - Mass assignment and tenant isolation for the new fields (account B cannot read or patch account A flats, parent keys still rejected).
   - Audit rows contain the new fields in `changes`.
3. owner-web: write browser checks (headless Chrome, as in earlier bricks) for the flat form, the Rooms screen with a flat card and a mixed property, and the dashboard donuts at 320, 375, 768, 1024, 1366 widths. If no browser is available say NOT TESTED and list what was checked in code.

## Verification (stop after this and report)

1. `npm test` passes twice (print the summary line only), also on Node 22.
2. Migration applied on the dev database twice (idempotent), after a backup. Print the MySQL version.
3. Build passes for `owner-web`. Dash scan passes for `backend/`, `owner-web/src`, `scripts/`, `docs/`, tests and migrations.
4. A live walk with curl on the dev server using temporary data: create a residential property, a 2BHK flat, a PG room with beds, read the structure and print `occupancy`. Delete only the temporary rows you created and say exactly what you deleted.
5. Update `docs/DEPLOY_MILESWEB.md` (new migration) and `PROJECT_BRIEFING.md` (columns, rules, endpoints).
6. Report PASS, FAIL or NOT TESTED for every item with how you tested it. Do not claim the UI looks correct.

Then print files created or changed, deferred items, any bug found, and "Open questions".

## Out of scope

Tenants, tenancies, occupants, rent charges, payments (Brick T1), tenancy screens (Brick T2), bed rent override screens, moving between flats, marketplace listings, area based rent calculation.
