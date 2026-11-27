> SUPERSEDED by docs/prompts/CC_Prompt_Brick_T1_v2_Tenancy_Rent_Backend.md. Do not build from this file. Kept for history only.

# Brick T1: Tenants, tenancies, rent charges and payments (backend)

This is the first brick with real money in it. It adds tenants, bed assignment (tenancy), monthly rent charges with day based proration (switchable per property), recurring extra charges, manual payment recording including advance payments, deposits, and the summary endpoints the dashboard needs. Backend only. A later brick (T2) wires owner-web to these endpoints, so keep response shapes stable and documented.

Precondition: Brick T0 (dual mode properties, `per_bed` and `per_unit` rooms) is done. If `room.rent_basis`, `bed.rent_paise` and the apartment fields do not exist yet, stop and say so. Everything below works for both PGs and hostels (rent per bed) and for apartments (rent per whole flat).

## Rules for this whole brick

1. Audit before edit. Complete Step 0 and print its report before changing any file.
2. Do not run any git command.
3. No em dashes and no en dashes anywhere: code, comments, docs, tests. Use commas, periods, colons or parentheses.
4. Money is integer paise everywhere (columns, JSON, tests). Never use floating point for money. Validate with integer checks.
5. Timestamps are UTC in the database. Calendar dates that mean a day in India (move in date, due date, paid on, rent period) are stored as DATE values in the IST calendar. "Today" for overdue logic is the current date in Asia/Kolkata, computed at one single helper (for example `utils/istDate.js`) that tests can override. Never compute "today" with the server or MySQL session time zone.
6. Tenant isolation first. Every query is scoped by `owner_account_id`. Cross account access answers `404`. Public ids only in the API, never numeric ids.
7. Money and agreement writes must be inside one transaction together with their audit row (the audit service from Part C supports passing the connection). If the audit insert fails for these actions, the whole write rolls back. Update `audit/actions.js` and its header comment accordingly for the reserved names.
8. Financial history is never hard deleted. No endpoint, repo method or cascade may delete a payment, a charge or a tenancy. Corrections happen through reversals and status changes.
9. Run `scripts/backup.sh` before any step that touches the database. Migrations are idempotent, use the next free number (Brick T0 takes 0007 for the dual mode room changes, so this brick uses 0008 or later, check the folder).
10. Run the existing test suite. All current tests must still pass. Add new tests as listed in Part 9. `npm test` must pass twice in a row.
11. If something is unclear or conflicts with the code, stop and list it under "Open questions" instead of guessing.

## Step 0: Audit (read only)

Report in 20 lines or fewer:

1. The current `bed.status` handling (manual PATCH, enum values) and every place that deletes property, building, floor, room or bed (these cascade today).
2. The audit service API and how it joins a transaction.
3. `utils/money.js`, any date helper, and how dates are returned in API responses today.
4. The role middleware (`owner`, `staff`, `tenant`) and which routes already use `requireRole`.
5. The current `user` table: can a person with role `tenant` already exist per account, and how is it used.

## Part 1: Data model (new migration)

Create these tables. Every table has `id` BIGINT UNSIGNED PK, `public_id` CHAR(36) unique, `owner_account_id` with a foreign key to owner_account (CASCADE is acceptable only for account closure, see rule 8), `created_at` and `updated_at` as in the existing convention. For the new tables add composite foreign keys so a child's `owner_account_id` must equal its parent's (give each parent a `UNIQUE (id, owner_account_id)` key and reference `(parent_id, owner_account_id)`). Do not retrofit the old tables in this brick, but report how that could be done.

| Table | Columns and rules |
|---|---|
| tenant | name VARCHAR(120), phone VARCHAR(20) in E.164 (use the existing normaliser, Indian rules), email VARCHAR(190) null, emergency_contact_name null, emergency_contact_phone null, notes VARCHAR(500) null, user_id null (future link to a tenant login), status ENUM(active, archived) default active. Unique (owner_account_id, phone). |
| tenancy | tenant_id, room_id BIGINT UNSIGNED NOT NULL (the room or flat, FK to room), bed_id BIGINT UNSIGNED NULL (FK to bed, set only for `per_bed` rooms and NULL for `per_unit` flats; add the composite FK `(bed_id, room_id)` to `bed(id, room_id)` so the bed must belong to the room), start_date DATE, end_date DATE null, rent_paise BIGINT UNSIGNED (agreed rent: for a per_bed room the rent of that bed per month, for a per_unit flat the rent of the whole flat per month), deposit_paise BIGINT UNSIGNED default 0, rent_due_day TINYINT (1 to 28), status ENUM(active, notice, ended), notice_date DATE null, expected_exit_date DATE null, deposit_refund_paise BIGINT UNSIGNED null, deposit_deduction_paise BIGINT UNSIGNED null, deposit_note VARCHAR(255) null, ended_by_user_id null, proration_enabled TINYINT(1) (a snapshot copied at creation, later changes of the property switch never touch existing tenancies), rent_credit_refund_paise BIGINT UNSIGNED null, rent_credit_deduction_paise BIGINT UNSIGNED null, rent_credit_note VARCHAR(255) null. |
| rent_charge | tenancy_id, period CHAR(7) as YYYY-MM, due_date DATE, amount_paise BIGINT UNSIGNED (what is billed), full_amount_paise BIGINT UNSIGNED (the monthly amount before proration), charge_type ENUM(rent, maintenance, food, utility, other) default rent, label VARCHAR(80) null, tenancy_extra_id null (FK to tenancy_extra), source_key BIGINT UNSIGNED NOT NULL default 0 (0 for the rent charge, the tenancy_extra id for an extra, used only for uniqueness because MySQL allows many NULLs in a unique key), billed_days TINYINT UNSIGNED null and period_days TINYINT UNSIGNED null (set only when prorated), note VARCHAR(255) null. Unique (tenancy_id, period, source_key). Manual one off charges (Part 5, item 3) need their own source_key values, choose and document a safe scheme (for example a negative free sequence or a dedicated one off counter). A charge is never deleted. |
| payment | tenancy_id, kind ENUM(rent, deposit, deposit_refund, rent_refund), amount_paise BIGINT UNSIGNED > 0, method ENUM(cash, upi, bank, other), reference VARCHAR(100) null, paid_on DATE, receipt_no INT UNSIGNED (per owner account, strictly increasing, no gaps allowed to be reused), note VARCHAR(255) null, recorded_by_user_id, reverses_payment_id null (set on a reversal row), reversed_by_payment_id null. Payments are immutable after insert except the `reversed_by_payment_id` link. Unique (owner_account_id, receipt_no). |
| payment_allocation | payment_id, rent_charge_id, amount_paise. Records how a rent payment was applied to charges. A reversal creates matching negative effect through its own allocation rows (store reversal allocations as positive rows on the reversal payment and compute net in queries, document the choice). |
| receipt_counter | owner_account_id PK, last_no INT UNSIGNED. Use `SELECT ... FOR UPDATE` inside the payment transaction to take the next number. |
| tenancy_extra | tenancy_id, label VARCHAR(80), charge_type ENUM(maintenance, food, utility, other), amount_paise BIGINT UNSIGNED (fixed monthly amount), prorate TINYINT(1) default 1, status ENUM(active, stopped) default active, stopped_on DATE null. Recurring fixed charges such as maintenance, food or wifi that are billed together with rent every month. Usage based bills (electricity from meter readings) are NOT built here, but they will reuse `rent_charge`, the payment allocation and the proration helper, so keep the helper generic. |
| tenancy_occupant | tenancy_id, full_name VARCHAR(120), relation VARCHAR(40) null, phone VARCHAR(20) null (E.164, Indian rules), id_proof_type VARCHAR(30) null, id_proof_last4 CHAR(4) null (only the last four characters, never store a full ID number), created_at. Co-occupants such as family members or flatmates listed under the primary tenant of a flat. No rent is attached to an occupant. |

Constraints in code and DB where the MySQL version allows:

- One open tenancy per bed, and one open tenancy per whole flat. Open means status `active` or `notice`. Enforce both with two generated columns and two unique indexes (MySQL allows many NULLs in a unique index, so closed rows do not collide): `open_bed_id` = `bed_id` when the row is open, else NULL; `open_unit_room_id` = `room_id` when the row is open and `bed_id` IS NULL, else NULL. If your MySQL version cannot do this, use an equivalent and report which one. Also re-check under a row lock (on the bed for per_bed rooms, on the room for per_unit rooms) inside the transaction.
- Invariants checked in the service and covered by tests: a `per_bed` room needs a `bed_id` that belongs to that room; a `per_unit` flat must have `bed_id` NULL; a flat never gets two open tenancies; a tenant may hold several open tenancies on different beds or flats.
- A tenant can hold several beds at once only if the owner explicitly creates several tenancies. Allow it, but never two open tenancies on the same bed.
- `rent_due_day` 1 to 28 only.

Do not add a DB trigger. Bed status is updated by the service inside the same transaction (Part 3).

### Part 1b: Proration setting and the rules (read before the other parts)

1. Add `property.proration_enabled TINYINT(1) NOT NULL DEFAULT 1` in the migration. It is creatable and updatable through the existing property endpoints (add it to the strict field map as a boolean, audited on change as `{from, to}`). It is returned in property responses. Default is ON.
2. A tenancy snapshots the value at creation (`tenancy.proration_enabled`). `POST /tenancies` also accepts an optional boolean `proration` that overrides the property default for that tenancy only.
3. One shared helper `utils/proration.js` (pure functions, no I/O, unit tested):
   - `daysInMonth(period)`.
   - `prorate(amountPaise, billedDays, periodDays)` returns `floor((amountPaise * billedDays * 2 + periodDays) / (2 * periodDays))`, that is integer arithmetic with half up rounding, never floating point. Document this in a comment. Reject non integer or negative input.
4. Move in rule: when proration is on and `start_date` is after the first day of its month, the first charge of the rent and of every active extra with `prorate = 1` is `prorate(amount, billedDays, daysInMonth)` where `billedDays` counts from `start_date` to the end of that month inclusive. Example: rent 900000 paise, move in on 20 November (30 days), billed days 11, charge `floor((900000 * 11 * 2 + 30) / 60)` = 330000 paise. Move in on the 1st is a full month with no proration fields set. When proration is off the first month is the full amount. Charges for the following months are always the full amount.
5. Move out rule: when proration is on and a tenancy ends before the last day of a month, the charge of the month that contains `end_date` is reduced to `prorate(amount, days from the 1st to end_date inclusive, daysInMonth)`. Charges of later months are never created. An extra with `prorate = 0` keeps its full amount. If the charge was already paid for more than the new amount, the difference becomes advance credit (Part 1c) and is settled in the end of tenancy flow below.
6. Prorating never applies to a deposit.
7. All of this uses IST calendar dates only (rule 5).

### Part 1c: Advance payments (credit)

1. A tenant can pay more than what is currently due, including several months ahead. The part of a rent payment that is not applied to an existing charge stays as unallocated credit on that payment (`unallocated = amount - sum(allocations)`, computed, not stored).
2. The tenancy credit balance is the sum of unallocated amounts of its rent payments that are not reversed.
3. Whenever a charge is created (by the cron job, by the first charge at move in, or manually) the service immediately applies available credit to it in the same transaction, oldest payment first, writing allocation rows. A tenant who paid three months ahead therefore sees the next three charges already `paid` as they are generated.
4. A typo guard: a single rent payment may not push the credit balance above `12 * rent_paise` of the tenancy. Above that it returns 409 with the allowed maximum in the message.
5. Credit never expires and is never silently dropped. It is settled only through the end of tenancy flow (refund or explicit deduction) or consumed by new charges.

## Part 2: Tenants API (owner and staff)

| Method and route | Behaviour |
|---|---|
| POST /api/v1/tenants | Create (name, phone required). Duplicate phone in the account returns 409. |
| GET /api/v1/tenants | List with cursor pagination (`limit` default 25, max 100, `before`), filters `status`, `q` (name or phone prefix), `with_open_tenancy` boolean. Each item includes current open tenancy summary (property name, room name, bed label, rent_paise, status) when present, plus `outstanding_paise`. |
| GET /api/v1/tenants/:tenantId | Detail with tenancies (open and past), outstanding amount, last payment date. |
| PATCH /api/v1/tenants/:tenantId | Whitelisted fields only, with the same rejection style as Brick P0 (`400 field not allowed: x`). |
| POST /api/v1/tenants/:tenantId/archive | Allowed only when the tenant has no open tenancy and zero outstanding. Otherwise 409 with a clear message. No DELETE endpoint exists. |

Use the same strict `parseBody` field map pattern as the property module. Audit actions: `tenant.create`, `tenant.update`, `tenant.archive`.

## Part 3: Tenancy API

| Method and route | Behaviour |
|---|---|
| POST /api/v1/tenancies | Body: tenant_id, room_id (public ids, always required), bed_id (required when the room is `per_bed`, must be omitted for a `per_unit` flat), start_date, rent_paise (optional, resolved as: explicit value, else `bed.rent_paise` for a bed with an override, else `room.base_rent_paise`), deposit_paise (default 0), rent_due_day (default: day of start_date, capped at 28), proration (optional boolean, default taken from the property), extras (optional array of `{label, charge_type, amount_paise, prorate}`, each creates a `tenancy_extra`). In one transaction: lock the bed row (per_bed) or the room row (per_unit), refuse with 409 if an open tenancy exists on that bed or flat, refuse if the bed or room is inactive, insert the tenancy, set `bed.status = 'occupied'` for a per_bed tenancy (a per_unit flat has no beds, its occupancy is derived from its open tenancy), create the first rent charge and the first charge of every extra for the period of `start_date` using the move in rule of Part 1b (prorated or full, due_date from rent_due_day, if the due date is earlier than start_date use start_date), apply any available credit (none on a new tenancy, but call the same function), write the audit row. If `deposit_paise > 0`, the deposit is expected, not received: it becomes received only through a `deposit` payment. |
| GET /api/v1/tenancies | List with cursor pagination and filters `status`, `tenant_id`, `property_id`, `room_id`, `bed_id`. |
| GET /api/v1/tenancies/:tenancyId | Detail including charges (with paid and outstanding per charge), payments, deposit expected and received. |
| PATCH /api/v1/tenancies/:tenancyId | Only `rent_paise` and `rent_due_day` while open. A rent change applies to charges generated from now on, not to existing ones. Audit with from and to. |
| POST /api/v1/tenancies/:tenancyId/notice | Sets status `notice`, `notice_date` (default today IST) and `expected_exit_date`. Bed stays occupied. |
| POST /api/v1/tenancies/:tenancyId/occupants, PATCH and DELETE /api/v1/occupants/:occupantId | Owner or staff. Only for open tenancies on `per_unit` flats (409 for per_bed). The primary tenant plus all occupants must not exceed the flat's `capacity` (maximum occupants), otherwise 409. Strict field map as elsewhere, `id_proof_last4` must be exactly four characters. Occupants may be deleted (they carry no money). Audit `tenancy.occupant_added`, `tenancy.occupant_removed`. Occupants are included in the tenancy detail response. |
| POST /api/v1/tenancies/:tenancyId/end | Owner only. Body: end_date, deposit_deduction_paise (default 0), deposit_refund_paise, deposit_note, rent_credit_deduction_paise (default 0), rent_credit_refund_paise, rent_credit_note. Rules: deposit refund plus deduction must not exceed deposit received minus already refunded. Apply the move out proration rule of Part 1b to the final charge of the rent and of every prorated extra (reduce amounts, never delete charges, stop all extras, stop future generation). Then recalculate the credit balance (it can be larger now because a paid final charge shrank). The rent credit refund plus the deduction must equal the credit balance exactly, otherwise 409 with the credit balance in the message (the owner must decide where every rupee of advance goes). A rent credit refund above 0 is recorded as a `rent_refund` payment, a deposit refund above 0 as a `deposit_refund` payment. Sets status `ended`, `end_date`, `bed.status = 'vacant'`. Outstanding rent does not block ending, it stays as a visible dues balance on the tenant. Everything in one transaction with the audit row. |
| POST /api/v1/tenancies/:tenancyId/move | Out of scope. Moving a tenant to another bed is done by ending and creating a new tenancy. Do not build it. |

Bed status becomes service managed for beds that have an open tenancy: `PATCH /beds/:id` must refuse changing `status` to `vacant` or `occupied` while it conflicts with tenancy state (409 with a clear message). `reserved` stays manual and is only allowed on a bed with no open tenancy.

Audit actions: `tenancy.create`, `tenancy.update`, `tenancy.notice`, `tenancy.end` (also use the reserved names `tenancy.assign` and `tenancy.end` from `audit/actions.js` where they already exist, keep one name per action and remove duplicates).

## Part 4: Delete protection (important)

Because the existing delete endpoints cascade, add protection before any real data exists:

1. `DELETE` of a property, building, floor, room or bed returns `409` with `{error: "has tenancy history, deactivate instead"}` when any tenancy (open or ended) exists anywhere below it. Check with one scoped query per delete, inside the same transaction as the delete.
2. Properties, rooms and beds can be set to `inactive` through the existing PATCH. An inactive bed or room cannot receive a new tenancy.
3. Cover the protection with tests for every one of the five delete routes.

## Part 5: Rent charges (cron job plus manual)

1. New job `rent_generation` in `backend/src/jobs/` (the runner, lock and batch rules from Brick H1 apply). For each open tenancy (status active or notice) and for the current IST month, insert the missing rent charge and the missing charge of every active extra (period YYYY-MM, amounts from the tenancy's current `rent_paise` and the extras, due_date from `rent_due_day` capped to the last day of the month). Later months are always full amounts (proration only applies to the move in month and the move out month, Part 1b). Idempotent through the unique key. Also fill missing earlier periods back to the tenancy's first period, so a missed cron run catches up (the first period uses the move in rule, so catch up must produce the same amount the tenancy creation would have produced). After inserting a charge, apply available credit in the same transaction (Part 1c). Hard limit per run and batches as in the other jobs. Print one log line with counts (charges created, credit applied in paise), no personal data. When credit is applied by the job, write one audit row per tenancy per run with actor null and action `rent.credit_applied`.
2. Replace the stub `invoice_generation` name if it overlaps. Keep `rent_reminders` as a stub (SMS is not built).
3. `POST /api/v1/tenancies/:tenancyId/charges` (owner only): add a one off charge for a period not yet generated, or an `adjustment` by updating an unpaid charge amount through `PATCH /api/v1/charges/:chargeId` (owner only, amount_paise and note, only when the paid amount is 0). Audit `rent.charge_adjusted`.
4. Extras: `POST /api/v1/tenancies/:tenancyId/extras` and `POST /api/v1/extras/:extraId/stop` (owner only) manage recurring extras. A new extra starts billing in the current month, with move in style proration from its start date when proration applies. Stopping sets `stopped_on` and stops future charges, past charges stay. Audit `tenancy.extra_added` and `tenancy.extra_stopped`.
5. Document the cron line in `docs/DEPLOY_MILESWEB.md` (daily, early morning IST, with the note to confirm server time zone).

## Part 6: Payments API

| Method and route | Behaviour |
|---|---|
| POST /api/v1/tenancies/:tenancyId/payments | Owner or staff. Body: kind (rent or deposit), amount_paise, method, paid_on (default today IST, never in the future), reference, note. For `rent`: allocate to the oldest outstanding charges first (rent and extras, oldest due date first), splitting across charges when needed. Any remainder is kept as advance credit on this payment (Part 1c), subject to the typo guard (credit balance above `12 * rent_paise` returns 409 with the allowed maximum). For `deposit`: the total received must not exceed `deposit_paise` on the tenancy. Takes the next receipt number under lock. Writes payment, allocations and the audit row `rent.payment_recorded` in one transaction. Returns the payment with `receipt_no`, `allocated_paise`, `credit_added_paise` and the new tenancy `credit_balance_paise`. |
| GET /api/v1/tenancies/:tenancyId/payments | List. |
| GET /api/v1/payments | Cursor list with filters `from`, `to`, `method`, `kind`, `tenant_id`, `property_id`. |
| GET /api/v1/payments/:paymentId | Detail with allocations. |
| POST /api/v1/payments/:paymentId/reverse | Owner only. Body: reason (required, max 255). Creates a linked reversal payment row (`reverses_payment_id`), reverses the allocations, makes the charges outstanding again, one reversal per payment (second attempt 409), cannot reverse a reversal. Reversing a payment also removes every allocation it made, including allocations to charges that were generated later from its credit, so those charges become outstanding again. Same transaction and audit row `rent.payment_reversed`. A deposit refund and a `rent_refund` can also be reversed only by the owner under the same rule (reversing a `rent_refund` restores the credit). |

Rules:

- The balance of a charge is `amount_paise` minus net allocations. A prorated charge shows `full_amount_paise`, `billed_days` and `period_days` in API responses so the owner can see how the amount was calculated. Status per charge is derived in queries: `paid` (outstanding 0), `partial`, `pending` (outstanding above 0 and due_date on or after today IST), `overdue` (outstanding above 0 and due_date before today IST).
- Two simultaneous payments for the same tenancy (and a payment racing the cron job) must serialise through a row lock on the tenancy. Allocations can never exceed a charge's amount and credit can never be spent twice.
- Receipt numbers are unique and increasing per account even under concurrent requests.

## Part 7: Summary endpoints for the dashboard

All owner and staff, all scoped by account, optional `property_id` filter, month parameter `month=YYYY-MM` (default current IST month).

1. `GET /api/v1/summary/dashboard`: `{ month, occupancy: {beds: {total, occupied, vacant, reserved, percent}, units: {total, occupied, vacant, percent}}, rooms_count (rooms plus flats), rent: {due_paise, collected_paise, pending_paise, overdue_paise, collection_rate_percent}, overdue_tenants_count, advance_credit_paise }`. `advance_credit_paise` is the total unallocated credit across the scope. Collected means net payments of kind `rent` with `paid_on` in the month (cash basis, so an advance counts in the month it was paid, while `due_paise` counts only charges of the month). Due means charges with a period in the month. Overdue and pending are as of today IST.
2. `GET /api/v1/summary/rent-trend?months=6`: array of `{ month, due_paise, collected_paise }`.
3. `GET /api/v1/summary/dues?month=`: the dues list (tenant, bed, charge due date, outstanding, derived status), cursor paginated.
4. All figures are integer paise. Percentages are integers computed from integers (round half up, define it in a comment).
5. Wire `GET /api/v1/activity` (from Part C) unchanged. Do not change its shape.

## Part 8: Permissions summary

- owner: everything.
- staff: create and update tenants, create tenancies, record payments, give notice, read summaries.
- staff cannot: end a tenancy, reverse a payment, adjust or add charges, add or stop extras, change the property proration switch, archive a tenant, read `GET /activity`.
- tenant role: no access to these routes yet (403).

## Part 9: Tests (extend the existing node:test and supertest suite)

Use the `_test` database guard that exists. Cover at least:

0. Proration and advance (highest priority): unit tests of `prorate` including half up rounding, 28, 29, 30 and 31 day months and the 1st day case; move in on the 20th prorates rent and a prorating extra but not an extra with `prorate = 0`; with the property switch off the first month is full; changing the switch does not alter an existing tenancy; the per tenancy override works; move out on the 10th reduces the final charge and stops extras; cron catch up creates the same first amount as creation; an advance of three months leaves the next three generated charges `paid` and `credit_balance_paise` correct at each step; credit is applied oldest payment first; a payment racing the cron job never double spends credit; typo guard at `12 * rent_paise`; reversing an advance payment makes the later charges outstanding again; end of tenancy requires refund plus deduction to equal the credit balance exactly; a paid final month that shrinks after move out turns into credit that must be settled; reversing a `rent_refund` restores credit.
1. Tenant CRUD rules, duplicate phone 409, strict field rejection, archive rules.
2. Dual mode: per_unit flat tenancy (2BHK) creates no bed state change, a second open tenancy on the same flat is refused with 409, five simultaneous creates on one flat give exactly one success, `bed_id` on a flat and a missing `bed_id` on a per_bed room are 400, a bed from another room is refused, flat rent defaults to `room.base_rent_paise`, bed rent override wins over the room rent, occupants add and remove with the capacity limit, occupancy summary reports beds and units separately with correct integer percentages, proration and advance credit behave the same on a flat.
2b. Tenancy create (per_bed): bed becomes occupied, first charge created with the correct due date, rent defaults to the room's base rent, inactive bed refused, second tenancy on the same bed refused, five simultaneous creates for one bed give exactly one success.
3. `PATCH /beds` cannot flip `status` against tenancy state.
4. Notice and end: bed returns to vacant, deposit math limits, refund payment created, outstanding rent remains visible after end, staff gets 403 on end.
5. Charges: `rent_generation` job creates the current month once, a second run creates nothing, it catches up missed months, it stops after the tenancy ended, due day capped on short months (use a February case through the date helper override).
6. Payments: full payment, partial payment across two charges in oldest first order, overpayment becomes advance credit (not an error, except above the typo guard), deposit limit enforced, receipt numbers strictly increasing and unique under 10 simultaneous payments, future `paid_on` refused, reversal restores the balance, double reversal 409, reversing a reversal refused, staff cannot reverse.
7. Derived status around the IST day boundary: with the date helper set to the due date it is `pending`, one day later `overdue`. Include a case where UTC is still the previous day but IST is already the next day.
8. Summary endpoints: every figure matches a hand computed fixture, and `percent` rounding is covered.
9. Tenant isolation for every new route and every id type (tenant, tenancy, charge, payment, bed, property): account B gets 404, nothing changes.
10. Audit: each action writes exactly one row, money and agreement rows are inside the transaction (force an audit insert failure and prove the payment, allocations, receipt number and charge state all roll back), no phone numbers or secrets in rows.
11. Delete protection: all five delete routes return 409 when tenancy history exists below.
12. No code path updates or deletes `payment`, `payment_allocation` or `rent_charge` rows except the allowed `reversed_by_payment_id` link (write a test that scans the repo for forbidden statements, like the audit table test).

Break each important guarantee on purpose once (proration rounding, credit double spend lock, credit equals settlement check, receipt lock, bed lock, delete protection, IST boundary, in-transaction audit) to prove the tests can fail, then restore.

## Verification (stop after this and report)

1. `npm test` passes twice. Print the summary line only. Also run on Node 22.
2. Migration applied on the dev database twice (idempotent), after a backup. Report which MySQL feature you used for the one open tenancy per bed rule and confirm it works on the dev server version (print the version).
3. A live walk through with curl on the dev server using temporary data: create tenant, create tenancy, run the cron job twice, record two payments (one partial), reverse one, give notice, end with a deposit refund, read the dashboard summary. Show the key numbers (paise) after each step. Delete your temporary data afterwards except nothing in `payment`, `rent_charge` or `tenancy` can be deleted by the app, so remove temporary rows with a one off SQL script run against the dev database only, tell me exactly what you deleted.
4. Build and dash scan pass for backend, owner-web, scripts, docs and tests.
5. Update `docs/DEPLOY_MILESWEB.md` (new migration, new cron job, the proration switch and advance rules explained for the owner, new env vars if any) and `PROJECT_BRIEFING.md` (endpoints and tables).
6. Report PASS, FAIL or NOT TESTED for every item with how you tested it.

Then print: files created or changed, the complete endpoint list with request and response shapes (T2 will use it), deferred items, any bug found in existing code, and "Open questions". Do not claim the UI looks correct.

## Out of scope

owner-web screens (Brick T2), SMS and rent reminders, tenant login and tenant app, agreements and document upload, late fees, usage based electricity bills (meter readings), interest on advances, moving a tenant between beds, refunds of rent, GST or invoices PDF, bank reconciliation, soft delete of old tables, retrofitting composite foreign keys on the old tables.
