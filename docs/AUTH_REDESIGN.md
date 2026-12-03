# Authentication redesign (migration 0029)

Principle: a WhatsApp message is billed, so it is sent only when it is really needed. Routine login never sends one.

## Where WhatsApp IS sent (and only here)
| Flow | Endpoint | Message |
| --- | --- | --- |
| Signup phone proof (owner or renter), once | POST /auth/signup/send-code | 1 code (purpose verify_phone) |
| Forgot password (owner, staff, renter) | POST /auth/forgot-password/start | 1 code (reset_password), none if the number is known not to be on WhatsApp |
| Second step, only for a person who switched WhatsApp on in Integrations, after a RIGHT password, and only when they pick it | POST /auth/second-factor/send | 1 code (second_factor) |
| Platform admin sign in | POST /platform/auth/login (email, password, authenticator code) | none, no WhatsApp |

Never sent: password login, Google login, a trusted browser, the authenticator second step, a wrong password, an unknown phone. Rate limit: 3 codes per phone per purpose per 15 minutes
(an unknown phone is counted the same way, so the limit leaks nothing). tests/auth_redesign.test.js counts the stubbed WhatsApp calls to prove every line of this table.

## Flows as built
**Host (owner)**
- Signup: Google account (mandatory, GIS ID token, becomes a 20 minute `google_ticket`) → details + password → phone proof: one WhatsApp code; if Meta answers "not on WhatsApp"
  (131026, 131030, 131021) or this server has no WhatsApp, the answer is the authenticator app instead (QR, first right code confirms, 8 recovery codes) → signed in → "Set up
  Google Authenticator now?" (yes: setup + confirm; no: it stays under Integrations). Until the phone is proved the account is `signup_pending` and cannot sign in. The account
  email is the verified Google email.
- Login: phone + password (or Google). Nothing is sent. A new device needs nothing more unless the owner opted into a second step.
- Second step (opt in, Integrations): none / WhatsApp / authenticator / either. After a right password the app answers `second_factor_required` with the methods and a 10 minute
  challenge. Both on: the person chooses. One on: that one. The authenticator and recovery codes cost nothing. "Trust this device 30 days" skips it in that browser.
- Forgot password: WhatsApp code, or the authenticator code (or a recovery code) when WhatsApp cannot reach the number. The code and new password go in one call; the reset
  covers every active login of that phone in that app, ends other sessions and trusted browsers.
- Integrations: Google account (connect), Google Authenticator on/off (off needs the password; refused if the number is not on WhatsApp, because the app is then the recovery),
  second step choice.

**Renter (tenant app, same domain: tenant.crawlup.in/login-tenant → /my/)**
- The owner's "enable" makes the login (`signup_pending`) with a first password. Signing in with it answers `registration_required`; registering = Google account + one WhatsApp
  code (or the authenticator app) + the renter's own password. After that: phone + password, or Google. Forgot password as above. A renter has no second step.
- A renter reads and acts only on their own tenancy (tenant identity is resolved from tenant.user_id, never from the token).

**Platform admin (/platform)**: email + password + the 6 digit code of the admin's authenticator app, in one call. No WhatsApp anywhere in the platform admin flow. A code is spent once
(last_totp_step). Forgot password: POST /platform/auth/forgot-password with the email, an authenticator code and the new password (neutral 401, the same lockout as sign in, a platform_audit row
`admin.password_reset`, or `admin.password_reset_failed`). Migration 0029 only made `totp_secret` optional, it never cleared it, so an admin enrolled before the redesign keeps the same app. To enrol
or re-enrol: `ALLOW_CREATE_PLATFORM_ADMIN=true node src/db/create_platform_admin.js`, enter the email; the new setup key is shown once and saved only after a code from the app is typed.

## Google
- ID token flow: `POST /auth/google/verify` (signup ticket), `/google/login` (returning person), `/google/link` (signed in). Identity is the Google subject id, never the email: an
  email that matches does not sign anyone in, and a Google account is linked only by a signed in person or at signup.
- Keys: `GOOGLE_CLIENT_ID` (public) and `GOOGLE_CLIENT_SECRET` (secret, not used by the ID token flow, stored for a server side code flow later), in Platform > Settings > Sign in with
  Google (wins) or backend/.env. Empty id: the button is hidden and the routes answer 503 google_not_configured. In Google Cloud Console create a Web OAuth client and add
  https://tenant.crawlup.in under Authorized JavaScript origins.
- Existing owners, staff and renters are not forced to link Google (nobody is locked out); they are shown the Connect button in Integrations. New signups need it.

## Authenticator label
Issuer `CrawlUP`. Account label: the email if there is one, else the business name (the renter's own name for a renter) followed by the phone written readably, e.g.
`Green Valley PG (+91 73824 43379)`. Never a lone number. Only the displayed label changed; the secret and the check are untouched.

## Migrations and data
- 0029: user.google_sub / google_email / google_linked_at / phone_verified_at / signup_pending / whatsapp_status; auth_otp_code.purpose gains reset_password, second_factor,
  admin_login; platform_admin.phone and totp_secret optional; system_event_log.tenant_id / user_id / property_id and indexes, source 'platform'. Existing people get signup_pending 0.
  A confirmed authenticator stays a second step (two_factor_method 'totp'); a renter's old 'whatsapp_otp' value is cleared. MySQL 8.4 and MariaDB 10.6 safe, no RANDOM_BYTES.
- Removed: POST /auth/request-otp, /verify-otp, /send-whatsapp-otp, /verify-whatsapp-otp, /login-trusted, /register/confirm. A person with no password yet (staff added with a QR,
  accounts the admin opened) sets one with Forgot password (the QR code works as the proof).

## Logs
Every system_event_log row carries owner_account_id (subscription), tenant_id, user_id, property_id (resolved inside the owner's own account), level, source, route, request_id,
status, duration; unknown values stay NULL. Sentry Logs get the same scope as public ids (subscription_id, user_id, tenant_id, property_id). Platform admin viewer: /platform/logs
(GET /api/v1/platform/logs) with filters subscription, tenant, host/user, property, level, source, text and an IST range, paged, read only, names masked. The owner's own System Logs
screen is unchanged.

## Platform CRUD
List, view, edit (name, plan, status, limits, flags, trial) and delete any subscription. DELETE /platform/accounts/:id needs `confirm: "DELETE <account name>"` and a reason, runs in one
transaction (child tables first), then removes stored files, and writes a platform_audit row (account public id and counts only, no name or phone).
