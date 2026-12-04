# Sprint 2

What was built, the rules behind it, and the known limits. Tests: `backend/tests/sprint2.test.js` (in the CI gate).

## Migrations
- `0037_notifications.sql`: `owner_notification` (the host bell). Keyed by `account_id`, cascade on account delete. The platform delete (`accountPurge.service.js`) removes it explicitly.
- `0038_sprint2_columns.sql`: `tenancy.last_reminded_at`, `tenant.login_link_sent_at`.

## API
| Route | Who | What |
|---|---|---|
| `GET /search?q=` | owner, staff | Omnisearch, 1 to 60 chars, 5 hits per group: rooms (room, floor label, property), tenants (name, phone), payments to verify (UTR, rupee amount, tenant, "verify"/"pending"), tickets (TKT code or number, summary). |
| `GET /notifications?filter=all\|unread&limit=30` | owner, staff | `{ items, unread_count }`. |
| `PATCH /notifications/:id` `{ is_read }` | owner, staff | Read and unread both work. |
| `POST /notifications/mark-all-read` | owner, staff | |
| `GET /activity` | owner | Now also returns `summary { total, today, payments, tenants, people }` counted on the server over the whole filtered set (not the loaded pages). |
| `POST /tenancies/:id/send-reminder` | owner, staff | Reminds the clicked tenancy and every other ACTIVE tenancy of the same room that owes rent. Answer: `{ sent, notified, targeted, last_reminded_at, reason? }`. A row that owes nothing reminds nobody. |
| `POST /tenants/:id/app-access/send-login-link` | owner | Free form message with an open button inside the 24 hour window, else the login link template; falls back to the template if Meta refuses the free message. Stamps `login_link_sent_at`. Carries no password. |
| `GET /auth/me` | all | Adds `linked { host, tenant }` (same phone on the other side). |
| `/me/*` | tenant | `X-Tenancy-Id` header (or `?tenancy_id`, which wins) picks the stay. Another renter's id is the same 404. |

The bell is filled by: a payment to verify, a new ticket, a tenant reply, the first SLA breach of a ticket, a vacate notice filed on WhatsApp, a critical `@room` alert. A bell row never throws into the request that made it.

## Screens
- Tenant Login (`tenant-web`, served at both `/login-tenant` and `/my/` by nginx) and Platform Login (`/platform`) use the split screen shell `RoleLoginShell` (tenant emerald, platform obsidian indigo and gold). Host Login (`/login-host`) is untouched. `RoleLoginShell.jsx` and `role-login.css` exist in both apps: change both.
- Header: omnisearch (Ctrl/Cmd+K) and notification bell, on a phone as icons beside the property switcher.
- `/rent`: compact green WhatsApp Remind, `Notified` state and `Last notified` stamp kept on the server.
- `/tenants`: `Login Link` button (owner only). For a tenant whose app is off it asks first, switches the app on, and shows the one time password.
- Host as tenant: "Open My Tenant View" in the host account menu, "Open Host Console" in the renter account menu.
- Renter header: stay switcher pill (property and room), "Sign in to another host".

## Limits worth knowing
- Host as tenant works when the renter login is in a DIFFERENT account from the host login (the `user` table is unique on account and phone). A host who is also a renter in their OWN account still gets the "already a team member" 409 when the app is switched on.
- A different host is a different login: the pill offers "Sign in to another host" instead of switching in place.
- The login link message never carries a password (the app only keeps a hash). A first time tenant still gets the password from the one time screen.
