# CC Prompt: Brick POL1, three polish items (BACKEND + OWNER-WEB)

Builds on T1, T2, U6, PA1 (owner_account.limits_json and feature_flags_json), the activity log and the rate card. Standing rules as in earlier bricks (no em or en dashes, no git, Node 22, integer paise, IST dates, owner_account_id isolation, public UUIDs only, mass-assignment guard, audit in the same transaction, routes in the registry, dev DB backup before a migration, all tests green, 320px held, desktop and mobile parity, efficient report). First check for unused MCP servers and say so.

1. Opening balance retry, idempotent: a stable natural key so a second attempt is a no-op; POST /tenancies/:id/opening-balance/retry re-runs only the missing entries; owner-web shows an inline error and a Retry opening balance button, with success feedback. Tests: concurrent double retry makes one set, retry after a simulated failure completes the ledger, isolation.

2. Activity filter, real data: GET /activity takes property_id (uuid or all), category (All, Tenancy, Rent and charges, Payments and verification, Property and units, Auth and security, from one shared action map), from and to IST dates, q over summary and actor, cursor and limit (cap 100), under strict isolation. Owner-web Activity gets property, category chips, date range (Today, Last 7 days, This month, Custom), search, cursor paging. Tests: each filter, the map, isolation, paging, IST date boundary.

3. Plan limits, friendly: POST /properties, room, bed and tenancy creates enforce Free 10, Pro 100, Enterprise unlimited, limits_json overriding; 403 PLAN_LIMIT_REACHED with { used, limit, plan }; never block reads, payments, receipts or anything for existing tenants. Owner-web: a quiet usage meter and an upgrade modal. Tests: each create blocked, override, Enterprise unlimited, reads and payments open, isolation.

Verify and report: npm test twice, migration twice after backup, a curl walk for each item, guard at 320 and 390, MCP check, files changed, deviations, open questions. Stop.
