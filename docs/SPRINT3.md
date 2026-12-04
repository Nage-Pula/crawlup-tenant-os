# Sprint 3

Tests: `backend/tests/sprint3.test.js` (in the CI gate). Migrations `0039_onboarding_forms.sql`, `0040_whatsapp_module.sql`. Next migration: 0041.

## First time login link
`POST /tenants/:id/app-access/send-login-link` takes an optional `{ initial_password }`. The host screen passes the password that `enable` just made. The server checks it against the stored hash and only while the tenant is still `invited`, then sends link + password + "change it after you sign in": free message inside the 24h window, else the template `WHATSAPP_LOGIN_PASSWORD_TEMPLATE_NAME` (optional setting, {{1}} name, {{2}} link, {{3}} password). Without that template only the plain link goes out (`password_sent: false`) and the host shares the one time screen. An existing password is never reset or revealed.

## Onboarding forms
Owner: `/onboarding-forms` (catalog, CRUD, submissions). Public: `GET/POST /api/v1/public/join/:slug`, rate limited, one submit. Page `/join/:slug` (outside the auth gate; the query key `public-join` is whitelisted in App.jsx).
- The tenant row is made at once (badge "Onboarded via Form", bell row `onboarding`). A free room or bed plus a move-in date creates the stay; otherwise `pending_stay` and the request is kept for the host (Tenants > "Joined through your form").
- A phone that already exists in the account is matched and never overwritten (only empty columns are filled). The same phone can not submit the same form twice, and no route reads or edits a submission.
- ID number: only the last 4 characters are kept (as `tenant.id_last4`); the payload copy never holds the whole number.
- Agreed rent is a value the host sets in the builder (read only to the submitter). Deposit paid and UTR land in the tenant notes for the host to verify, no payment is recorded.
- Host edits: Tenants > Profile > Edit details (all tenant fields); the renter app `/me/profile` shows them as `details`. Room, bed and rent changes still use Assign a unit and Change rent.

## WhatsApp hub (`/whatsapp`, owner only)
- Templates with `{{tenant_name}} {{room_number}} {{property_name}} {{due_amount}} {{upi_id}}`. Mode `meta` can be submitted to Meta (`POST /{WABA}/message_templates`, variables become {{1}}...) and synced.
- Send: audiences all / property / floor / rooms / overdue / one tenant / phones. Preview shows window vs template counts and an estimated cost (fixed rates in hub.service.js, utility 46 paise, marketing 78 paise). Outside the window only an APPROVED Meta template reaches a person; others are "not reached".
- Bot menu: host rows (WiFi, food, rules...) for the account, a property or a room; under "More / House Info" or up to 4 in the main menu.

## Limits
- Max 300 recipients per send, 30 forms, 50 templates, 30 bot items per account.
- Sends run in the request (no queue); delivery receipts are not tracked per recipient.
