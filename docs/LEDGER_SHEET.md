# Configurable ledger, Master Sheet, building expenses and POC (migration 0043)

Built 2026-12-04. Tests: `backend/tests/configurable_ledger_expenses.test.js` (in the CI gate in `.github/workflows/deploy.yml`).
The brief called the migration 0042; 0042 was already the reminder schedule, so this is **0043**.

## Charge heads (the sheet's columns)
- `property_charge_head`: per property, `code`, `label`, `billing_mode` (`fixed_monthly`, `variable_monthly`, `meter_ocr`), `default_amount_paise`, `sort_order`, `is_active`.
  Seeded for every property by the migration, and on first use for a new property: Rent, Electricity (meter), Water (variable), Maintenance / WiFi (fixed).
  Rent can be renamed, never switched off. A meter head must be electricity, water or gas (that is how a utility charge finds its column).
- Owner only: `GET/POST /properties/:id/charge-heads`, `PATCH /charge-heads/:id`, `GET /charge-heads/:id/unit-defaults`,
  `PUT /charge-heads/:id/unit-default`, `POST /charge-heads/:id/apply-default`. UI: Property settings > Master Sheet columns, and "Configure columns" on /rent.
- A per-unit amount is a `tenancy_extra` row (`tenancy_extra.charge_head_id`). So monthly billing, allocation, reversal and move out are the existing code, unchanged.
  A fixed head bills the unit every month from the current month; clearing it stops it from next month (charges already made are never rewritten).

## Master Sheet (`/rent` > Master Sheet)
- `GET /rent-sheet?property_id=&month=&months=` (one property, not "all"). One row per unit, one cell per active head, plus Other (only when non zero),
  Prev pending, Total, Balance due. Top bar: billed, collected, pending, and a 6 month trend with the monthly average.
- It is a **view over the real ledger** (`rent_charge` + `payment_allocation`), not a second ledger: a part payment, advance credit, a reversal or a move out
  shows exactly as on the tenant's page. Prev pending = what is unpaid on earlier months and on opening balances.
- `POST /rent-sheet/mark-paid { tenancy_id, month, head_id | "all" }` records a normal rent payment (receipt number, audit row) allocated to that column only;
  "all" settles every unpaid charge up to the month, oldest first, as one payment. Owner and staff.
- `POST /rent-sheet/mark-unpaid` (owner only) reverses the payment the sheet made for that column. If the charge was paid by another payment, or together with other items,
  it answers 409 naming the receipt to reverse from the tenant's history (nothing is changed).
- `POST /rent-sheet/entry { tenancy_id, month, head_id, amount_paise }` types in a variable bill (water) or overrides a month; never below what is paid; 0 voids an unpaid charge.
- `unit_monthly_charge_item` (tenancy, month, head, `rent_charge_id`, amount, `is_paid`, `paid_at`) is rebuilt from the ledger on every sheet read. It is for reports, never read back as the source of money.

## Building expenses and net property profit (`/expenses`, owner only)
- `building_expense_category` (seeded: Electricity, Water, Internet / WiFi, Staff salary, Cleaning, Maintenance and repairs, Property tax, Other), `building_recurring_bill`
  (saved meter or account: USC/SC number, floor, supplier, usual amount), `building_expense`.
- `GET /expenses/summary`: Total collected - Building expenses = Net property profit, category breakdown, 6 month trend and monthly average.
  Collected = rent payments in the month (paid_on) less rent refunds, the same cash basis as the statement.
- Monthly statement: `maintenance_expenses_paise` is now the building expenses of the month (it was a hard 0), new `net_property_profit_paise`, `expense_breakdown`, `monthly_average`;
  the CA PDF and CSV carry them. Net operating income is unchanged in meaning (it also takes off the utility bills of the Utilities module).
  **Log a bill in one place only** (Utilities or Expenses), otherwise the statement counts it twice.

## Primary Contact (POC) and ID proof status
- `tenant.is_primary_contact` and `tenant.id_proof_status` (`pending`, `uploaded`, `verified`). A parent or guardian who does not stay is a person (tenant row) with no stay, flagged POC.
- `/tenants` shows a POC badge and an ID pill; Add tenant and Edit details set both; the Master Sheet row shows them.
- Onboarding form builder has two new optional fields: "Primary Contact (POC)" (yes or no) and "ID proof status". A person on the public form can only say pending or ready (uploaded), never verified.
  An existing tenant is never overwritten by a form, as before.

## Where things are registered
`route_registry.js`, `team/abilities.js` (all owner only routes have a STAFF_CANNOT line), `hardening.test.js` (`unit_monthly_charge_item` is an internal table without a public_id),
`purge.service.js` (tenancy delete removes the items), `accountPurge.service.js`, `tests/helpers/fixtures.js`, `routes.test.js` ids.

## Not browser-checked
Master Sheet, Expenses and Tenants were checked once in headless Chrome at 1280, 360 and 320 px against the local MariaDB (render, Mark all paid, the columns drawer, no console errors).
Edit amount, take a Paid pill back, the expense dialogs and Add tenant fields were not clicked through.
