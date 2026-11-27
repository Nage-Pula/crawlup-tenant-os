# rental-saas: Product and Technical Briefing

Generated 2026-11-22 from a read-only investigation of the codebase. File references are relative to the repo root.

---

# 1. Product understanding

**Purpose.** A multi-tenant SaaS for PG (paying guest), hostel and residential rental management. A property owner models their properties, buildings, floors, rooms and beds, and (planned) rents beds to tenants and collects rent. The README says: "Multi-tenant PG (paying guest) and rental property management SaaS" ([README.md](README.md)).

**Vision stated in the repo**
- Three clients are planned over one REST API, and no client may touch MySQL directly ([README.md](README.md), [backend/README.md](backend/README.md)):
  - Host (owner) app and tenant app, built in Flutter in "Bricks 9 to 13" ([mobile/README.md](mobile/README.md)).
  - Public marketplace web, built in Next.js in "Brick 15" ([web/README.md](web/README.md)).
- The work is organised as numbered "Bricks", with prompt files and an "API contract" meant to live in [docs/](docs/). That folder only holds a one-line README, so the contract does not exist yet.
- The target market is India: +91 phone normalisation, amounts in paise, INR formatting, IST display, 6-digit pincodes, UPI columns, and a Hyderabad seed.

**Roles** (`user.role` enum in [0001_init.sql:26](database/migrations/0001_init.sql#L26))
- `owner`: runs an owner_account.
- `staff`: works for an owner.
- `tenant`: the renter. Tenants log in by OTP only and have no password ([0001_init.sql:1-5](database/migrations/0001_init.sql#L1-L5)).
- The word "tenant" means two things here: a customer account (owner_account, "multi-tenant") and a renter (the user role). Watch for this when naming things.

**Flows that work today**
1. Phone → request OTP → verify OTP → JWT. Optionally set a password, then log in by phone and password.
2. The owner or staff user creates a property (a default "Main Building" is auto-created) → adds floors → adds rooms (beds are auto-generated A, B, C… or 1, 2, 3…) → optionally creates meter groups and assigns rooms to them.
3. Fetch the whole property tree in one call.

**Missing from the flow.** There is no signup (see §10), no tenancy or booking, no rent or payments, and no marketplace listing.

---

# 2. Product structure and feature status

Only the backend has code. Web, mobile and docs are one-line README placeholders.

| Module | What it does | Status | Evidence |
|---|---|---|---|
| Auth: OTP login | Request and verify a 6-digit OTP, issue JWT | **Partial.** No SMS or email delivery. The code is returned in the response only when NODE_ENV is "development" | [auth.service.js:75-84](backend/src/modules/auth/auth.service.js#L75-L84) |
| Auth: password login and set-password | Owner and staff only | Complete. No reset or forgot-password flow | [auth.service.js:117-156](backend/src/modules/auth/auth.service.js#L117-L156) |
| Account | `GET /account/me` only | **Stub.** The file comment says "Scaffold endpoint… added in later bricks" | [account.routes.js:3-4](backend/src/modules/account/account.routes.js#L3-L4) |
| Properties, buildings, floors, rooms, beds CRUD | Full CRUD | Complete with bugs (see §9) | [properties.routes.js](backend/src/modules/properties/properties.routes.js) |
| Property structure tree | Nested property → buildings → floors → rooms → beds | Complete | [properties.service.js:510-544](backend/src/modules/properties/properties.service.js#L510-L544) |
| Meter groups | CRUD and room assignment | **Data model only.** There are no meter readings, billing or split calculation | [0003_property_structure.sql:66-83](database/migrations/0003_property_structure.sql#L66-L83) |
| Tenancy, bed assignment, rent, payments, UPI | None | **Not started.** The schema hints at it: `owner_account.default_upi_vpa`, `payee_name`, `trial_ends_at`, `bed.status` occupied and reserved, and a comment saying "From Brick 3 onward… driven by tenancy assignment" | [0001_init.sql:13-15](database/migrations/0001_init.sql#L13-L15), [0003_property_structure.sql:1-3](database/migrations/0003_property_structure.sql#L1-L3) |
| Marketplace | None | **Not started.** Property lat/long, description, amenities and area/city fields look like groundwork | [0003_property_structure.sql:11-20](database/migrations/0003_property_structure.sql#L11-L20) |
| Flutter apps, Next.js web | None | Placeholders only | [mobile/README.md](mobile/README.md), [web/README.md](web/README.md) |

**Role-based access**
- All `/api/v1` property routes require a JWT with role `owner` or `staff` ([properties.routes.js:10](backend/src/modules/properties/properties.routes.js#L10)).
- `owner` and `staff` have identical rights. Staff can delete properties and set passwords.
- Tenants can only call `/auth/me` and `/account/me`.
- There is no UI, so there is no navigation to describe.

---

# 3. Tech stack

- **Runtime:** Node.js. The machine runs v24.7.0, and `engines` is not pinned in [backend/package.json](backend/package.json).
- **Language and module system:** plain JavaScript, CommonJS, `'use strict'`. There is no TypeScript.
- **Dependencies (installed versions, from node_modules):**

| Package | Installed version |
|---|---|
| express | 4.22.2 |
| mysql2 | 3.23.3 (raw driver, no ORM) |
| jsonwebtoken | 9.0.3 |
| bcryptjs | 3.0.3 |
| helmet | 7.2.0 |
| cors | 2.8.6 |
| morgan | 1.11.0 |
| dotenv | 16.6.1 |
| nodemon | 3.1.14 (dev) |

- **Package manager:** npm, with [package-lock.json](backend/package-lock.json).
- **Scripts** ([package.json](backend/package.json)): `dev` (nodemon), `start`, `migrate`, `seed`. There is no `test` or `lint` script.
- **Config:** [.env.example](backend/.env.example) lists NODE_ENV, PORT, TZ, DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, JWT_SECRET, JWT_EXPIRES_IN and OTP_EXP_MINUTES. [config/env.js](backend/src/config/env.js) loads them.
- **Database:**
  - MySQL. The server runs from `/usr/local/mysql`, and its version is **unknown**.
  - The CLI client is Homebrew 9.4.0.
  - Migrations use the JSON column type (5.7+).
- **Deployment, CI/CD, Docker:** none (no Dockerfile, no `.github`, no Procfile). Not a git repository. There is no environment separation beyond NODE_ENV.

---

# 4. Folder and architecture

```
rental-saas/
├─ README.md                       root overview + quick start
├─ backend/
│  ├─ .env / .env.example / .gitignore
│  └─ src/
│     ├─ server.js                 entry: app.listen(PORT)
│     ├─ app.js                    express wiring, health routes, router mounting
│     ├─ config/env.js             dotenv, required-var check, typed config
│     ├─ db/                       pool.js, scopedRepo.js (tenant-scoped CRUD factory),
│     │                            migrate.js, seed.js (standalone CLI scripts)
│     ├─ middleware/               requireAuth, requireRole, tenantScope, error (404 + handler)
│     ├─ utils/                    phone, hash (bcrypt), ids (uuid), money, datetime
│     └─ modules/
│        ├─ auth/                  routes → controller → service (+ otp.service, token.service, errors)
│        ├─ account/               account.routes.js only (stub)
│        └─ properties/            routes → controller → service → repo (+ validate, errors)
├─ database/
│  ├─ migrations/                  0001_init to 0008_property_types_config (.sql)
│  ├─ seeds/                       seed_demo, seed_auth_demo, seed_property_demo (.sql)
│  └─ backups/                     timestamped mysqldump files (3 present)
├─ scripts/backup.sh               mysqldump wrapper, reads backend/.env
├─ docs/ mobile/ web/              README placeholders only
```

**Pattern.**
- A monorepo with a layered, modular monolith: routes → controller → service → repo.
- Tenant isolation is row-level. Every table carries `owner_account_id`, and [scopedRepo.js](backend/src/db/scopedRepo.js) forces `owner_account_id = ?` on its reads, updates and deletes.
- Internal ids are BIGINT. Public ids are UUIDs, and only UUIDs are exposed through the API.

**Request pipeline** ([app.js:18-44](backend/src/app.js#L18-L44))
- `helmet()`, `cors()` (fully open), `express.json()`, and `morgan('dev')` in development only.
- Then `/health`, `/health/db`, the three routers, `notFound`, and `errorHandler`.

**Auth flow**
- [requireAuth.js](backend/src/middleware/requireAuth.js) parses `Authorization: Bearer <jwt>`.
- It verifies the token and populates `req.context = {ownerAccountId, ownerAccountPublicId, userId, userPublicId, role}`.
- [requireRole.js](backend/src/middleware/requireRole.js) checks the role.
- Controllers pass `req.context.ownerAccountId` into the services.
- [tenantScope.js](backend/src/middleware/tenantScope.js) is used only on `/account/me`.

---

# 5. API endpoints

Base URL: `http://localhost:4000`.

- **Error shape:** `{ "error": "<message>" }`. A 409 on multiple accounts also includes `accounts: [...]`.
- **Property handlers:** the controller is [properties.controller.js](backend/src/modules/properties/properties.controller.js) and the logic is in [properties.service.js](backend/src/modules/properties/properties.service.js).
- **ID parameters:** the `:xxxId` params are public UUIDs.

### System ([app.js](backend/src/app.js))

| Method | Route | Purpose | Auth | Response |
|---|---|---|---|---|
| GET | `/health` | Liveness | No | `{status:"ok", time}` (L26) |
| GET | `/health/db` | DB ping | No | `{db:true}` or 500 `{db:false}` (L30) |

### Auth ([auth.routes.js](backend/src/modules/auth/auth.routes.js))

| Method | Route | Purpose | Auth | Body | Response | Line |
|---|---|---|---|---|---|---|
| POST | `/api/v1/auth/request-otp` | Send OTP | No | `{phone}` | `{requested:true, expiresInSeconds, devCode?}`. 400 on bad phone, 429 on rate limit | [L10](backend/src/modules/auth/auth.routes.js#L10) |
| POST | `/api/v1/auth/verify-otp` | Verify OTP and log in | No | `{phone, code, ownerAccountPublicId?}` | `{token, user:{public_id,name,role}, account:{public_id,name}}`. 401 or 409 | [L11](backend/src/modules/auth/auth.routes.js#L11) |
| POST | `/api/v1/auth/login-password` | Password login (owner or staff) | No | `{phone, password, ownerAccountPublicId?}` | Same as verify-otp. 401 or 409 | [L12](backend/src/modules/auth/auth.routes.js#L12) |
| POST | `/api/v1/auth/set-password` | Set own password | JWT owner or staff | `{password}` (min 8 chars) | `{updated:true}` | [L13](backend/src/modules/auth/auth.routes.js#L13) |
| GET | `/api/v1/auth/me` | Current user and account | JWT any role | none | `{user:{public_id,name,role,phone}, account:{public_id,name,plan,status}}` | [L14](backend/src/modules/auth/auth.routes.js#L14) |

### Account ([account.routes.js:13](backend/src/modules/account/account.routes.js#L13))

| Method | Route | Purpose | Auth | Response |
|---|---|---|---|---|
| GET | `/api/v1/account/me` | Account summary. The owner also gets `default_upi_vpa` and `payee_name` (null when unset) | JWT any role | `{account:{public_id,name,plan,status[,default_upi_vpa,payee_name]}\|null}` |
| PATCH | `/api/v1/account/me` | Set the default UPI VPA and payee name (`null` or empty clears). **Owner only**, 403 for staff and tenants; other fields are 400. Audited as `account.update`, VPA redacted | JWT owner | `{account:{...}}` |
| GET | `/api/v1/activity` | Audit trail, newest first. Query: `limit` (max 100), `before` (cursor), `entity_type`, `action`, `from`, `to`, and `property_id=<uuid>` (only rows about that property and what is inside it, including deleted things; a malformed, repeated, empty or foreign id is `404 {error:"property not found"}`). **Owner only** | JWT owner | `{items[{public_id,action,entity_type,entity_public_id,summary,actor,created_at}], next_cursor}` |

This duplicates part of `/auth/me`.

### Properties and structure ([properties.routes.js](backend/src/modules/properties/properties.routes.js))

All of these need a JWT with role owner or staff.

| Method | Route | Purpose | Body | Response | Line |
|---|---|---|---|---|---|
| POST | `/properties` | Create property and a default building (**owner only**, staff get 403) | `name*`, type* (pg\|residential\|hostel\|independent_house\|commercial\|mixed_use\|coworking), config (optional property_config fields, owner only), gender_policy, address_line, area, city, state, pincode (6 digits), latitude, longitude, description, amenities[string], status | 201 `{property, default_building}` | [L12](backend/src/modules/properties/properties.routes.js#L12) |
| GET | `/properties` | List | none | `{properties[]}` (no pagination) | [L13](backend/src/modules/properties/properties.routes.js#L13) |
| GET | `/properties/:propertyId/structure` | Full nested tree | none | `{property, buildings[{floors[{rooms[{beds[]}]}]}], meter_groups[], occupancy}`. Each room adds `rent_basis`, `bhk`, `area_sqft`, `furnishing`, `occupancy_status` (always `vacant` until Brick T1), `tenant` (null until T1); each bed adds `rent_paise` and `effective_rent_paise`; `occupancy` is `{beds:{total,occupied,vacant,reserved,percent}, units:{total,occupied,vacant,percent}}` (beds only in per_bed rooms, units only for flats, integer percent rounded half up) | [L14](backend/src/modules/properties/properties.routes.js#L14) |
| GET | `/properties/:propertyId/config` | Per property settings (owner and staff) | none | `{config, allowed_units[]}` | [routes](backend/src/modules/properties/properties.routes.js) |
| PATCH | `/properties/:propertyId/config` | Change settings, **owner only** (403 for staff). Never touches units or tenancies | unit_label, unit_label_plural, upi_vpa, upi_payee_name, gst_enabled, gst_rate_bps, escalation_enabled, escalation_pct_bps, escalation_cycle_months, proration_enabled | `{config, allowed_units[]}` | [routes](backend/src/modules/properties/properties.routes.js) |
| GET | `/dashboard` | Occupancy groups for one property or all (`property_id=<uuid>\|all`, default all; a foreign or malformed id is 404) | none | `{property_id, occupancy{beds?,flats?,shops_offices?,desks?}, by_property[] (scope all only)}` | [routes](backend/src/modules/properties/properties.routes.js) |
| GET | `/properties/:propertyId` | Get | none | `{property}` | [L15](backend/src/modules/properties/properties.routes.js#L15) |
| PATCH | `/properties/:propertyId` | Update | any property fields | `{property}` | [L16](backend/src/modules/properties/properties.routes.js#L16) |
| DELETE | `/properties/:propertyId` | Delete (cascades) | none | `{deleted:true}` | [L17](backend/src/modules/properties/properties.routes.js#L17) |
| POST | `/properties/:propertyId/buildings` | Add building | `name*` | 201 `{building}` | [L18](backend/src/modules/properties/properties.routes.js#L18) |
| GET | `/properties/:propertyId/buildings` | List buildings | none | `{buildings[]}` | [L19](backend/src/modules/properties/properties.routes.js#L19) |
| POST | `/properties/:propertyId/meter-groups` | Add meter group | `name*`, meter_number, split_method (equal\|occupancy_weighted\|sub_meter) | 201 `{meter_group}` | [L20](backend/src/modules/properties/properties.routes.js#L20) |
| GET | `/properties/:propertyId/meter-groups` | List | none | `{meter_groups[]}` | [L21](backend/src/modules/properties/properties.routes.js#L21) |
| PATCH | `/buildings/:buildingId` | Update | name | `{building}` | [L23](backend/src/modules/properties/properties.routes.js#L23) |
| DELETE | `/buildings/:buildingId` | Delete (cannot delete the last one) | none | `{deleted:true}` | [L24](backend/src/modules/properties/properties.routes.js#L24) |
| POST | `/buildings/:buildingId/floors` | Add floor | `label*`, sort_order | 201 `{floor}` | [L25](backend/src/modules/properties/properties.routes.js#L25) |
| GET | `/buildings/:buildingId/floors` | List | none | `{floors[]}` | [L26](backend/src/modules/properties/properties.routes.js#L26) |
| PATCH | `/floors/:floorId` | Update | label, sort_order | `{floor}` | [L28](backend/src/modules/properties/properties.routes.js#L28) |
| DELETE | `/floors/:floorId` | Delete | none | `{deleted:true}` | [L29](backend/src/modules/properties/properties.routes.js#L29) |
| POST | `/floors/:floorId/rooms` | Add a room (beds are auto-created) or a whole flat | `name*`, `base_rent_paise*` (int ≥0), `unit_category` (room\|flat\|shop\|office\|house\|cabin) and `rent_basis` (per_bed\|per_flat\|per_shop\|per_office\|per_house\|per_desk\|per_sqft): both optional, the property type fills in its main kind and the pair must be allowed for the type (400 otherwise, see the type table in DEPLOY_MILESWEB.md), meter_group_id, status, gst_override (true\|false\|null), gst_rate_bps_override (1 to 2800). Bed based (per_bed, per_desk): sharing_type* (per_bed only), capacity* (1 to 100), bedLabelStyle (alpha\|numeric), autoCreateBeds (default true). Whole unit (every other basis): capacity (max occupants 1 to 20, default 1), bhk, area_sqft (required above 0 for per_sqft), furnishing (unfurnished\|semi_furnished\|fully_furnished\|bare_shell\|warm_shell); no beds are created, sharing_type is stored `custom`. `bhk`, `area_sqft`, `furnishing` on a bed based unit return 400. Every room response adds `unit_category`, `monthly_rent_paise` (per_sqft: rate times area) and `gst {enabled, rate_bps, source}` | 201 `{room, beds[]}` | [L30](backend/src/modules/properties/properties.routes.js#L30) |
| GET | `/floors/:floorId/rooms` | List | none | `{rooms[]}` | [L31](backend/src/modules/properties/properties.routes.js#L31) |
| PATCH | `/meter-groups/:meterGroupId` | Update | name, meter_number, split_method | `{meter_group}` | [L33](backend/src/modules/properties/properties.routes.js#L33) |
| DELETE | `/meter-groups/:meterGroupId` | Delete (rooms get meter_group_id = NULL) | none | `{deleted:true}` | [L34](backend/src/modules/properties/properties.routes.js#L34) |
| GET | `/rooms/:roomId` | Room with beds | none | `{room, beds[]}` | [L36](backend/src/modules/properties/properties.routes.js#L36) |
| PATCH | `/rooms/:roomId` | Update | name, sharing_type, capacity, base_rent_paise, status, meter_group_id (or null), unit_category, rent_basis, bhk, area_sqft, furnishing (null clears), gst_override, gst_rate_bps_override. The pair is checked against the property type when either is sent. Bed based to whole unit is 409 while beds exist; whole unit to bed based clears bhk, area and furnishing; both are 409 once tenancy history exists (hook for Brick T1) | `{room}` | [L37](backend/src/modules/properties/properties.routes.js#L37) |
| DELETE | `/rooms/:roomId` | Delete (cascades beds) | none | `{deleted:true}` | [L38](backend/src/modules/properties/properties.routes.js#L38) |
| POST | `/rooms/:roomId/beds` | Add bed (409 `a flat has no beds` on a flat) | `label*`, status (vacant\|occupied\|reserved), rent_paise (int ≥0 or null, own rent for this bed) | 201 `{bed}` | [L39](backend/src/modules/properties/properties.routes.js#L39) |
| GET | `/rooms/:roomId/beds` | List | none | `{beds[]}` | [L40](backend/src/modules/properties/properties.routes.js#L40) |
| PATCH | `/beds/:bedId` | Update | label, status, rent_paise (int ≥0 or null) | `{bed}` | [L42](backend/src/modules/properties/properties.routes.js#L42) |
| DELETE | `/beds/:bedId` | Delete | none | `{deleted:true}` | [L43](backend/src/modules/properties/properties.routes.js#L43) |

**Inconsistencies and oddities**
- Response envelopes vary: create-property returns `{property, default_building}`, while the other creates return `{<entity>}`. `GET /rooms/:id` returns `{room, beds}`, but `PATCH /rooms/:id` returns only `{room}`.
- Property routers are mounted at `/api/v1` with no prefix ([app.js:41](backend/src/app.js#L41)). Any future module with a conflicting path such as `/rooms` will collide.
- `/account/me` and `/auth/me` overlap.
- No list endpoint has pagination or filtering.
- There is no API versioning policy and no OpenAPI spec.
- There are no endpoints for creating accounts, users, tenants or staff, and none for deleting or changing a user.

---

# 6. Database

- **Engine and access:** MySQL, InnoDB, utf8mb4_unicode_ci, with the mysql2 driver and hand-written SQL. There is no ORM.
- **Migrations:** [migrate.js](backend/src/db/migrate.js) runs `database/migrations/*.sql` in filename order and tracks them in `_migrations`.
  - It also creates the database if it is missing.
  - It runs each file via `multipleStatements`, without a wrapping transaction (MySQL DDL auto-commits anyway).
  - The live database has all three migrations applied, because all tables exist. The `_migrations` rows were not checked.
- **Common conventions:** every table has `id` BIGINT UNSIGNED PK, `public_id` CHAR(36) unique, `created_at`, and `updated_at` (except `otp_code`, `_migrations`).

| Table | Key columns and constraints | Source |
|---|---|---|
| `owner_account` | name; plan ENUM(free,trial,pro) default trial; status ENUM(active,suspended); trial_ends_at; default_upi_vpa; payee_name | [0001:7-20](database/migrations/0001_init.sql#L7-L20) |
| `user` | owner_account_id FK (CASCADE); role ENUM(owner,staff,tenant); name; phone VARCHAR(20) (E.164); password_hash NULL; status ENUM(active,inactive). UNIQUE (owner_account_id, phone) | [0001:22-39](database/migrations/0001_init.sql#L22-L39) |
| `otp_code` | phone; code_hash; purpose ENUM(login); expires_at; consumed_at NULL; attempts TINYINT. Indexes on phone and expires_at. No FK | [0002](database/migrations/0002_auth.sql) |
| `property` | owner FK (CASCADE); name; type ENUM(pg,residential,hostel,commercial,independent_house,mixed_use,coworking) (**0008:** widened, DB default stays residential, the API requires a type; UNIQUE (id, owner_account_id)); gender_policy ENUM(male,female,coliving,family,any); address_line, area, city, state, pincode VARCHAR(12); latitude and longitude DECIMAL(10,7); description TEXT; amenities JSON; status ENUM(active,inactive). **No unique key on name** | [0003:5-28](database/migrations/0003_property_structure.sql#L5-L28) |
| `building` | property FK (CASCADE); name; is_default TINYINT. UNIQUE (property_id, name) | [0003:30-46](database/migrations/0003_property_structure.sql#L30-L46) |
| `floor` | building FK (CASCADE); label; sort_order INT. UNIQUE (building_id, label) | [0003:48-64](database/migrations/0003_property_structure.sql#L48-L64) |
| `meter_group` | property FK (CASCADE); name; meter_number; split_method ENUM(equal,occupancy_weighted,sub_meter). UNIQUE (property_id, name) | [0003:66-83](database/migrations/0003_property_structure.sql#L66-L83) |
| `room` | floor FK (CASCADE); meter_group FK (SET NULL); name; sharing_type ENUM(single,double,triple,four,custom); capacity INT UNSIGNED; base_rent_paise BIGINT UNSIGNED; status ENUM(active,inactive); **0007:** rent_basis, bhk VARCHAR(20), area_sqft INT UNSIGNED, furnishing. **0008:** unit_category ENUM(room,flat,shop,office,house,cabin) default room; rent_basis ENUM(per_bed,per_flat,per_shop,per_office,per_house,per_desk,per_sqft) default per_bed (per_unit was renamed per_flat); furnishing gains bare_shell and warm_shell; gst_override TINYINT NULL; gst_rate_bps_override INT UNSIGNED NULL; CHECKs ck_room_gst and ck_room_sqft. `base_rent_paise` is the rent for one unit of the basis: per bed, per desk, or the whole flat, shop, office or house; for per_sqft it is the rate per sq ft. For a whole unit `capacity` means maximum occupants (1 to 20), sharing_type is `custom` and there are no bed rows (only per_bed and per_desk units have beds). UNIQUE (floor_id, name) | [0003:85-107](database/migrations/0003_property_structure.sql#L85-L107) |
| `bed` | room FK (CASCADE); label VARCHAR(50); status ENUM(vacant,occupied,reserved); **0007:** rent_paise BIGINT UNSIGNED NULL (own rent for this bed, NULL means the room rent). UNIQUE (room_id, label) and UNIQUE (id, room_id) (so a later table can reference (bed_id, room_id)) | [0003:109-125](database/migrations/0003_property_structure.sql#L109-L125) |
| `property_config` | **0008:** one row per property. own id and public_id; owner FK (CASCADE); composite FK (property_id, owner_account_id) to property (CASCADE); UNIQUE (property_id); unit_label, unit_label_plural, upi_vpa, upi_payee_name; gst_enabled, gst_rate_bps; escalation_enabled, escalation_pct_bps, escalation_cycle_months; proration_enabled; CHECKs ck_pc_gst and ck_pc_esc | [0008](database/migrations/0008_property_types_config.sql) |
| `_migrations` | name unique, applied_at | [migrate.js:11-19](backend/src/db/migrate.js#L11-L19) |

Every child table also has `owner_account_id` with an FK to `owner_account` (CASCADE) and an index on it.

```
owner_account 1──* user
owner_account 1──* property 1──* building 1──* floor 1──* room 1──* bed
                        │                                  │
                        └──* meter_group *──(0..1)─────────┘   (room.meter_group_id, SET NULL)
otp_code  (standalone, keyed by phone string; no FK)
```

**Index and constraint gaps**
- Login queries `WHERE u.phone = ?` ([auth.service.js:25-30](backend/src/modules/auth/auth.service.js#L25-L30)), but the only phone index is (owner_account_id, phone). That is not usable for a phone-first lookup, so it falls back to a scan of `user`.
- `property.name` has no unique key, yet the service maps duplicate-key errors to "property name already exists" ([properties.service.js:187](backend/src/modules/properties/properties.service.js#L187), [L212](backend/src/modules/properties/properties.service.js#L212)). That is dead code, and duplicate names are allowed.
- Child FKs only reference the immediate parent and `owner_account`. Nothing enforces that `owner_account_id` matches the parent's owner, so tenant isolation depends entirely on application code.
- There are no CHECK constraints (for example capacity matching the bed count).
- `otp_code` has no cleanup job, so expired rows accumulate.

**Seeds** ([database/seeds/](database/seeds/)), all idempotent via ON DUPLICATE KEY:
- A "Demo Residency" owner_account with UUID `…0001`.
- An owner user `+910000000001`.
- A tenant user `+910000000002`.
- A demo property in Kukatpally, Hyderabad, with a building, one floor, room 101 (double, ₹9,000) and beds A and B.

**Backups:** [database/backups/](database/backups/) holds three dumps. The first is **0 bytes** (a failed run). The other two contain only `_migrations`, `owner_account`, `user` and, in the latest, `otp_code`. There are no property tables, so they pre-date migration 0003.

---

# 7. External integrations

None in code. No SMS, email, payment, storage or analytics client exists.

- **OTP delivery:** `createOtp` generates the code and returns it to the caller. Nothing sends it ([otp.service.js:38](backend/src/modules/auth/otp.service.js#L38)).
- **UPI and payments:** only DB columns exist ([0001:14-15](database/migrations/0001_init.sql#L14-L15)).
- **Environment variable names** ([env.js](backend/src/config/env.js), [.env.example](backend/.env.example)):

| Variable | Notes |
|---|---|
| NODE_ENV | Defaults to `development` when unset |
| PORT | Default 4000 |
| TZ | Forced to UTC |
| DB_HOST | Required |
| DB_PORT | Default 3306 |
| DB_USER | Required |
| DB_PASSWORD | Optional |
| DB_NAME | Required |
| JWT_SECRET | Required |
| JWT_EXPIRES_IN | Default 7d (30d before Brick P0) |
| OTP_EXP_MINUTES | Default 5 |

---

# 8. Auth and security

**Authentication**
- Stateless JWT (HS256 by default), signed with `JWT_SECRET`.
- The claims are `sub` (user public id), `uid`, `aid`, `apub` and `role`. Expiry is 7 days by default ([token.service.js](backend/src/modules/auth/token.service.js)).
- There is no refresh token, logout or revocation.
- OTP rules ([otp.service.js](backend/src/modules/auth/otp.service.js)):
  - Codes are 6 digits, stored as a bcrypt hash.
  - Only one request is allowed per 60 s, and at most 5 per hour, per phone.
  - There are at most 5 verify attempts per code.
  - Codes expire after 5 minutes by default.
- Passwords are bcrypt with cost 10 and a minimum of 8 characters. There are no other strength rules.

**Authorization**
- Role checks are coarse (owner or staff vs everyone), and there are no per-owner permissions.
- Tenant isolation comes from `owner_account_id` in every query. The services verify parent ownership before creating children, for example `buildingRepo.findByPublicId(ownerAccountId, …)`.

**Security gaps, most severe first**

_Status after Brick P0: mass assignment on PATCH, the amenities PATCH bug, the multi account OTP bug, JWT trust (every request now checks that the user and account are active, cached for at most 60 seconds), the missing `user.phone` index, per phone password lockout, atomic `createRoom`, `deleteBuilding` and `createProperty`, and the lack of tests are fixed (`npm test` runs 55 tests on a separate `rental_saas_test` database). Follow ups since: `/auth/set-password` now needs the current password, password changes end older sessions (`user.password_changed_at`), a room refuses more beds than its capacity, and expired lockout rows are purged by `otp_cleanup`. Brick R1 made 320px the strict minimum screen (see Layout rules below). Brick T0 made structure dual mode (rooms rented by the bed, whole flats rented as one unit, separate bed and flat occupancy, rent resolution: tenancy rent, then bed rent override, then room rent). Brick U3 Part A made owner-web an installable PWA (manifest, icons, a precache only service worker that never stores API data, update and offline notices, an Install app menu item). Brick U3 Part C added the audit trail (`activity_log`, migration 0006, `GET /api/v1/activity` for owners). The list below is the original audit, kept for history._

1. **Mass assignment on PATCH.** `updateBuilding`, `updateFloor`, `updateMeterGroup` and `updateBed` pass the raw request body to the repo ([properties.service.js:252](backend/src/modules/properties/properties.service.js#L252), [L309](backend/src/modules/properties/properties.service.js#L309), [L356](backend/src/modules/properties/properties.service.js#L356), [L497](backend/src/modules/properties/properties.service.js#L497)).
   - The repo column whitelists include the parent keys `property_id`, `building_id` and `room_id`, plus `is_default` ([properties.repo.js:6-11](backend/src/modules/properties/properties.repo.js#L6-L11)).
   - A caller can re-parent a record by sending an internal numeric id, including one belonging to **another account**. No ownership check runs on that id, so cross-tenant FK pollution is possible.
   - `is_default` can also be set to create multiple default buildings.
   - `updateRoom` is the only PATCH that filters its fields ([L437-441](backend/src/modules/properties/properties.service.js#L437-L441)).
2. **OTP leak and takeover risk.** `NODE_ENV` defaults to `development` ([env.js:15](backend/src/config/env.js#L15)). If it is unset in production, `devCode` is returned in the `request-otp` response, and anyone can log in as any phone number, including the seeded `+910000000001` owner. `npm run seed` has no environment guard ([seed.js](backend/src/db/seed.js)).
3. **No signup path.** The only way to get an owner account is the seed SQL or manual SQL.
4. **JWT trust.** `requireAuth` never checks the DB ([requireAuth.js:19-25](backend/src/middleware/requireAuth.js#L19-L25)). A deactivated user or suspended account keeps access until the token expires (up to 30 days). `JWT_SECRET` is only checked for presence, so the placeholder `change_me_to_a_long_random_string` would be accepted.
5. **No IP-level rate limiting and no `express-rate-limit`.** `login-password` has no brute-force protection. Only OTP requests are throttled, and only per phone.
6. **CORS fully open** (`cors()`, [app.js:19](backend/src/app.js#L19)).
7. **Error handler** always returns "internal error", even for 4xx errors such as malformed JSON ([error.js:7-11](backend/src/middleware/error.js#L7-L11)). It logs full errors with `console.error`.
8. **Backups.**
   - `database/backups` holds SQL dumps with user phone numbers and password hashes.
   - There is no root `.gitignore`. Only backend/.gitignore exists, with 2 lines, and the project is not under git.
   - [backup.sh:20](scripts/backup.sh#L20) loads the env file with `source <(grep …)`, which would execute shell syntax inside a value.

**Positives:** helmet is enabled, and queries are parameterised. Dynamic identifiers go through `SAFE_IDENT` and `SAFE_ORDER` checks in [scopedRepo.js](backend/src/db/scopedRepo.js). Only UUIDs are exposed. OTPs are hashed, and phone numbers are normalised.

---

# 9. Code quality and gaps

- **Tests:** none. There is no test framework, script or folder.
- **Linting or formatting:** none configured. One `eslint-disable` comment exists in [error.js:7](backend/src/middleware/error.js#L7), but there is no ESLint config.
- **Logging:** `morgan('dev')` in development only, otherwise `console.error`. There is no structured logging, request id or metrics.
- **TODO/FIXME comments:** none found by grep.

**Functional bugs and weak spots**
- **OTP is consumed before the account is picked.** In `verifyOtpAndLogin`, the OTP is consumed at [auth.service.js:90](backend/src/modules/auth/auth.service.js#L90), before the multiple-accounts branch at [L101-114](backend/src/modules/auth/auth.service.js#L101-L114).
  - When one phone belongs to several accounts, the API returns 409 with the account list.
  - The retry with `ownerAccountPublicId` then fails with 401, because the code is already used.
  - The client must request a new OTP, and the 60 s throttle makes that awkward.
  - The password path does not have this problem.
- **PATCH property with `amenities` will likely fail.** `updateProperty` passes the raw body ([properties.service.js:210](backend/src/modules/properties/properties.service.js#L210)), but create JSON-stringifies amenities ([L151](backend/src/modules/properties/properties.service.js#L151)). mysql2 likely expands an array into a comma list, which would give a SQL syntax error and a 500. This was not run, so treat it as likely rather than confirmed.
- **Possible timezone mismatch in the OTP throttle.** The `created_at` default is `CURRENT_TIMESTAMP`, which uses the MySQL session timezone ([0002:10](database/migrations/0002_auth.sql#L10)). The throttle compares it with `UTC_TIMESTAMP()` ([otp.service.js:15](backend/src/modules/auth/otp.service.js#L15), [L23](backend/src/modules/auth/otp.service.js#L23)). If MySQL is not in UTC, the 60 s and 1 h windows will be wrong. The pool also sets no `timezone` option. The MySQL server timezone is unknown.
- **`createRoom` is not atomic.** The room insert and the per-bed inserts are separate, sequential queries with no transaction ([properties.service.js:385-411](backend/src/modules/properties/properties.service.js#L385-L411)). A failure partway leaves a room with missing beds.
- **`deleteBuilding` is not atomic.** It promotes another building to default and then deletes, with no transaction ([L268-275](backend/src/modules/properties/properties.service.js#L268-L275)).
- **Changing room capacity does not add or remove beds.** `updateRoom` only updates the capacity column.
- **Bed status can be set by hand** to occupied or reserved with no tenancy backing it.
- **Hard deletes cascade silently.** Deleting a property wipes everything below it. This is safe today because there are no tenancies yet, but it will not be once there are.
- **Dead code:**
  - The property-name duplicate handling.
  - `isValidPhone`, and `rupeesToPaise` and the other money helpers in [money.js](backend/src/utils/money.js).
  - The `tenantScope` middleware outside `/account/me`.
  - `requireRole('owner','staff')` is applied twice in the property router chain.
  - The `listBy` column check reuses `SAFE_ORDER` (which allows spaces and commas) for a column name ([scopedRepo.js:47](backend/src/db/scopedRepo.js#L47)).
- **Hardcoded values:** the "Main Building" name, the bcrypt cost, the OTP limits (60 s and 5 per hour), the pool `connectionLimit: 10`, and the +91 default for 10-digit numbers.
- **Missing infrastructure:**
  - Graceful shutdown (there is no SIGTERM handling in [server.js](backend/src/server.js)).
  - A process manager, Docker, CI, and a staging or production env split.
  - Monitoring and alerting, DB backup automation (the script is manual only), and DB migration rollback or down-migrations.
  - API docs or contract (the README promises one in `docs/`).

---

# 10. Production readiness

**Works end to end today (against a seeded DB, in development mode)**
- Request an OTP (returned in the response), verify it, and get a JWT. Password login after set-password.
- Full property, building, floor, meter-group, room and bed CRUD.
- Room creation with auto-generated beds.
- The nested structure tree.

The server boots, `/health` responds, and the tables exist in the live DB. The API endpoints themselves were **not** exercised.

**Broken or incomplete**
- No signup, no SMS delivery (so no OTP login in production), and no tenancy, rent, payment or marketplace.
- The mass-assignment PATCH bug, the multi-account OTP bug, and the likely amenities PATCH bug.
- No tests, CI or deployment.
- No frontends.

**Top 10 next steps, in priority order**
1. Fix the PATCH mass assignment: whitelist updatable fields per entity, and validate any parent id against the caller's account. Add `property_id`, `building_id` and `room_id` to an immutable list ([properties.service.js](backend/src/modules/properties/properties.service.js), [properties.repo.js:6-11](backend/src/modules/properties/properties.repo.js#L6-L11)).
2. Make production config safe: default NODE_ENV to `production`, refuse placeholder or short `JWT_SECRET`, guard `seed.js`, and gate `devCode` on an explicit flag.
3. Build owner signup and onboarding, which creates an owner_account and an owner user, and verifies the phone by OTP.
4. Add a real SMS provider (such as MSG91 or Twilio) behind an interface, and stop returning the OTP in responses.
5. Fix the multi-account OTP flow: resolve the account before consuming the OTP, or issue a short-lived selection token.
6. Add an automated test suite (Jest or node:test with supertest) covering auth, tenant isolation, and the property CRUD rules. Add ESLint and Prettier, and CI.
7. Harden auth: `express-rate-limit` per IP, a lockout for `login-password`, a DB status check for user and account on each request or a short-lived access token plus refresh token, and restricted CORS origins.
8. Make multi-step writes transactional (createRoom with beds, deleteBuilding), and add the missing indexes (`user.phone`) and DB constraints. Decide whether to soft-delete before tenancy data arrives.
9. Design the next domain bricks: tenancy and bed assignment (driving `bed.status`), rent and payments with UPI, and meter readings and billing. Publish an API contract (OpenAPI) in [docs/](docs/) before starting Flutter and Next.js.
10. Operational basics: git and a root `.gitignore` (including `database/backups` and `.env`), Dockerfile and compose, structured logging and error reporting, graceful shutdown, scheduled backups plus OTP table cleanup, and an environment split (dev, staging, prod).

---

# Open questions

- What are the Bricks 0 to 15 prompt files and the "API contract"? They are referenced in [README.md](README.md) and [docs/README.md](docs/README.md) but are not in the repo. The Brick numbering (Auth = Brick 1, Property structure = Brick 2, tenancy = Brick 3) is inferred from SQL comments.
- Which MySQL server version and timezone does the project target? The server at `/usr/local/mysql` differs from the Homebrew 9.4.0 client, and the server version and timezone were not queried.
- What is the intended OTP provider and the signup or onboarding model (self-serve vs admin-created)?
- Should staff have fewer rights than owners (for example deleting properties or setting passwords)?
- Can one phone number legitimately belong to several accounts? The schema and the 409 flow say yes, but is that intended for tenants as well as owners?
- Is there any deployment target (cloud, PaaS, on-prem)? No file hints at one.
- What is the plan for the 0-byte and old backup files? Do they contain real data, and should they stay in the project folder?
- Was a git history ever kept elsewhere? The folder is not a git repo, so authorship and change history are **unknown**.

## Tenants, tenancies, rent and payments (Brick T1, backend only)

Migration `0010_tenancy_rent.sql`. All routes are under `/api/v1`, need a JWT with role owner or staff, answer 404 for another account's ids and never return a numeric id. Money is integer paise, calendar dates are IST `YYYY-MM-DD` text. Owner only: reversing a payment, changing the rent, ending a tenancy, archiving or restoring a tenant. Everything else is owner and staff.

Tables: `tenant`, `tenancy` (one open tenancy per bed and per whole unit through generated unique keys), `tenancy_occupant`, `tenancy_extra`, `tenancy_rent_change`, `rent_charge`, `payment`, `payment_allocation`, `payment_reversal`, `tenancy_deposit_deduction`, `receipt_counter`. The money tables use RESTRICT keys, nothing cascades away a payment or a charge; the application never deletes a tenant, tenancy, charge or payment (a reversal marks a payment reversed and removes its allocations, a move out only lowers the charges of the move out month).

| Method | Route | Notes |
|---|---|---|
| POST, GET | `/tenants` | create (name*, phone*, email, id_proof_type, id_last4, business_name, gstin, notes); list (q, status, property_id, limit, before) |
| GET, PATCH | `/tenants/:tenantId` | detail with current tenancy, dues, credit; patch the same fields |
| POST | `/tenants/:tenantId/archive`, `/restore` | owner only; archive refused while a tenancy is active |
| POST, GET | `/tenancies` | create (tenant_id*, start_date*, bed_id for per_bed and per_desk units, room_id for whole units, rent_paise, due_day, deposit_expected_paise, proration_enabled, gst_enabled, gst_rate_bps, escalation_*, notes, extras[]); list (property_id, status, tenant_id) |
| GET, PATCH | `/tenancies/:tenancyId` | detail with ledger (charges, payments, credit, deposit, next due); PATCH takes due_day and notes only |
| GET | `/tenancies/:tenancyId/charges` | every charge with paid, outstanding and status (paid, partial, pending, overdue, void) |
| POST | `/tenancies/:tenancyId/rent-change` | owner only: new_rent_paise, effective_from; applies from the first period starting on or after that date |
| POST | `/tenancies/:tenancyId/end` | owner only: end_date, credit_refund_paise, deposit_refund_paise, deposit_deductions[], end_reason, refund_method; settles advance credit and deposit exactly. With `preview: true` nothing is saved and the reply is the final bill (`credit_paise`, `owed_paise`, `deposit`, `charges`) |
| POST, DELETE | `/tenancies/:tenancyId/occupants[/:occupantId]` | whole units only, tenant plus occupants at most the unit capacity |
| POST, PATCH, DELETE | `/tenancies/:tenancyId/extras[/:extraId]` | monthly extras; DELETE stops it from today |
| POST | `/tenancies/:tenancyId/payments` | kind rent or deposit, amount_paise, method, paid_on, reference, note, confirm_large; allocates oldest charge first, the rest is advance credit |
| GET | `/payments`, `/payments/:paymentId` | list (property_id, tenancy_id, kind, status, from, to); the receipt (frozen snapshot, allocations, reversal) |
| POST | `/payments/:paymentId/reverse` | owner only: reason* |
| GET | `/dues?property_id=<uuid>\|all` | per tenancy: overdue (due before IST today) and pending (due today or later), worst first |
| GET | `/dashboard` | now also collected_paise (rent kind, not reversed, current IST month, by paid_on), pending_paise, overdue_paise, collection_rate_percent, advance_credit_paise, overdue_count, pending_count, trend_6m; same fields in each by_property row |

A deposit with no deposit agreed is accepted up to 12 times the monthly rent in total (more needs `confirm_large`). A payment carries the tenant phone, for the WhatsApp receipt link. `withTransaction` runs a deadlocked transaction again (3 attempts).

Bed status follows tenancies (occupied while one is open, vacant after it ends, reserved stays manual); `PATCH /beds` refuses occupied without a tenancy and vacant with one. Deleting a property, building, floor, room or bed with any tenancy history under it is a 409. Jobs: `rent_generation` (daily after 00:05 IST, see docs/DEPLOY_MILESWEB.md). Seeds: `npm run seed` (demo), `npm run seed:stress`, `npm run seed:tenancy`.

## Ids, routes and roles (Brick S1)

- **Public ids only.** Every API id is a UUID (`public_id`). A path id (`:propertyId` and the like) that is not a UUID is a 404 with the same body as an unknown or another account's record (`http/router.js` installs the check on every router). A body field ending in `_id` is checked by its field map (400 `<field> is invalid`, after the "field not allowed" rule); a query field ending in `_id` or `Id` and the login body field `ownerAccountPublicId` are checked by `http/inputGuard.js` (400, `property_id` may also be `all`). Foreign UUIDs are always 404. The check is on the shape of a UUID, not on v4 only, because the seed files carry fixed ids that are not v4 and ids are never re-keyed.
- **Token.** Claims are `sub` (user public id), `apub` (account public id), `role`, `iat`, `exp`. `requireAuth` looks the internal ids and the role up from the database by public id (60 s cache keyed by public ids). A token with the old numeric `uid` or `aid` claims is a plain 401.
- **Lists.** `limit` is cut to 100 (the default is as before, at most 100), a limit that is not a whole number of 1 or more and a malformed or foreign `before` cursor are 400.
- **Tests.** `tests/route_registry.js` lists every route with its roles (P1 and later bricks add theirs); `tests/routes.test.js` compares it with the real routes and runs the anonymous, tenant, staff, owner and second owner matrix. A test only response guard (`RESPONSE_ID_GUARD=true`, set by the test helper, never on in production) fails any response with a numeric or non UUID id. `tests/hardening.test.js` checks the token, the response guard, the schema (every table has a unique `public_id` except the listed internal ones) and the audit trail.

## Owner web on real data (Brick T2)

Tenants, assigning a unit, rent dues, payments, receipts, move out, the dashboard money and the activity log all read the API (`src/api/rent.js`); only Reports still shows sample data (tagged). Routes: `/tenants`, `/tenants/new`, `/tenants/:id`, `/tenancies/new` (query `tenant`, `bed` or `room` prefill it), `/tenancies/:id/pay`, `/tenancies/:id/rent` and `/tenancies/:id/end` (owner only), `/payments/:id` (the receipt). Money is formatted in one place (`lib/money.js`, rupees with Indian grouping, amounts typed in rupees with up to 2 decimals), dates in IST (`lib/ist.js`). Staff do not see owner only actions and have no Activity item (Tenants takes its place in the bottom bar). Reminders and receipts are `wa.me` links the owner sends from their own WhatsApp: nothing is sent by the app. The guard has T2 states and, with `--flows`, six create flows; the flows leave data that only `backend/dev/cleanup_walk.js` can remove (it does it by itself).

## Layout rules (Brick R1)

- 320px wide is the minimum supported screen. Nothing may be clipped, overlap, or be smaller than 44 by 44 to tap, in every state of every screen. 375px is not a target.
- `cd owner-web && npm run check:320` is the permanent guard (headless Chrome, five viewports, every route and overlay, plus a 200 percent zoom run). It needs `cd backend && npm run dev:sweep` and the stress data from `npm run seed:stress` (`docs/STRESS_SEED.md`, development only).
- Intentional sideways scrolling uses `data-scroll-x`, intentional overlap `data-overlap-ok`, a justified small tap target `data-tap-ok`.
- Definition of done for every UI brick from T2 on: run `npm run check:320` and report the result. If a `site/` folder (company site) is added, give it the same script.

## Property setup and switcher (Brick U4)

- **First login.** An owner with no property is sent to `/properties/new` (the Add property wizard, full screen, no Cancel and no Skip). A later add comes from the Add property item in the sidebar (desktop) or the More sheet (phone), owner only, with a Cancel that returns to the previous screen. Staff never see the item and the route sends them Home (the API also refuses staff: `POST /properties` is owner only).
- **Wizard.** Step 1 type (six cards: PG or hostel, Apartments, Commercial, Independent house, Mixed use, Co-working; `hostel` stays a legacy type that is not offered), step 2 details (name, city, 6 digit pincode, optional address), step 3 optional settings, the same visible toggles for every type and all off by themselves except charging rent by the day for part months (GST on rent with rate chips 5, 12, 18 and 28 percent and 18 pre selected the moment it is turned on, yearly rent increase, unit label, UPI, day based part months). The Add shop and unit forms have a three way "Charge GST on this unit" choice (use the property setting, on, off) and show rent plus GST equals total only when GST resolves to on and a "Set up later in Settings" link that creates the property with the defaults of its type. `POST /properties` carries the type and the config; an API 400 returns to the step that owns the field and shows the message.
- **Settings per property.** `/properties/settings` edits the same config with `PATCH /properties/:id/config` (owner only, staff see it read only). It says that changes apply to new bills and new tenancies, not existing ones.
- **Switcher.** The header on every main screen (desktop popover, phone sheet) lists All properties (consolidated, only with 2 or more properties), then each property with type badge and city, plus Property settings and Add property. The choice is remembered in `localStorage` key `crawlup_property` (a property id or `all`). Default: All with 2 or more properties, the single property with 1. In All view the unit screens ask for a property first and the dashboard shows `GET /dashboard?property_id=all` with a per property list.
- **Words.** `owner-web/src/lib/terms.js` is the one place: PG gives Rooms and beds, apartments Flats, independent houses Houses, commercial Shops and offices, co-working Cabins and desks, mixed use and the All view Units. The property's `unit_label` (display only) replaces the unit nouns. Cards follow `unit_category` and `rent_basis` (`lib/units.js`): whole units never show sharing, per bed or bed counts, desk halls show desks, bed rooms keep the bed UI. The kinds the Add form offers come from `allowed_units` of the property, never a copy of the rule.
- **Account UPI.** `GET` and owner only `PATCH /api/v1/account/me` carry `default_upi_vpa` and `payee_name`; the wizard says when there is none and offers to add one.
- **Still sample data until T1:** collected rent, the rent chart, dues, overdue count, the recent activity card and the Activity screen (the audit endpoint now accepts `property_id`, owner-web does not use it yet).

## Zero gateway UPI payments (Brick P1)

The tenant pays the owner's own UPI id from a link, sends the 12 digit UTR (and optionally a screenshot), and the owner or staff checks their bank and approves. No payment gateway, no money passes through the app, and nothing is recorded in the ledger until a person approves. Migration `0011_pay_links_submissions.sql` (guarded, safe to run twice): `pay_link`, `payment_submission`, `webhook_event` (empty, for the WhatsApp brick P2).

- **Pay link.** `POST /tenancies/:id/pay-links` (owner or staff) makes one link per tenancy for 90 days and revokes the old one; the full address `APP_BASE_URL/pay/<token>` is in that reply only. The token is 32 random bytes; only its SHA-256 is stored (`GET` shows whether a link is active, `DELETE` revokes it). A new link replaces the old one, and the database itself allows one active link per tenancy. One link works for every month.
- **UPI link.** `GET /tenancies/:id/upi-link?amount_paise=` gives `upi_uri`, `payee_name`, `vpa_source`. The UPI id is the property's, else the account default; none is a 409 "upi not configured". The amount is built from integer paise (no floats). Staff reminders still use the property UPI id only.
- **Public routes** (no login, no cookies, `/api/v1/public`): `GET /pay/:token` returns only property name, unit, tenant first name, payee name, the `upi_uri` for the amount owed, owed and overdue totals, next due date and whether a claim is waiting. `POST /pay/:token/submissions` (multipart: `utr` exactly 12 digits, `amount_paise` above 0 and at most 12 times the rent, optional `screenshot` jpeg, png or webp by its first bytes, 5 MB) stores a claim as `pending_verification`. Every unknown, malformed, revoked or expired token is the same 404 `{"error":"not found"}`. A UTR already in a claim (not rejected) or equal to the reference of a recorded payment of the account is a 409 "utr already used" (the database enforces it, so two at once cannot both win). At most 3 claims wait per tenancy (429). The two routes are rate limited per IP and per token, stricter than login (`RATE_LIMIT_PUBLIC_*`).
- **Checking claims.** `GET /payment-submissions?status=&property_id=` (default `pending_verification`, newest first, cursor), `/count`, `/:id`, and `/:id/screenshot` (streamed through the login, `nosniff`, private cache, 404 for another account). `POST /:id/approve {amount_paise?, confirm_large?, note?}` locks the claim, makes the payment with the same code as a hand typed one (kind rent, method upi, reference = UTR, paid on the IST date of the claim, oldest charge first, the rest as advance credit, receipt number, "amount looks too high" guard) and marks the claim verified, all in one transaction: a second approve is a 409. `POST /:id/reject {reason}` (3 to 200 characters) frees the UTR to be sent again. `GET /dashboard` also carries `pending_verifications`.
- **Screenshots.** A storage driver (`src/storage`: put, openReadStream, delete) with a local disk driver: folder `STORAGE_DIR` outside any web root (mode 0700, files 0600, random names, never a public URL; in development it defaults to `~/rental-saas-dev-files`). The job `screenshot_cleanup` (cron, `docs/DEPLOY_MILESWEB.md`) deletes a file and clears its key 90 days after approval, 30 days after rejection. Brick H2 added the S3 driver behind the same interface (`STORAGE_DRIVER=s3`).
- **Audit.** `pay_link.create`, `pay_link.revoke`, `payment_submission.create` (no actor, channel in the text), `.approve`, `.reject`. Tokens, hashes, screenshot keys and full UTRs never go in the trail; logs show the UTR only as its last 4 digits.
- **Owner web.** Tenant screen: a Payment link card (make or replace, copy, Share on WhatsApp, revoke). The public page `/pay/:token` sits outside the login shell (no AuthProvider, no token, no cookies, `noindex` and `no-referrer` meta added by the page, nothing cached by the service worker): QR drawn on the phone from the `upi_uri` (library `qrcode`, loaded only on that page), Copy UPI ID, Open my UPI app, and an "I have paid" form. `/verify` (Payments to verify, owner and staff) lists claims with a screenshot thumbnail, Approve (amount can be changed, "approve anyway" step above 12 months of rent) and Reject (reason); after an approve the receipt opens with Share on WhatsApp. A count badge sits on the nav item (More sheet on a phone) and a tile on the Dashboard, both following the property switcher. The screen always says: Check this UTR in your bank or UPI app before you approve. A screenshot is not proof of money.
- **Guard.** `check:320` has P1 states and, with `--flows`, five real flows (`flow:p1:*`: create link, public submit with and without a screenshot and a duplicate UTR, approve, approve a large amount, reject then send the same UTR again). They use the bed 17 of the stress hostel and a walk UPI id that `backend/dev/cleanup_walk.js` sets and removes. Run the backend with `npm run dev:sweep` (it also lifts the public limits).

## AWS staging deploy kit (Brick H2)

Staging runs on one small AWS instance. Everything is prepared in the repo; the console steps are in `docs/DEPLOY_AWS.md` (supersedes `docs/DEPLOY_MILESWEB.md`; `backend/app.js` is the old Passenger file and is unused on AWS). Nothing was run on AWS: the guide lists what could not be verified.

- **Architecture.** ap-south-1. One EC2 (Ubuntu 24.04, Elastic IP, UTC) with Nginx, certbot and the Node 22 API under systemd (user `rentos`, `127.0.0.1:4000`). `app.crawlup.in` serves `/srv/rentos/current/web`, `api.crawlup.in` proxies to Node; `crawlup.in` is reserved for the company site (L1). RDS MySQL 8.4 in private subnets (TLS forced, only the EC2 security group), two private S3 buckets (screenshots, backups) through an instance role, no access keys anywhere.
- **Storage.** `STORAGE_DRIVER=local|s3`. The S3 driver (`src/storage/s3Driver.js`, `@aws-sdk/client-s3`, default credential chain) has the same four functions as the local driver, writes with server side encryption and the real content type, and shares the key rules in `src/storage/keys.js`. `S3_BUCKET`, `AWS_REGION`, optional `S3_PREFIX`.
- **Database TLS.** `DB_SSL=true` and `DB_SSL_CA` (RDS bundle path) apply to the pool, `migrate.js`, both seeds and `cli_common.connectionOptions()` through `src/db/ssl.js`. The certificate chain is verified and, because `verifyIdentity` is set, so is the host name (without it `mysql2` only checks the chain), so `DB_HOST` must be the endpoint name.
- **Production check.** `src/config/envCheck.js`, used by `env.js` when `NODE_ENV` is production (the default): lists every missing or wrong setting by NAME, never a value, and exits. Requires DB settings and password, TLS for a database that is not on this machine, `JWT_SECRET` 32+ characters and not a placeholder, `CORS_ORIGINS` exactly one https origin equal to the origin of `APP_BASE_URL`, `APP_BASE_URL`, the storage settings of the chosen driver, and refuses `ALLOW_DEV_OTP=true`. `HOST` (listen address, `127.0.0.1` on the server) is new.
- **Kit.** `deploy/aws/`: Nginx (HTTP to HTTPS, security headers once, `frame-ancestors 'none'`, HSTS off until the documented step, gzip, 6 MB API uploads, long immutable cache for `/assets/`, `no-cache` for `index.html`, `sw.js`, `offline.html`, manifest, single page app fallback, `/pay/` noindex and no-referrer, optional `limit_req`), systemd unit and timers (`rent_generation` 18:40 UTC = 00:10 IST, `otp_cleanup` hourly :07, `screenshot_cleanup` 03:30 UTC; `db_backup` not scheduled on RDS), `rentos-cli`, env template.
- **Scripts.** `scripts/package-release.sh` (default target `aws`: one `rentos-<UTC>.tar.gz` plus `.sha256`; `--target milesweb` keeps the old zips), `deploy_aws.sh` (upload, unpack to `/srv/rentos/releases/<ts>`, `npm ci --omit=dev`, atomic `current` symlink, migrations only with `--migrate` after an RDS snapshot reminder, restart, wait for `/health` and `/health/db`, roll back on failure), `rollback_aws.sh`, `smoke_staging.sh` (curl only).
- **Login on staging.** No SMS yet: owners are made with `rentos-cli create-owner` and sign in with phone plus password ("Use password instead", the login screen still opens on Send OTP). Staff users cannot be created yet.
- **Tests added.** `tests/storage_driver.test.js` (one conformance suite for the local and the S3 driver on a fake client, plus driver selection), `tests/env_check.test.js` (production checks, boot in a child process, database TLS options), `tests/linux_case.test.js` (table name case and `require` path case, because the Mac ignores case and Linux and RDS do not).

## Manage, Team and Account (Brick U6)

No migration. Units and properties can be managed from the app, the owner has a Team of staff users, and every signed in user has an Account screen.

- **Manage units (owner and staff).** Each unit card has Manage: Edit (the Add form filled in at `/rooms/:id/edit`; the unit kind and floor are shown, not changed; `rent_basis` is sent only when changed so the T0b 409 text shows as it is), Hold or release beds (a vacant bed to reserved and back; taken beds show no control, the API still refuses the rest with its 409), Mark inactive or active, Delete (the dialog says what goes; a 409 for history shows the reason and offers "Mark inactive instead"). Floors and buildings: rename, add, delete from "Manage floors and buildings" (they have no inactive state, so their 409 tells you to mark the units inactive). Inactive units drop out of the Assign pickers and the stats and stay in history.
- **Property.** Property settings has Property details (name and address, owner and staff), Hide or delete (owner only), and a collapsed Inactive group (also in the switcher). The switcher and every screen list only active properties (`useSelectedProperty` gives `properties`, `inactiveProperties`). If every property is inactive the app says so and keeps Property settings reachable.
- **API rules closed in U6.** `DELETE /properties/:id` and any property `status` change are owner only (403 for staff, a rename and address edit still allowed). A unit or property with an open tenancy can not be marked inactive (409 naming the count). The 409 for a building or floor with history says to set its units inactive (they have no status). `GET /auth/me` adds `user.has_password`.
- **Team (owner only).** `GET /staff` (reply also carries `abilities {can, cannot}`), `POST /staff {name, phone}`, `PATCH /staff/:staffId {name?, status?}`. Role is always staff; strict body (anything else is 400); duplicate phone in the account 409 (a deactivated staff phone says to reactivate); the owner can not change their own row (409); another account's staff or a tenant is 404 "staff not found". Deactivating calls `invalidateAuthUser`, so the next request of that token is 401 (single process; a second instance would wait up to the 60 s cache). Audit `staff.create`, `staff.update` (rename, reactivate), `staff.deactivate`, written with `recordStrict` in the same transaction, summary carries only "phone ending NNNN". Staff sign in with the normal phone login (dev OTP now, password after they set one); nothing is sent to them.
- **One list of staff abilities.** `backend/src/modules/team/abilities.js` holds the plain-words lines (each with its routes). The Team screen shows what the server sends, and `tests/team.test.js` checks every line against `tests/route_registry.js` (and live), and that every owner-only route is covered by a "cannot" line.
- **Account screen** (`/account`, everyone): profile (read only), owner only default UPI id and payee name (same VPA rule as the wizard), set or change password (`/auth/set-password`; the server's messages are shown, the new token is kept so this session stays signed in), install app, support email (`lib/appInfo.js`), version, Log out (clears the token, the query cache and the remembered property).
- **Navigation.** Team (owner) and Account (all) in the side navigation and the More sheet; Account is also in the user menu.
- **Tests and guard.** `tests/team.test.js`, `tests/manage.test.js`; `check:320` has `u6:*` states and `flow:u6:unit|beds|team`. The walk data is named "U6 Walk ..." and `backend/dev/cleanup_walk.js` removes it (units, staff and their audit lines). The guard now ignores boxes inside a closed `<details>`.
- **Not in this brick.** Staff limited to chosen properties, temporary passwords, invite messages, an inactive state for floors and buildings.

## Owner rate card and auto-fill (Brick D1)

Migration `0012_rate_card.sql` (guarded, safe to run twice). Two product rules bind it: **A.** the app ships no value of its own, every figure is empty or off until the owner sets it in Property settings, Rate card; **B.** whatever is filled in stays editable where it is used (per room, per bed, per tenant). Due day is per tenancy: the card only holds a suggestion.

- **Tables and columns.** `property_config` gains `deposit_mode` (months or fixed, NULL = not set), `deposit_months`, `deposit_fixed_paise`, `due_day_default` (1 to 28), `late_fee_enabled`, `late_fee_paise_per_day`, `late_fee_grace_days`, with CHECKs. `sharing_rent` (property, sharing type single|double|triple|four, rent paise; PG and hostel only) and `recurring_charge_default` (name, amount, basis per_bed|per_unit, prorate, active). `tenancy` gets the three late fee columns (a snapshot, nothing is charged yet), `tenancy_extra.recurring_default_id` says where an extra was copied from.
- **API.** `GET`/`PATCH /properties/:id/config` carry the new fields (owner writes, null clears a value). `GET`/`PUT /properties/:id/sharing-rents` (PUT replaces the set; a type left out loses its rent). `GET`/`POST` `/properties/:id/recurring-charges` and `PATCH`/`DELETE` `.../:recurringChargeId` (a default a tenancy copied is switched off, not removed; at most 20 per property). Staff can read all of it and write none of it (403). Audit: `sharing_rent.update`, `recurring_charge.update`, and the existing `property_config.update`. The team abilities list has a new "cannot change the rate card" line.
- **Room create (PG and hostel).** `sharing_type` single|double|triple|four sets the capacity (1 to 4) and the beds; the per bed rent comes from `sharing_rent` when `base_rent_paise` is left out. An explicit rent or capacity always wins. No rent set for the type is a 400 that names Settings, Rate card. The reply has `auto_filled {capacity, base_rent_paise}`. Other unit kinds still need their own rent.
- **Tenancy create.** `due_day` comes from the request, else `due_day_default`, else **400** (it used to default to 1: that was an invented value, so every API caller now sends a day or the owner sets a suggestion). Deposit: request, else months times the tenancy's own rent or the fixed amount, else 0. Extras: when the request has no `extras` list the active defaults of the right basis are attached (per_bed for a bed, per_unit for a whole unit); any list in the request, even an empty one, replaces them. Late fee settings are copied onto the tenancy. The reply has `applied_defaults {due_day, deposit, extras}`. `GET /tenancy-defaults?room_id=|bed_id=` returns the same values (rent, deposit, due day, extras, late fee; null or empty when the card is empty) without saving anything.
- **Owner web.** Property settings has two tabs, Settings and Rate card (`?tab=rate-card`; staff see the card read only). The Rate card tab: rent by sharing type (PG and hostel), deposit rule, suggested due day, monthly charges (add, change, remove in a dialog), late fee, and a live preview ("Preview a new triple room", a side panel from 1024 px, a collapsible block on a phone). Add room (PG and hostel) asks for the sharing type first, fills the rent and the beds from the card, locks the rent behind "Override rent for this room", and links to the Rate card when the type has no rent. Assign prefills the deposit (it follows an edited rent while untouched), the due day and the monthly charges from `/tenancy-defaults`, shows each as editable or removable, and the first bill shows the deposit and "Due now, with the deposit". Assign always sends the final extras list.
- **Tests and guard.** `tests/ratecard.test.js` (25 tests, including the migration applied again and again); existing tests that created a tenancy now send `due_day`. `check:320` has `d1:*` states and `flow:d1:ratecard` (a property of its own, "D1 Walk PG", removed by `backend/dev/cleanup_walk.js`). The guard's tenancy helpers send a due day.


## Utilities and bills (Brick E1)

Migration `0013_utilities.sql` (guarded, safe to run twice). Two product rules bind it: **A.** the owner chooses in the UI how each bill is charged and how it arrives, nothing is forced or hardcoded; **B.** a utility charge reaches a tenant only after the owner approves it (Add to tenants). The app never takes a utility payment: paying the board is a redirect to its official site, and the tenant pays the owner through the existing UPI flow.

- **Tables.** `utility_account` (one per property, utility type and place: the property, or one room; method submeter|fixed|govt|off, rate, meter scope, fixed amount and basis, split rule, arrival manual|upload|email|bbps, consumer number, board name, optional `pay_url`, photo required, active). `meter_reading` (previous, current, units, rate and amount frozen at entry, photo key, CHECK units = current minus previous, one per account and month). `utility_bill` (status to_review|distributed|rejected, source, period, amount, due date, units, document key, reject reason, a generated key so a fixed bill exists once per account and month). `utility_charge_link` (bill, charge, tenancy, amount). `rent_charge.kind` gains `utility` (with `utility_bill_id` and a new unique key); utility charges are not cut at move out.
- **API.** `GET`/`PATCH /properties/:id/utilities` (owner writes: `accounts[]`, `remove[]`, `apply_to_meters`), `POST /properties/:id/utility-bills/generate-fixed` (owner), `GET`/`POST /utility-accounts/:id/readings` (multipart, `photo`), `GET .../split-preview`, `GET .../pay-link`, `GET`/`POST /utility-bills` (POST is a typed-in govt bill, multipart `doc` jpg, png, webp or pdf, 5 MB), `GET /utility-bills/count`, `GET`/`PATCH /utility-bills/:id`, `GET .../shares`, `GET .../file` (streamed, private, no-store), `POST .../distribute`, `POST .../reject`, `POST .../reverse` (owner only, reason 3 to 200 characters, refused with 409 once any share is paid). Staff can read, enter readings and bills, and add or reject a bill; changing settings and undoing a bill are owner only (the abilities list has the lines). Dashboard gains `pending_utility_bills`; a tenancy charge carries `utility {bill_id, utility_type, period_ym, units, has_file}`.
- **Splitting.** Whole paise, each share rounded half up with the remainder on the first share, so the shares always add up to the bill. Rules: equal, by head (1 plus occupants), whole unit (exactly one tenancy), by reading (falls back to equal with a note until bed readings exist). A vacant bed carries no share. Fixed bills are made by the `utility_fixed_bills` job (monthly, also on demand) and still wait for approval.
- **Ways a bill arrives.** E1 ships typing it in and uploading a photo or PDF. Email forwarding (E3), OCR (E2) and BBPS fetch (later) show as "Needs setup" and fall back to typing. Board pay pages in `boards.js` are unverified starting points (the owner can set their own `pay_url`).
- **Owner web.** Property settings, third tab Utilities (`?tab=utilities`); Bills (`/bills`, `/bills/:id`: inbox and review, two columns from 1024 px, list then detail on a phone, with a count badge); Meter reading (`/meters`); Integrations (`/integrations`, owner only); utility lines with units and a "View the bill" link on the tenant's rent; "Bills to review" tile on the dashboard. Bills and Meter reading are in the side menu and the More sheet.
- **Tests and guard.** `tests/utilities.test.js`; `check:320` has `e1:*` states and `flow:e1:utilities` (a property named "E1 Walk PG", removed by `backend/dev/cleanup_walk.js` with its bills, readings and photos). The H2 AWS kit has no timer for `utility_fixed_bills` yet: add it before staging.
