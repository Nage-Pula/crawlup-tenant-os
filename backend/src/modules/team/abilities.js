'use strict';

// What a staff user can and cannot do, in plain words, in ONE place. The Team screen shows these lines (they travel in the reply of
// GET /staff), and tests/team.test.js checks every line against the route registry (tests/route_registry.js): a "can" line needs
// every listed route to allow staff, a "cannot" line needs every listed route to refuse staff. So the copy cannot drift from the
// real rules. Routes are written without the /api/v1 prefix.

const STAFF_CAN = Object.freeze([
  { text: 'Add tenants', routes: ['POST /tenants'] },
  { text: 'Assign a tenant to a unit or bed', routes: ['POST /tenancies'] },
  { text: 'Record rent payments and share receipts', routes: ['POST /tenancies/:tenancyId/payments'] },
  { text: 'Approve or reject payment claims (UTR) from tenants', routes: ['POST /payment-submissions/:submissionId/approve', 'POST /payment-submissions/:submissionId/reject'] },
  { text: 'Raise and answer tenant tickets (reply and change the status)', routes: ['POST /requests', 'POST /requests/:requestId/reply', 'POST /requests/:requestId/messages', 'POST /requests/:requestId/status'] },
  { text: 'Enter meter readings and bills, and add a utility bill to the tenants', routes: ['POST /utility-accounts/:utilityAccountId/readings', 'POST /utility-bills', 'POST /utility-bills/:utilityBillId/distribute'] },
  { text: 'Scan a sub-meter photo and bill the tenants of the room', routes: ['POST /utilities/submeter/scan', 'POST /utilities/submeter/bill'] },
  { text: 'Add or change a move out notice (confirm, relist, cancel)', routes: ['POST /vacancies', 'PATCH /vacancies/:vacancyId'] },
  { text: 'See the live Room Bus card of a room (shared items, who is in, urgent pings)', routes: ['GET /room-bus/rooms/:roomId', 'GET /room-bus/settings'] },
  { text: 'Search rooms, tenants, payments to verify and tickets from the top bar', routes: ['GET /search'] },
  { text: 'Use the notification bell (see alerts, mark them read or unread)', routes: ['GET /notifications', 'PATCH /notifications/:notificationId', 'POST /notifications/mark-all-read'] },
  { text: 'Edit units, floors and beds, mark a unit inactive, hold a bed', routes: ['POST /floors/:floorId/rooms', 'PATCH /floors/:floorId', 'PATCH /rooms/:roomId', 'PATCH /beds/:bedId'] },
]);

const STAFF_CANNOT = Object.freeze([
  { text: 'Reverse a payment', routes: ['POST /payments/:paymentId/reverse'] },
  { text: 'Change the rent of a tenancy', routes: ['POST /tenancies/:tenancyId/rent-change'] },
  { text: 'End a tenancy', routes: ['POST /tenancies/:tenancyId/end'] },
  { text: 'Archive or restore a tenant', routes: ['POST /tenants/:tenantId/archive', 'POST /tenants/:tenantId/restore'] },
  { text: 'Switch the tenant app on or off for a tenant', routes: ['POST /tenants/:tenantId/app-access/enable', 'POST /tenants/:tenantId/app-access/disable', 'POST /tenants/:tenantId/app-access/invite', 'POST /tenants/:tenantId/app-access/regenerate-password', 'POST /tenants/:tenantId/app-access/send-login-link', 'PUT /tenants/:tenantId/self-edit'] },
  { text: 'Switch the WhatsApp tenant bot on or off, and see what it did', routes: ['GET /account/whatsapp-bot', 'PUT /account/whatsapp-bot'] },
  { text: 'See the Activity log', routes: ['GET /activity'] },
  { text: 'See the System logs', routes: ['GET /system-logs'] },
  { text: 'Change settings (property settings and UPI details)', routes: ['PATCH /properties/:propertyId/config', 'PATCH /account/me'] },
  { text: 'Change the rate card (rent by sharing type, deposit, suggested due day, monthly extras, late fee)', routes: ['PUT /properties/:propertyId/sharing-rents', 'POST /properties/:propertyId/recurring-charges', 'PATCH /properties/:propertyId/recurring-charges/:recurringChargeId', 'DELETE /properties/:propertyId/recurring-charges/:recurringChargeId'] },
  { text: 'Change how utilities are charged, or undo a utility bill that was added', routes: ['PATCH /properties/:propertyId/utilities', 'POST /properties/:propertyId/utility-bills/generate-fixed', 'POST /utility-bills/:utilityBillId/reverse'] },
  { text: 'Add, deactivate or delete a property', routes: ['POST /properties', 'DELETE /properties/:propertyId'] },
  { text: 'Import tenants, rooms and beds from a file, and undo an import', routes: ['POST /imports', 'PATCH /imports/:importId/mapping', 'POST /imports/:importId/commit', 'POST /imports/:importId/reverse', 'POST /structure-imports', 'PATCH /structure-imports/:importId/mapping', 'POST /structure-imports/:importId/commit'] },
  { text: 'See the Monthly statement (the CA PDF and CSV) and send it on WhatsApp', routes: ['GET /reports/monthly-statement', 'POST /reports/monthly-statement/send-whatsapp'] },
  { text: 'Send a building megaphone, edit a room\'s shared items, change the Room Bus settings', routes: ['POST /room-bus/broadcast', 'PATCH /room-bus/posts/:postId', 'DELETE /room-bus/posts/:postId', 'POST /room-bus/rooms/:roomId/assets', 'PATCH /room-bus/assets/:assetId', 'PUT /room-bus/settings'] },
  { text: 'Build the tenant onboarding form and read who filled it', routes: ['GET /onboarding-forms/catalog', 'GET /onboarding-forms', 'POST /onboarding-forms', 'GET /onboarding-forms/:formId', 'PATCH /onboarding-forms/:formId', 'DELETE /onboarding-forms/:formId', 'GET /onboarding-forms/:formId/submissions'] },
  { text: 'Use the WhatsApp hub (templates, send to tenants, tenant bot menu items)', routes: ['GET /whatsapp/status', 'GET /whatsapp/templates', 'POST /whatsapp/templates', 'POST /whatsapp/templates/sync', 'PATCH /whatsapp/templates/:templateId', 'DELETE /whatsapp/templates/:templateId', 'POST /whatsapp/templates/:templateId/submit-meta', 'POST /whatsapp/templates/:templateId/sync', 'POST /whatsapp/broadcast', 'POST /whatsapp/broadcast/preview', 'GET /whatsapp/broadcasts', 'GET /whatsapp/bot-items', 'POST /whatsapp/bot-items', 'PATCH /whatsapp/bot-items/:itemId', 'DELETE /whatsapp/bot-items/:itemId'] },
  { text: 'Connect WhatsApp numbers, create API keys and read the delivery reports', routes: ['GET /whatsapp/connections/config', 'GET /whatsapp/connections', 'POST /whatsapp/connections', 'POST /whatsapp/connections/embedded-signup', 'POST /whatsapp/connections/:connectionId/refresh', 'POST /whatsapp/connections/:connectionId/register', 'POST /whatsapp/connections/:connectionId/default', 'DELETE /whatsapp/connections/:connectionId', 'GET /whatsapp/api-keys', 'POST /whatsapp/api-keys', 'DELETE /whatsapp/api-keys/:keyId', 'GET /whatsapp/messages', 'GET /whatsapp/messages/stats', 'GET /whatsapp/messages/export'] },
  { text: 'Delete a mistaken payment, payment claim, opening balance or utility bill (the balance due is restored)', routes: ['DELETE /payments/:paymentId', 'DELETE /payment-submissions/:submissionId', 'DELETE /ledger/charges/:chargeId', 'DELETE /utility-bills/:utilityBillId'] },
  { text: 'Delete a tenant, a tenancy or a ticket, and delete a property, floor, room or bed together with what is inside it', routes: ['DELETE /tenants/:tenantId', 'DELETE /tenancies/:tenancyId', 'DELETE /requests/:requestId', 'GET /tenants/:tenantId/delete-preview', 'GET /tenancies/:tenancyId/delete-preview', 'GET /properties/:propertyId/delete-preview', 'GET /floors/:floorId/delete-preview', 'GET /rooms/:roomId/delete-preview', 'GET /beds/:bedId/delete-preview'] },
  { text: 'Set up the Master Sheet columns and each unit\'s monthly amounts, and take a Paid mark back', routes: ['GET /properties/:propertyId/charge-heads', 'POST /properties/:propertyId/charge-heads', 'PATCH /charge-heads/:chargeHeadId', 'GET /charge-heads/:chargeHeadId/unit-defaults', 'PUT /charge-heads/:chargeHeadId/unit-default', 'POST /charge-heads/:chargeHeadId/apply-default', 'POST /rent-sheet/mark-unpaid'] },
  { text: 'See and log building expenses and the net property profit', routes: ['GET /expense-categories', 'POST /expense-categories', 'PATCH /expense-categories/:categoryId', 'GET /recurring-bills', 'POST /recurring-bills', 'PATCH /recurring-bills/:recurringBillId', 'GET /expenses/summary', 'GET /expenses', 'POST /expenses', 'PATCH /expenses/:expenseId', 'DELETE /expenses/:expenseId'] },
  { text: 'Manage the team', routes: ['GET /staff', 'POST /staff', 'PATCH /staff/:staffId', 'POST /staff/:staffId/authenticator'] },
]);

function abilitiesForClient() {
  return { can: STAFF_CAN.map((a) => a.text), cannot: STAFF_CANNOT.map((a) => a.text) };
}

module.exports = { STAFF_CAN, STAFF_CANNOT, abilitiesForClient };
