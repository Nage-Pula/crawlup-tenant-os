'use strict';

// The committed list of every route of the API and who may call it. tests/routes.test.js compares it with the routes Express really
// has: a route missing here, or an entry with no route, fails the test. Brick P1 (and every later brick) must add its routes here.
//
//   roles    who gets past the login and role checks. 'public' means no login at all. Otherwise a list of owner, staff, tenant.
//            Whoever is not listed must get 401 (not signed in) or 403 (wrong role).
//   body     a VALID sample body (a function of the ids of the first owner), so that the "second owner" check reaches the lookup
//            and gets its 404 instead of a validation 400.
//   bodyIds  body fields that carry an id: a non UUID is a 400 "<field> is invalid", someone else's id is a 404.
//   queryIds query fields that carry an id: same rule (property_id may also be "all").
//   list     the route is a list with a ?limit and a ?before cursor.
//
// Path parameters ending in Id are checked for every route by http/router.js, so they need no entry.

const OS = ['owner', 'staff'];
const ALL = ['owner', 'staff', 'tenant'];
const OWNER = ['owner'];
const TENANT = ['tenant'];
const PUBLIC = ['public'];
// Brick PA1: CrawlUP staff, a principal of their own (a platform token). Never an owner, staff or tenant. tests/platform.test.js checks these routes.
const PLATFORM = ['platform_admin'];

const P = '/api/v1';

module.exports = [
  { method: 'GET', path: '/health', roles: PUBLIC },
  { method: 'GET', path: '/health/db', roles: PUBLIC },

  // The company site lead form (Brick L1): public, honeypot, its own strict limiter. Tested in tests/leads.test.js.
  { method: 'POST', path: `${P}/public/leads`, roles: PUBLIC },
  { method: 'GET', path: `${P}/public/runtime-config`, roles: PUBLIC },
  // WhatsApp Cloud API webhook: public, raw body, outside the app limiter. A GET without the verify token is a 403 by design (refuses403).
  // Tested in tests/whatsapp_webhook.test.js.
  { method: 'GET', path: `${P}/whatsapp/webhook`, roles: PUBLIC, refuses403: true },
  { method: 'POST', path: `${P}/whatsapp/webhook`, roles: PUBLIC },
  // Auth redesign: password first. WhatsApp is sent only by signup/send-code, forgot-password/start, second-factor/send and the platform admin login.
  { method: 'GET', path: `${P}/auth/config`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/login-password`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/second-factor/send`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/second-factor/verify`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/google/verify`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/google/login`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/forgot-password/start`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/forgot-password/reset`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/register`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/signup/send-code`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/signup/use-authenticator`, roles: PUBLIC },
  { method: 'POST', path: `${P}/auth/signup/confirm`, roles: PUBLIC },
  { method: 'PUT', path: `${P}/auth/2fa-method`, roles: OS, body: () => ({ method: 'none' }) },
  { method: 'POST', path: `${P}/auth/authenticator/setup`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/auth/authenticator/confirm`, roles: OS, body: () => ({ code: '123456' }) },
  { method: 'DELETE', path: `${P}/auth/authenticator`, roles: OS },
  { method: 'POST', path: `${P}/auth/google/link`, roles: ALL },
  { method: 'POST', path: `${P}/auth/set-password`, roles: OS },
  { method: 'GET', path: `${P}/auth/security`, roles: OS },
  { method: 'POST', path: `${P}/auth/backup-codes/regenerate`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/auth/revoke-devices`, roles: OS, body: () => ({}) },
  { method: 'GET', path: `${P}/auth/me`, roles: ALL },
  { method: 'POST', path: `${P}/auth/refresh`, roles: ALL },

  { method: 'GET', path: `${P}/account/me`, roles: ALL },
  { method: 'PATCH', path: `${P}/account/me`, roles: OWNER },
  { method: 'GET', path: `${P}/account/usage`, roles: ALL },
  { method: 'GET', path: `${P}/account/whatsapp-bot`, roles: OWNER },
  { method: 'PUT', path: `${P}/account/whatsapp-bot`, roles: OWNER, body: () => ({ enabled: false }) },

  { method: 'GET', path: `${P}/system-logs`, roles: OWNER },
  { method: 'POST', path: `${P}/analytics/track`, roles: ALL, body: () => ({ events: [{ event_type: 'feature_used', feature_key: 'dashboard_view', session_id: 'sess-registry-0001' }] }) },
  { method: 'GET', path: `${P}/analytics/summary`, roles: OS, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/activity`, roles: OWNER, list: true, queryIds: ['property_id'] },

  // The owner's team (Brick U6). Owner only: staff get 403 on every one of these.
  { method: 'GET', path: `${P}/staff`, roles: OWNER },
  { method: 'POST', path: `${P}/staff`, roles: OWNER, body: () => ({ name: 'New Staff', phone: '9876500000' }) },
  { method: 'POST', path: `${P}/staff/:staffId/authenticator`, roles: OWNER, body: () => ({}) },
  { method: 'PATCH', path: `${P}/staff/:staffId`, roles: OWNER, body: () => ({ name: 'Renamed Staff' }) },

  // Tenants, tenancies, payments, dues (Brick T1)
  { method: 'POST', path: `${P}/tenants`, roles: OS },
  { method: 'GET', path: `${P}/tenants`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/tenants/:tenantId`, roles: OS },
  { method: 'PATCH', path: `${P}/tenants/:tenantId`, roles: OS, body: () => ({ name: 'Renamed' }) },
  { method: 'POST', path: `${P}/tenants/:tenantId/archive`, roles: OWNER },
  { method: 'POST', path: `${P}/tenants/:tenantId/restore`, roles: OWNER },
  { method: 'POST', path: `${P}/tenancies`, roles: OS, bodyIds: ['tenant_id', 'room_id', 'bed_id'], body: (ids) => ({ tenant_id: ids.tenantId, room_id: ids.flat2Id, start_date: '2026-03-01', due_day: 1 }) },
  { method: 'GET', path: `${P}/tenancy-defaults`, roles: OS, queryIds: ['room_id', 'bed_id'] },
  { method: 'GET', path: `${P}/tenancies`, roles: OS, list: true, queryIds: ['property_id', 'tenant_id'] },
  { method: 'GET', path: `${P}/tenancies/:tenancyId`, roles: OS },
  { method: 'PATCH', path: `${P}/tenancies/:tenancyId`, roles: OS, body: () => ({ due_day: 5 }) },
  { method: 'GET', path: `${P}/tenancies/:tenancyId/charges`, roles: OS },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/opening-balance/retry`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/rent-change`, roles: OWNER, body: () => ({ new_rent_paise: 1100000, effective_from: '2026-06-01' }) },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/end`, roles: OWNER, body: () => ({ end_date: '2026-03-10', preview: true }) },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/occupants`, roles: OS, body: () => ({ name: 'Visitor' }) },
  { method: 'DELETE', path: `${P}/tenancies/:tenancyId/occupants/:occupantId`, roles: OS },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/extras`, roles: OS, body: () => ({ name: 'Parking', amount_paise: 5000 }) },
  { method: 'PATCH', path: `${P}/tenancies/:tenancyId/extras/:extraId`, roles: OS, body: () => ({ name: 'Garage' }) },
  { method: 'DELETE', path: `${P}/tenancies/:tenancyId/extras/:extraId`, roles: OS },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/payments`, roles: OS, body: () => ({ kind: 'rent', amount_paise: 100, method: 'cash' }) },
  { method: 'GET', path: `${P}/payments`, roles: OS, list: true, queryIds: ['property_id', 'tenancy_id'] },
  { method: 'GET', path: `${P}/payments/:paymentId`, roles: OS },
  { method: 'POST', path: `${P}/payments/:paymentId/reverse`, roles: OWNER, body: () => ({ reason: 'test' }) },
  { method: 'GET', path: `${P}/dues`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'POST', path: `${P}/tenancies/:tenancyId/send-reminder`, roles: OS, body: () => ({}) },

  // Pay links, UPI links and payment submissions (Brick P1). The two public routes need no login at all: the token in the path is the key.
  { method: 'POST', path: `${P}/tenancies/:tenancyId/pay-links`, roles: OS, body: () => ({}) },
  { method: 'GET', path: `${P}/tenancies/:tenancyId/pay-links`, roles: OS },
  { method: 'DELETE', path: `${P}/tenancies/:tenancyId/pay-links`, roles: OS },
  { method: 'GET', path: `${P}/tenancies/:tenancyId/upi-link`, roles: OS },
  { method: 'GET', path: `${P}/payment-submissions`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/payment-submissions/count`, roles: OS, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/payment-submissions/:submissionId`, roles: OS },
  { method: 'GET', path: `${P}/payment-submissions/:submissionId/screenshot`, roles: OS },
  { method: 'POST', path: `${P}/payment-submissions/:submissionId/approve`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/payment-submissions/:submissionId/reject`, roles: OS, body: () => ({ reason: 'not received' }) },
  { method: 'GET', path: `${P}/public/pay/:token`, roles: PUBLIC },
  { method: 'POST', path: `${P}/public/pay/:token/submissions`, roles: PUBLIC, body: () => ({ utr: '123456789012', amount_paise: 100 }) },

  // Utilities and bills (Brick E1). Staff read, enter readings and bills and add a bill to the tenants; the owner changes the settings and undoes a bill.
  { method: 'GET', path: `${P}/properties/:propertyId/utilities`, roles: OS },
  { method: 'PATCH', path: `${P}/properties/:propertyId/utilities`, roles: OWNER, body: () => ({ remove: [] }) },
  { method: 'POST', path: `${P}/properties/:propertyId/utility-bills/generate-fixed`, roles: OWNER, body: () => ({}) },
  { method: 'GET', path: `${P}/utility-accounts/:utilityAccountId/readings`, roles: OS },
  { method: 'POST', path: `${P}/utility-accounts/:utilityAccountId/readings`, roles: OS, body: () => ({ period_ym: '2026-03', curr_reading: 10, prev_reading: 0 }) },
  { method: 'GET', path: `${P}/utility-accounts/:utilityAccountId/pay-link`, roles: OS },
  { method: 'GET', path: `${P}/utility-accounts/:utilityAccountId/split-preview`, roles: OS },
  { method: 'GET', path: `${P}/utility-bills`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'POST', path: `${P}/utility-bills`, roles: OS, bodyIds: ['utility_account_id'], body: (ids) => ({ utility_account_id: ids.govtAccountId, period_ym: '2026-03', amount_paise: 100000 }) },
  { method: 'GET', path: `${P}/utility-bills/count`, roles: OS, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/utility-bills/:utilityBillId`, roles: OS },
  { method: 'PATCH', path: `${P}/utility-bills/:utilityBillId`, roles: OS, body: () => ({ units: 5 }) },
  { method: 'GET', path: `${P}/utility-bills/:utilityBillId/shares`, roles: OS },
  { method: 'GET', path: `${P}/utility-bills/:utilityBillId/file`, roles: OS },
  { method: 'POST', path: `${P}/utility-bills/:utilityBillId/distribute`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/utility-bills/:utilityBillId/reject`, roles: OS, body: () => ({ reason: 'not ours' }) },
  { method: 'POST', path: `${P}/utility-bills/:utilityBillId/reverse`, roles: OWNER, body: () => ({ reason: 'a mistake' }) },

  // Properties, structure, dashboard
  { method: 'POST', path: `${P}/properties`, roles: OWNER },
  { method: 'GET', path: `${P}/properties`, roles: OS },
  { method: 'GET', path: `${P}/properties/:propertyId/structure`, roles: OS },
  { method: 'GET', path: `${P}/properties/:propertyId/config`, roles: OS },
  { method: 'PATCH', path: `${P}/properties/:propertyId/config`, roles: OWNER, body: () => ({ unit_label: 'Unit' }) },
  { method: 'GET', path: `${P}/dashboard`, roles: OS, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/properties/:propertyId`, roles: OS },
  // The rate card (Brick D1): staff read it, only the owner changes it.
  { method: 'GET', path: `${P}/properties/:propertyId/sharing-rents`, roles: OS },
  { method: 'PUT', path: `${P}/properties/:propertyId/sharing-rents`, roles: OWNER, body: () => ({ sharing_rents: [] }) },
  { method: 'GET', path: `${P}/properties/:propertyId/recurring-charges`, roles: OS },
  { method: 'POST', path: `${P}/properties/:propertyId/recurring-charges`, roles: OWNER, body: () => ({ name: 'Food', amount_paise: 250000, basis: 'per_bed' }) },
  { method: 'PATCH', path: `${P}/properties/:propertyId/recurring-charges/:recurringChargeId`, roles: OWNER, body: () => ({ name: 'Mess' }) },
  { method: 'DELETE', path: `${P}/properties/:propertyId/recurring-charges/:recurringChargeId`, roles: OWNER },
  { method: 'PATCH', path: `${P}/properties/:propertyId`, roles: OS, body: () => ({ city: 'Pune' }) },
  { method: 'DELETE', path: `${P}/properties/:propertyId`, roles: OWNER },
  { method: 'POST', path: `${P}/properties/:propertyId/buildings`, roles: OS, body: () => ({ name: 'Annex' }) },
  { method: 'GET', path: `${P}/properties/:propertyId/buildings`, roles: OS },
  { method: 'POST', path: `${P}/properties/:propertyId/meter-groups`, roles: OS, body: () => ({ name: 'Main meter' }) },
  { method: 'GET', path: `${P}/properties/:propertyId/meter-groups`, roles: OS },
  { method: 'PATCH', path: `${P}/buildings/:buildingId`, roles: OS, body: () => ({ name: 'Block B' }) },
  { method: 'DELETE', path: `${P}/buildings/:buildingId`, roles: OS },
  { method: 'POST', path: `${P}/buildings/:buildingId/floors`, roles: OS, body: () => ({ label: 'Top' }) },
  { method: 'GET', path: `${P}/buildings/:buildingId/floors`, roles: OS },
  { method: 'PATCH', path: `${P}/floors/:floorId`, roles: OS, body: () => ({ label: 'Roof' }) },
  { method: 'DELETE', path: `${P}/floors/:floorId`, roles: OS },
  { method: 'POST', path: `${P}/floors/:floorId/rooms`, roles: OS, bodyIds: ['meter_group_id'], body: () => ({ name: '999', sharing_type: 'single', capacity: 1, base_rent_paise: 100 }) },
  { method: 'GET', path: `${P}/floors/:floorId/rooms`, roles: OS },
  { method: 'PATCH', path: `${P}/meter-groups/:meterGroupId`, roles: OS, body: () => ({ name: 'Second meter' }) },
  { method: 'DELETE', path: `${P}/meter-groups/:meterGroupId`, roles: OS },
  { method: 'GET', path: `${P}/rooms/:roomId`, roles: OS },
  { method: 'PATCH', path: `${P}/rooms/:roomId`, roles: OS, bodyIds: ['meter_group_id'], body: () => ({ name: '1000' }) },
  { method: 'DELETE', path: `${P}/rooms/:roomId`, roles: OS },
  { method: 'POST', path: `${P}/rooms/:roomId/beds`, roles: OS, body: () => ({ label: 'Z' }) },
  { method: 'GET', path: `${P}/rooms/:roomId/beds`, roles: OS },
  { method: 'PATCH', path: `${P}/beds/:bedId`, roles: OS, body: () => ({ label: 'Y' }) },
  { method: 'DELETE', path: `${P}/beds/:bedId`, roles: OS },

  // Self hosted OCR (Brick OCR1). Owner and staff. Scans create nothing except the masked agreement text on a tenancy.
  // Bulk import (Brick IM1). Owner only to write, owner and staff to read and download. POST /imports is multipart: the sample body is read
  // before the file is, so the property is looked up first and another account's property_id is a 404.
  // The template has no queryIds entry: it needs a mode as well, so the shared property_id=all check does not fit. import.test.js covers its ids.
  // The tenant app (Brick TA). Host side: the owner switches the app on or off per tenant, owner and staff answer requests.
  { method: 'GET', path: `${P}/tenants/:tenantId/app-access`, roles: OS },
  { method: 'POST', path: `${P}/tenants/:tenantId/app-access/enable`, roles: OWNER, body: () => ({}) },
  { method: 'POST', path: `${P}/tenants/:tenantId/app-access/disable`, roles: OWNER, body: () => ({}) },
  { method: 'POST', path: `${P}/tenants/:tenantId/app-access/invite`, roles: OWNER, body: () => ({}) },
  { method: 'POST', path: `${P}/tenants/:tenantId/app-access/regenerate-password`, roles: OWNER, body: () => ({}) },
  { method: 'POST', path: `${P}/tenants/:tenantId/app-access/send-login-link`, roles: OWNER, body: () => ({}) },
  { method: 'PUT', path: `${P}/tenants/:tenantId/self-edit`, roles: OWNER, body: () => ({ allowed: false }) },
  { method: 'GET', path: `${P}/requests`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/requests/count`, roles: OS },
  { method: 'GET', path: `${P}/requests/:requestId`, roles: OS },
  { method: 'GET', path: `${P}/requests/:requestId/photo`, roles: OS },
  { method: 'POST', path: `${P}/requests/:requestId/reply`, roles: OS, body: () => ({ text: 'We will send someone today.' }) },
  { method: 'POST', path: `${P}/requests`, roles: OS, bodyIds: ['tenancy_id'], body: (ids) => ({ tenancy_id: ids.tenancyId, summary: 'Tap is leaking', priority: 'P2' }) },
  { method: 'POST', path: `${P}/requests/:requestId/messages`, roles: OS, body: () => ({ text: 'We will send someone today.' }) },
  { method: 'POST', path: `${P}/requests/:requestId/status`, roles: OS, body: () => ({ status: 'in_progress' }) },
  // Tenant side: only a tenant login, and only that tenant's own tenancies (tests/tenant_app.test.js). A login with no tenant row linked gets 404.
  { method: 'GET', path: `${P}/me/home`, roles: TENANT },
  { method: 'GET', path: `${P}/me/dues`, roles: TENANT },
  { method: 'GET', path: `${P}/me/rent-history`, roles: TENANT },
  { method: 'GET', path: `${P}/me/pay`, roles: TENANT },
  { method: 'GET', path: `${P}/me/payment-submissions`, roles: TENANT },
  { method: 'POST', path: `${P}/me/payment-submissions`, roles: TENANT },
  { method: 'POST', path: `${P}/me/scan-payment`, roles: TENANT },
  { method: 'GET', path: `${P}/me/payments`, roles: TENANT },
  { method: 'GET', path: `${P}/me/payments/:paymentId`, roles: TENANT },
  { method: 'GET', path: `${P}/me/bills`, roles: TENANT },
  { method: 'GET', path: `${P}/me/bills/:billId/file`, roles: TENANT },
  { method: 'GET', path: `${P}/me/notices`, roles: TENANT },
  { method: 'GET', path: `${P}/me/profile`, roles: TENANT },
  { method: 'PATCH', path: `${P}/me/profile`, roles: TENANT, body: () => ({}) },
  { method: 'POST', path: `${P}/me/password`, roles: TENANT, body: () => ({}) },
  { method: 'GET', path: `${P}/me/requests`, roles: TENANT },
  { method: 'POST', path: `${P}/me/requests`, roles: TENANT },
  { method: 'GET', path: `${P}/me/requests/:requestId`, roles: TENANT },
  { method: 'GET', path: `${P}/me/requests/:requestId/photo`, roles: TENANT },
  { method: 'POST', path: `${P}/me/requests/:requestId/reply`, roles: TENANT, body: () => ({ text: 'Any update?' }) },

  // Platform admin (Brick PA1). Behind PLATFORM_ADMIN_ENABLED. The generic matrix tests skip these: owner, staff and tenant tokens are refused (403), no token is 401.
  { method: 'POST', path: `${P}/platform/auth/login`, roles: PLATFORM },
  { method: 'POST', path: `${P}/platform/auth/forgot-password`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/auth/me`, roles: PLATFORM },
  { method: 'POST', path: `${P}/platform/accounts`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/registrations`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/users`, roles: PLATFORM },
  { method: 'PATCH', path: `${P}/platform/users/:userId`, roles: PLATFORM },
  { method: 'POST', path: `${P}/platform/users/:userId/reset-authenticator`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/accounts`, roles: PLATFORM, list: true },
  { method: 'GET', path: `${P}/platform/accounts/:accountId`, roles: PLATFORM },
  { method: 'PATCH', path: `${P}/platform/accounts/:accountId`, roles: PLATFORM, body: () => ({ plan: 'pro' }) },
  { method: 'GET', path: `${P}/platform/accounts/:accountId/delete-preview`, roles: PLATFORM },
  { method: 'DELETE', path: `${P}/platform/accounts/:accountId`, roles: PLATFORM },
  { method: 'DELETE', path: `${P}/platform/users/:userId`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/logs`, roles: PLATFORM, list: true },
  { method: 'POST', path: `${P}/platform/accounts/:accountId/impersonate`, roles: PLATFORM, body: () => ({ reason: 'support ticket 1' }) },
  { method: 'POST', path: `${P}/platform/impersonation/end`, roles: PLATFORM, body: () => ({}) },
  { method: 'GET', path: `${P}/platform/audit`, roles: PLATFORM, list: true },
  { method: 'GET', path: `${P}/platform/leads`, roles: PLATFORM, list: true },
  { method: 'GET', path: `${P}/platform/stats`, roles: PLATFORM },
  { method: 'GET', path: `${P}/platform/runtime-settings`, roles: PLATFORM },
  { method: 'PUT', path: `${P}/platform/runtime-settings`, roles: PLATFORM, body: () => ({ settings: { TRUSTED_DEVICE_DAYS: '30' } }) },
  { method: 'GET', path: `${P}/platform/runtime-settings/:key/reveal`, roles: PLATFORM },
  { method: 'POST', path: `${P}/platform/runtime-settings/test`, roles: PLATFORM, body: () => ({ target: 'slack' }) },
  { method: 'GET', path: `${P}/platform/analytics/founder-px`, roles: PLATFORM },

  { method: 'GET', path: `${P}/imports/template`, roles: OS },
  { method: 'POST', path: `${P}/imports`, roles: OWNER, bodyIds: ['property_id'], body: (ids) => ({ property_id: ids.propertyId, mode: 'contacts' }) },
  { method: 'GET', path: `${P}/imports`, roles: OS, list: true, queryIds: ['property_id'] },
  { method: 'GET', path: `${P}/imports/:importId`, roles: OS },
  { method: 'GET', path: `${P}/imports/:importId/rows`, roles: OS },
  { method: 'PATCH', path: `${P}/imports/:importId/mapping`, roles: OWNER, body: () => ({ mapping: {} }) },
  { method: 'POST', path: `${P}/imports/:importId/commit`, roles: OWNER, body: () => ({}) },
  { method: 'POST', path: `${P}/imports/:importId/reverse`, roles: OWNER, body: () => ({ reason: 'test' }) },
  { method: 'GET', path: `${P}/imports/:importId/result.csv`, roles: OS },
  { method: 'GET', path: `${P}/imports/:importId/result.xlsx`, roles: OS },
  { method: 'GET', path: `${P}/imports/:importId/errors.csv`, roles: OS },
  // Part 3: properties and rooms imports. POST is multipart: the sample body is kind + property_id.
  { method: 'GET', path: `${P}/structure-imports/template`, roles: OS },
  { method: 'POST', path: `${P}/structure-imports`, roles: OWNER, bodyIds: ['property_id'], body: (ids) => ({ kind: 'rooms', property_id: ids.propertyId }) },
  { method: 'GET', path: `${P}/structure-imports/:importId`, roles: OS },
  { method: 'GET', path: `${P}/structure-imports/:importId/rows`, roles: OS },
  { method: 'PATCH', path: `${P}/structure-imports/:importId/mapping`, roles: OWNER, body: () => ({ mapping: {} }) },
  { method: 'POST', path: `${P}/structure-imports/:importId/commit`, roles: OWNER, body: () => ({}) },
  { method: 'GET', path: `${P}/structure-imports/:importId/result.csv`, roles: OS },
  { method: 'GET', path: `${P}/structure-imports/:importId/result.xlsx`, roles: OS },
  { method: 'GET', path: `${P}/structure-imports/:importId/errors.csv`, roles: OS },

  { method: 'GET', path: `${P}/ocr/status`, roles: OS },
  { method: 'POST', path: `${P}/ocr/scan-payment`, roles: OS, bodyIds: ['tenancy_id'], body: (ids) => ({ tenancy_id: ids.tenancyId }) },
  { method: 'POST', path: `${P}/ocr/scan-id`, roles: OS, body: () => ({}) },
  { method: 'POST', path: `${P}/ocr/scan-bill`, roles: OS, bodyIds: ['utility_account_id'], body: (ids) => ({ utility_account_id: ids.utilityAccountId }) },
  { method: 'GET', path: `${P}/vacancies/upcoming`, roles: OS },
  { method: 'POST', path: `${P}/vacancies`, roles: OS, bodyIds: ['tenancy_id'], body: (ids) => ({ tenancy_id: ids.tenancyId, planned_date: '2026-03-30' }) },
  { method: 'PATCH', path: `${P}/vacancies/:vacancyId`, roles: OS, body: () => ({ action: 'confirm' }) },
  { method: 'POST', path: `${P}/utilities/submeter/scan`, roles: OS, bodyIds: ['room_id'], body: () => ({}) },
  { method: 'POST', path: `${P}/utilities/submeter/bill`, roles: OS, bodyIds: ['scan_id'], body: () => ({ scan_id: require('node:crypto').randomUUID(), current_reading: 10, previous_reading: 0, rate_per_unit: 8 }) },
  { method: 'GET', path: `${P}/reports/monthly-statement`, roles: OWNER, queryIds: ['propertyId'] },
  { method: 'POST', path: `${P}/reports/monthly-statement/send-whatsapp`, roles: OWNER, bodyIds: ['propertyId'], body: () => ({}) },
  { method: 'POST', path: `${P}/ocr/scan-document`, roles: OS, bodyIds: ['tenancy_id'], body: (ids) => ({ tenancy_id: ids.tenancyId }) },
  { method: 'GET', path: `${P}/tenancies/:tenancyId/document-text`, roles: OS },

  // Phase 5 Room Bus. Host: owner and staff read, the owner changes (assets, megaphone, settings). Tenant: an open tenancy only. Tested in tests/room_bus.test.js.
  { method: 'GET', path: `${P}/room-bus/settings`, roles: OS },
  { method: 'PUT', path: `${P}/room-bus/settings`, roles: OWNER, body: () => ({ critical_to_owner: false }) },
  { method: 'GET', path: `${P}/room-bus/rooms/:roomId`, roles: OS },
  { method: 'POST', path: `${P}/room-bus/rooms/:roomId/assets`, roles: OWNER, body: () => ({ label: 'Iron' }) },
  { method: 'PATCH', path: `${P}/room-bus/assets/:assetId`, roles: OWNER, body: () => ({ label: 'Iron box' }) },
  { method: 'POST', path: `${P}/room-bus/broadcast`, roles: OWNER, bodyIds: ['property_id'], body: (ids) => ({ scope: 'all', property_id: ids.propertyId, body: 'Water off at 10 am' }) },
  { method: 'PATCH', path: `${P}/room-bus/posts/:postId`, roles: OWNER, body: () => ({ pinned: false }) },
  { method: 'DELETE', path: `${P}/room-bus/posts/:postId`, roles: OWNER },

  // Sprint 2: the host omnisearch and the notification bell (owner and staff share one bell per account). Tested in tests/sprint2.test.js.
  { method: 'GET', path: `${P}/search`, roles: OS },
  { method: 'GET', path: `${P}/notifications`, roles: OS },
  { method: 'POST', path: `${P}/notifications/mark-all-read`, roles: OS, body: () => ({}) },
  { method: 'PATCH', path: `${P}/notifications/:notificationId`, roles: OS, body: () => ({ is_read: true }) },
  { method: 'GET', path: `${P}/me/room`, roles: TENANT },
  { method: 'PUT', path: `${P}/me/room/status`, roles: TENANT, body: () => ({ status: 'at_room' }) },
  { method: 'POST', path: `${P}/me/room/assets/:assetId/handoff`, roles: TENANT, body: () => ({ preset: 'took_key' }) },
  { method: 'POST', path: `${P}/me/room/messages`, roles: TENANT, body: () => ({ body: 'hi' }) },
  { method: 'POST', path: `${P}/me/room/pings`, roles: TENANT, body: () => ({ message: 'locked out' }) },
  { method: 'POST', path: `${P}/me/room/seen`, roles: TENANT, body: () => ({}) },
];
