# CrawlUP Rental OS: Schema and API Contract (proposal, no code yet)

Status: PROPOSAL for Nage to approve. Written from the build log, not from the live repo.
Claude cannot open the repo on the Mac, so every "confirm in audit" item below must be checked by CC (read only) before any edit.

## 0. Corrections to the request (read first)

1. Migration number: 0007 is already used by Brick T0 (rent_basis, bhk, area, furnishing, bed.rent_paise). New files start at 0008.
2. Payments need the T1 ledger (tenancy, rent_charge, payment, allocation). "Approve" must create a payment through T1's payment service, so payment_submission cannot be built before T1. Proposed order:
   - 0008 (T0b): property types, property_config, granular rent_basis, unit_category, GST and tenant business fields, owner UPI.
   - 0009 and up (T1): tenancy, rent_charge, payment, receipt (already planned, updated for the fields below).
   - 0010 or next free number (P1): payment_submission, pay_link, webhook_event.
   - P2: WhatsApp adapter. P3: owner-web switcher, wizard, queue (parts can ship with T0b).
3. WhatsApp is not free and needs approval (details in section 5). So P1 ships a web link plus in-app approval first, and WhatsApp plugs into the same tables later. No schema change is needed for that.
4. Earlier ask had `room.annual_escalation_bps` and `room.gst_applicable NOT NULL`. New ask makes both host controlled per property. This proposal removes the room escalation column and makes room GST a nullable override (NULL means inherit the property). One source of truth, fewer bugs.

## 1. Migration 0008: structure and config

```sql
-- 1.1 property types
ALTER TABLE property MODIFY type
  ENUM('pg','hostel','residential','commercial','independent_house','mixed_use','coworking') NOT NULL;
-- audit: confirm current ENUM values are a subset, and that no row relies on a default.

-- 1.2 owner UPI defaults (skip a column if the audit shows it exists)
ALTER TABLE owner_account
  ADD COLUMN default_upi_vpa VARCHAR(100) NULL,
  ADD COLUMN default_payee_name VARCHAR(100) NULL;

-- 1.3 one config row per property (typed columns, not JSON: validated, indexable, migratable)
CREATE TABLE property_config (
  property_id               BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  owner_account_id          BIGINT UNSIGNED NOT NULL,
  unit_label                VARCHAR(30)  NULL,   -- display only, singular, e.g. Shutter
  unit_label_plural         VARCHAR(40)  NULL,   -- NULL means app adds "s"
  upi_vpa                   VARCHAR(100) NULL,   -- NULL falls back to owner_account.default_upi_vpa
  upi_payee_name            VARCHAR(100) NULL,
  gst_enabled               TINYINT(1) NOT NULL DEFAULT 0,
  gst_rate_bps              INT UNSIGNED NOT NULL DEFAULT 0,
  escalation_enabled        TINYINT(1) NOT NULL DEFAULT 0,
  escalation_pct_bps        INT UNSIGNED NOT NULL DEFAULT 0,
  escalation_cycle_months   TINYINT UNSIGNED NOT NULL DEFAULT 12,
  proration_enabled         TINYINT(1) NOT NULL DEFAULT 1,   -- moved here from the T1 plan
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pc_property FOREIGN KEY (property_id) REFERENCES property(id),
  KEY idx_pc_owner (owner_account_id),
  CONSTRAINT ck_pc_gst   CHECK (gst_rate_bps <= 2800 AND (gst_enabled = 0 OR gst_rate_bps > 0)),
  CONSTRAINT ck_pc_esc   CHECK (escalation_pct_bps <= 5000 AND escalation_cycle_months BETWEEN 1 AND 60
                                AND (escalation_enabled = 0 OR escalation_pct_bps > 0))
);
-- backfill: one row for every existing property; commercial and mixed_use get gst_enabled=1, gst_rate_bps=1800,
-- everything else 0. Defaults are suggestions the host can change, never forced.

-- 1.4 room: category, granular basis, optional GST override, optional escalation not stored here
ALTER TABLE room
  ADD COLUMN unit_category ENUM('room','flat','shop','office','house','cabin') NOT NULL DEFAULT 'room',
  ADD COLUMN gst_override TINYINT(1) NULL,                -- NULL inherit property, 0 off, 1 on
  ADD COLUMN gst_rate_bps_override INT UNSIGNED NULL;     -- only meaningful when gst_override = 1

-- rent_basis: expand, convert, shrink (three steps, one migration, run in a transaction-safe order)
ALTER TABLE room MODIFY rent_basis
  ENUM('per_bed','per_unit','per_flat','per_shop','per_office','per_house','per_desk','per_sqft') NOT NULL DEFAULT 'per_bed';
UPDATE room SET rent_basis = 'per_flat' WHERE rent_basis = 'per_unit';   -- audit: T0 only created flats under per_unit
ALTER TABLE room MODIFY rent_basis
  ENUM('per_bed','per_flat','per_shop','per_office','per_house','per_desk','per_sqft') NOT NULL DEFAULT 'per_bed';
-- furnishing ENUM gains bare_shell and warm_shell
ALTER TABLE room MODIFY furnishing
  ENUM('unfurnished','semi_furnished','fully_furnished','bare_shell','warm_shell') NULL;

-- 1.5 commercial tenant details (on tenant, not tenancy: one business, many leases)
ALTER TABLE tenant
  ADD COLUMN business_name VARCHAR(150) NULL,
  ADD COLUMN gstin VARCHAR(15) NULL;
-- GSTIN length is 15, not 20. Service validates pattern, DB stays loose.
```

Confirm in audit: the real name of the room base rent column (assumed `room.rent_paise`), the property table's unique keys, and whether `owner_account` already stores a UPI VPA.

### 1.6 Rent amount meaning (no hardcoded formula)

`rent_paise` on room or bed is simply "the amount for one unit of rent_basis". For per_sqft it is the rate per sq ft, and the monthly rent is `round_half_up(rate_paise * area_sqft)` computed in one util (integer math, no floats). The host edits it any time. A tenancy snapshots the final monthly amount at creation, so later edits never rewrite history.

### 1.7 Allowed combinations (enforced in service, one table in code, tested)

| property.type | allowed unit_category : rent_basis |
|---|---|
| pg, hostel | room : per_bed |
| residential | flat : per_flat or per_sqft |
| independent_house | house : per_house, flat (portion) : per_flat |
| commercial | shop : per_shop or per_sqft, office : per_office or per_sqft |
| mixed_use | shop, office, flat, room, house, each with its own matching basis above, chosen per floor or unit |
| coworking | room : per_desk, cabin : per_office, office : per_office or per_sqft |

Rules that follow:
- Bed based bases are per_bed and per_desk: `bed` rows allowed, `tenancy.bed_id` required.
- All other bases: no bed rows (409 "this unit has no beds"), `tenancy.bed_id` must be NULL, one open tenancy per unit.
- A mismatch returns 400 `unit_category not allowed for this property type` or `rent_basis not allowed for this unit_category`.
- Smart defaults when fields are omitted: commercial gives shop and per_shop, pg gives room and per_bed, and so on. Defaults come from the table, never from silent guesses on update.
- Changing basis on a unit that has tenancy history returns 409.

### 1.8 GST and escalation resolution

- GST for a unit: `room.gst_override` if not NULL, else `property_config.gst_enabled`. Rate: override rate if set, else property rate. Residential and PG default OFF.
- Escalation lives on property_config as the default. T1 copies it onto each tenancy as a snapshot (`escalation_enabled`, `escalation_pct_bps`, `escalation_cycle_months`, `next_escalation_on`), editable per tenancy, same pattern as proration. The rent generator raises the tenancy rent on `next_escalation_on` (IST), rounding half up, and writes an audit row.
- Receipts store the GST split and the unit label as they were on the day of payment (snapshot).

## 2. API contract changes (all under /api/v1, owner JWT, tenant isolation by owner_account_id, public ids only)

Properties
- `POST /properties` body: `type` (required), `name`, `city`, `address?`, `pincode?`, `config?` (any property_config field). 201 returns property plus resolved `config` with applied defaults.
- `GET /properties` returns `[{ id, name, type, city, unit_label, unit_label_plural, counts }]` for the switcher.
- `GET /properties/:propertyId/config` and `PATCH /properties/:propertyId/config` (mass assignment guarded, 400 `field not allowed: x`). Validation: VPA pattern `^[A-Za-z0-9.\-_]{2,256}@[A-Za-z]{2,64}$`, unit_label 1 to 30 chars, trimmed, no angle brackets, GST bps 0 to 2800, escalation bps 0 to 5000, cycle 1 to 60, escalation or GST enabled requires a rate above 0.
- Config PATCH never rewrites existing tenancies or charges. UI says so.

Units
- Existing room create and update routes accept `unit_category`, `rent_basis`, `rent_paise`, `bhk`, `area_sqft`, `furnishing`, `gst_override`, `gst_rate_bps_override` and validate against section 1.7. Responses add `unit_category`, `rent_basis`, `monthly_rent_paise` (computed, for per_sqft), `gst: { enabled, rate_bps, source: 'unit' | 'property' }`.
- Tenant create and update accept `business_name`, `gstin` (pattern `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, uppercased).

Dashboard and scope
- `GET /dashboard?property_id=<uuid>|all` (default `all`). A uuid the caller does not own returns 404, same as any cross account id. Same `property_id` filter on units, tenants, dues, rent trend and activity lists.
- Response keeps beds, flats, shops and desks as separate groups (never mixed):
  `occupancy: { beds, flats, shops_offices, desks }` each `{ total, occupied, vacant, reserved?, percent }` and omitted when the scope has none.
  Plus `collected_paise` (cash basis), `pending_paise`, `overdue_paise`, `advance_credit_paise`, `pending_verifications` (count), `trend_6m`, and `by_property` rows when scope is `all`.
- Switcher choice is stored client side per user and defaults to All.

UPI link
- `GET /tenancies/:tenancyId/upi-link?amount_paise=` returns `{ upi_uri, payee_name, vpa_source: 'property' | 'owner' }`. Built server side: `upi://pay?pa=&pn=&am=&cu=INR&tn=`. Amount is formatted from integer paise to a 2 decimal string without floats. `tn` carries only a short charge reference, no tenant name or phone. No VPA anywhere gives 409 `upi not configured`. The QR is drawn client side from the same string, nothing stored.

## 3. Migration 0010 (P1): zero-gateway submissions (after T1)

```sql
CREATE TABLE pay_link (                      -- tenants have no login yet, so a revocable link identifies them
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) NOT NULL UNIQUE,
  owner_account_id BIGINT UNSIGNED NOT NULL,
  tenancy_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,       -- SHA-256 of a 32 byte random token, raw token shown once
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE payment_submission (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) NOT NULL UNIQUE,
  owner_account_id BIGINT UNSIGNED NOT NULL,
  property_id BIGINT UNSIGNED NOT NULL,
  tenancy_id BIGINT UNSIGNED NOT NULL,
  channel ENUM('web_link','whatsapp') NOT NULL,
  utr_number VARCHAR(12) NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,                 -- as claimed by the tenant, untrusted
  screenshot_key VARCHAR(255) NULL,                      -- storage key, never a public URL
  status ENUM('pending_verification','verified','rejected') NOT NULL DEFAULT 'pending_verification',
  submitted_at DATETIME NOT NULL,
  decided_at DATETIME NULL,
  decided_by_user_id BIGINT UNSIGNED NULL,
  decided_via ENUM('web','whatsapp') NULL,
  reject_reason VARCHAR(200) NULL,
  payment_id BIGINT UNSIGNED NULL,                       -- set on approve
  utr_active VARCHAR(12) GENERATED ALWAYS AS (IF(status = 'rejected', NULL, utr_number)) STORED,
  UNIQUE KEY uq_utr_per_owner (owner_account_id, utr_active),   -- blocks reuse, frees a rejected UTR for a correct retry
  KEY idx_ps_queue (owner_account_id, status, submitted_at),
  KEY idx_ps_property (owner_account_id, property_id, status)
);

CREATE TABLE webhook_event (                -- WhatsApp delivers at least once, this makes handlers idempotent
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  provider VARCHAR(20) NOT NULL,
  external_id VARCHAR(100) NOT NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_event (provider, external_id)
);
```

Endpoints
- `POST /tenancies/:tenancyId/pay-links` (owner) returns a one-time URL. `DELETE .../pay-links/:id` revokes.
- `POST /public/pay/:token/submissions` multipart `utr` (^\d{12}$), `amount_paise`, `screenshot` (jpeg, png, webp, 5 MB, type checked by content not by name). Rate limited per token and per IP. Duplicate UTR returns 409 `utr already used`.
- `GET /payment-submissions?status=pending_verification&property_id=` queue. `GET /payment-submissions/count` for the badge. `GET /payment-submissions/:id/screenshot` streams through an authenticated route only.
- `POST /payment-submissions/:id/approve` body `{ amount_paise?, note? }`. In ONE transaction: lock the row FOR UPDATE, require status pending (a second approve returns 409, never double pays), create the payment through T1 with method `upi` and reference = UTR, allocate to open charges oldest first with any excess kept as advance credit, issue the next receipt number, write the audit row, set payment_id.
- `POST /payment-submissions/:id/reject` body `{ reason }`.
- WhatsApp (P2): `GET` and `POST /webhooks/whatsapp`, verify token on GET, `X-Hub-Signature-256` HMAC on POST, dedupe through webhook_event, button replies call the same approve and reject services as the web.

Hard truth to keep in the UI copy: a UTR and a screenshot are not proof of money. The host must still match them in the bank or UPI app. UTR uniqueness stops casual reuse, it does not stop a fake.

## 4. Audit rows (append only, redacted)

`property.created`, `property_config.updated` (changed keys only), `unit.created`, `payment_submission.created`, `.approved`, `.rejected`, `tenancy.rent_escalated`, `pay_link.created`, `.revoked`. Screenshot keys and tokens are never written to the audit text.

## 5. WhatsApp reality check (why P2 is separate)

- Needs a Meta WhatsApp Business account, business verification and a phone number. This takes days to weeks, like DLT for SMS. Start it in parallel.
- Messages the app starts to hosts or tenants outside a 24 hour reply window must use pre-approved templates. Approve and Reject buttons work as quick reply buttons on a template. Meta charges per message, so the flow is zero commission on rent, not zero cost.
- Tenant phone is unique per account, not across accounts. One tenant number may exist under two owners, so an incoming WhatsApp message must be matched through a pay link or a reply menu, never by phone alone.
- Meta media URLs expire. The webhook must download the screenshot immediately and store it.

## 6. Screenshot storage

MilesWeb shared hosting has no S3. Proposal: a storage driver interface, first driver writes to a folder outside the web root (mode 0700, random filenames, served only through the authenticated route), second driver for S3 compatible storage later. Retention default 90 days after the decision, then the file is deleted and only the UTR stays (DPDP minimisation). Disk quota on shared hosting is the limit to watch.

## 7. Owner-web

- Header: top right property switcher (All Properties default, then each property with type badge and city). Hidden label logic: in All view use generic "Units", in a property view use that property's unit label.
- Add Property wizard: six type cards (approved design O1, O2, OD1), then details, then optional config (GST, escalation, unit label, UPI).
- Pending verification queue screen with screenshot preview, claimed amount, editable approved amount, Approve and Reject, and a count badge.
- Bed UI exists only for per_bed and per_desk units.

## 8. Tests to add

- Isolation: two owners, cross owner property_id on dashboard, units, submissions, screenshot route all return 404. All view sums only own properties and equals the sum of single property views.
- Combination matrix: every row of 1.7 accepted, every cross combination refused, bed rows refused on whole unit bases.
- per_sqft rounding half up, GST resolution (unit override beats property), GSTIN pattern, escalation date and rounding at the anniversary.
- Config PATCH validation, mass assignment refusal, unit_label escaping in responses and receipts.
- UPI link: paise to rupees string, no float drift, VPA fallback order, 409 when none.
- Submission: duplicate UTR 409, rejected UTR can be resubmitted, approve twice 409, concurrent approve (lock test), approve creates exactly one payment and one receipt number, advance credit on overpay, screenshot type spoof refused, rate limit.
- Webhook: bad signature 401, replayed event id ignored, button approve equals web approve.

## 9. Decisions needed from Nage

1. Ship P1 (web link plus in-app approval) first and WhatsApp as P2? Recommended yes.
2. Screenshot storage: local folder driver now, retention 90 days?
3. WhatsApp number: one CrawlUP platform number for all owners (simpler) or each owner brings a number (harder)?
4. Strict 12 digit UTR only? Recommended yes.
5. Unit label: singular plus optional plural column, display only?
6. Accept removal of room level escalation in favour of property default plus tenancy snapshot?
7. Run order: audit, then T0b, then T1, then P1, then wizard, switcher and queue UI, then P2.

## 10. CC audit checklist (read only, report back before any edit)

1. List migrations 0001 to 0007 and print current DDL for property, room, bed, owner_account, tenant, activity_log.
2. Report the real column names for room base rent and property unique keys.
3. List current property create and update validators, scopedRepo usage, and the owner-web header, layout and terms.js files.
4. Report whether any code path writes room.rent_basis = 'per_unit' (seed, services, tests, frontend).
5. Confirm MySQL enforces CHECK constraints on the installed version and the MilesWeb target version.
