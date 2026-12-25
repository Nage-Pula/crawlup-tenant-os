'use strict';

// Action names stored in activity_log.action. Add new names here, never inline.
const ACTIONS = Object.freeze({
  AUTH_LOGIN_OTP:      'auth.login_otp',
  AUTH_LOGIN_PASSWORD: 'auth.login_password',
  AUTH_PASSWORD_SET:   'auth.password_set',
  AUTH_LOGIN_BACKUP_CODE:   'auth.login_backup_code',
  AUTH_LOGIN_TRUSTED:       'auth.login_trusted_device',
  AUTH_BACKUP_CODES_MADE:   'auth.backup_codes_made',
  AUTH_DEVICES_REVOKED:     'auth.trusted_devices_revoked',
  AUTH_LOGIN_WHATSAPP_OTP:  'auth.login_whatsapp_otp',
  AUTH_2FA_METHOD_SET:      'auth.two_factor_method_set',
  AUTH_LOGIN_GOOGLE:        'auth.login_google',
  AUTH_LOGIN_SECOND_FACTOR: 'auth.login_second_factor',
  AUTH_PASSWORD_RESET:      'auth.password_reset',
  AUTH_SIGNUP_COMPLETE:     'auth.signup_complete',
  AUTH_GOOGLE_LINKED:       'auth.google_linked',
  AUTH_AUTHENTICATOR_ON:    'auth.authenticator_enabled',
  AUTH_AUTHENTICATOR_OFF:   'auth.authenticator_disabled',

  ACCOUNT_UPDATE: 'account.update',

  PROPERTY_CREATE: 'property.create',
  PROPERTY_UPDATE: 'property.update',
  PROPERTY_DELETE: 'property.delete',
  PROPERTY_CONFIG_UPDATE: 'property_config.update',

  BUILDING_CREATE: 'building.create',
  BUILDING_UPDATE: 'building.update',
  BUILDING_DELETE: 'building.delete',

  FLOOR_CREATE: 'floor.create',
  FLOOR_UPDATE: 'floor.update',
  FLOOR_DELETE: 'floor.delete',

  ROOM_CREATE: 'room.create',
  ROOM_UPDATE: 'room.update',
  ROOM_DELETE: 'room.delete',

  BED_CREATE: 'bed.create',
  BED_UPDATE: 'bed.update',
  BED_DELETE: 'bed.delete',

  METER_GROUP_CREATE: 'meter_group.create',
  METER_GROUP_UPDATE: 'meter_group.update',
  METER_GROUP_DELETE: 'meter_group.delete',

  // Brick T1. The money and agreement ones are written with audit.recordStrict inside the same transaction as the change.
  TENANT_CREATE:          'tenant.create',
  TENANT_UPDATE:          'tenant.update',
  TENANT_ARCHIVE:         'tenant.archive',
  TENANCY_ASSIGN:         'tenancy.assign',
  TENANCY_OPENING_APPLIED: 'tenancy.opening_applied',
  TENANCY_UPDATE:         'tenancy.update',
  TENANCY_END:            'tenancy.end',
  TENANCY_RENT_CHANGED:   'tenancy.rent_changed',
  TENANCY_RENT_ESCALATED: 'tenancy.rent_escalated',
  RENT_PAYMENT_RECORDED:  'rent.payment_recorded',
  RENT_PAYMENT_REVERSED:  'rent.payment_reversed',
  DEPOSIT_REFUNDED:       'deposit.refunded',

  // Brick P1: pay links and payment submissions. Never write a token, a token hash or a screenshot key into the text of these rows.
  PAYMENT_SUBMISSION_CREATE:  'payment_submission.create',
  PAYMENT_SUBMISSION_APPROVE: 'payment_submission.approve',
  PAYMENT_SUBMISSION_REJECT:  'payment_submission.reject',
  PAY_LINK_CREATE:            'pay_link.create',
  PAY_LINK_REVOKE:            'pay_link.revoke',

  // Brick OCR1: text read from an agreement. The text itself is never written to the audit trail.
  TENANCY_DOCUMENT_TEXT: 'tenancy.document_text',

  // Brick U6: the owner's team. The summary shows only the last 4 digits of the phone, never the whole number.
  STAFF_CREATE:     'staff.create',
  STAFF_UPDATE:     'staff.update',
  STAFF_DEACTIVATE: 'staff.deactivate',

  // Brick D1: the rate card. property_config changes of the card use the existing property_config.update.
  SHARING_RENT_UPDATE:     'sharing_rent.update',
  RECURRING_CHARGE_UPDATE: 'recurring_charge.update',

  // Brick PA1: what the owner reads when CrawlUP support looks at their account (read only).
  SUPPORT_VIEWED: 'support.viewed',
  SUPPORT_ENDED:  'support.ended',

  // Brick IM1: bulk import. One row per batch, with counts. The tenants and rooms it makes also write their own usual rows.
  IMPORT_COMMITTED: 'import.committed',
  IMPORT_REVERSED:  'import.reversed',
  // Part 3: separate properties and rooms imports. One row per upload, with counts.
  STRUCTURE_IMPORT_COMMITTED: 'import.structure_committed',

  // Brick E1: utilities and bills. A bill reaches tenants only through utility_bill.distributed.
  UTILITY_ACCOUNT_UPDATE:  'utility_account.update',
  METER_READING_CREATE:    'meter_reading.create',
  UTILITY_BILL_CREATE:     'utility_bill.create',
  UTILITY_BILL_UPDATE:     'utility_bill.update',
  UTILITY_BILL_DISTRIBUTED:'utility_bill.distributed',
  UTILITY_BILL_REVERSED:   'utility_bill.reversed',
  UTILITY_BILL_REJECTED:   'utility_bill.rejected',

  // Brick TA: the tenant app. Access is the owner's switch. A request is the tenant's, the reply and the status are the host's. Never write a phone number or the text of a request into these rows.
  TENANT_APP_ENABLE:       'tenant_app.enable',
  TENANT_APP_DISABLE:      'tenant_app.disable',
  TENANT_APP_INVITE:       'tenant_app.invite',
  // Brick TB: the shared sign in password (never written to a row), the tenant self edit choice, a tenant editing their own details, the WhatsApp login link.
  TENANT_APP_PASSWORD:     'tenant_app.password',
  TENANT_APP_LOGIN_LINK:   'tenant_app.login_link',
  TENANT_SELF_EDIT_SET:    'tenant.self_edit_set',
  TENANT_SELF_UPDATE:      'tenant.self_update',
  TENANT_REQUEST_CREATE:   'tenant_request.create',
  TENANT_REQUEST_REPLY:    'tenant_request.reply',
  TENANT_REQUEST_STATUS:   'tenant_request.status',
  // Phase 1 WhatsApp bot: a move out date a tenant gave in the chat. The date is a plain date, never the chat text.
  TENANCY_VACATE_NOTICE:   'tenancy.vacate_notice',
  // Phase 2 vacancy predictor: the owner enters or changes a move out notice (confirm, relist, cancel). Phase 3: a sub meter scan billed to the tenants of a room.
  VACANCY_CREATE:          'vacancy.create',
  VACANCY_UPDATE:          'vacancy.update',
  SUBMETER_BILLED:         'submeter.billed',
  // Phase 5 Room Bus: the owner edits a room's shared items, or sends a building megaphone post. Never the text of a post.
  ROOM_BUS_ASSET:          'room_bus.asset',
  ROOM_BUS_BROADCAST:      'room_bus.broadcast',
  // Sprint 3: the onboarding form (host makes or changes it, a person fills it) and the WhatsApp hub (template, send, bot menu item). Never message text or phone numbers.
  ONBOARDING_FORM:         'onboarding.form',
  ONBOARDING_SUBMIT:       'onboarding.submit',
  WHATSAPP_TEMPLATE:       'whatsapp.template',
  WHATSAPP_BROADCAST:      'whatsapp.broadcast',
  WHATSAPP_BOT_ITEM:       'whatsapp.bot_item',
  WHATSAPP_NUMBER:         'whatsapp.number',
  WHATSAPP_API_KEY:        'whatsapp.api_key',
  // Record deletion (owner only): a mistaken payment, charge, bill, tenant, tenancy, ticket, or a unit or property with what is inside it. Money rows are written strictly, in the same transaction.
  PAYMENT_DELETED:          'payment.deleted_by_owner',
  PAYMENT_SUBMISSION_DELETED: 'payment_submission.deleted_by_owner',
  RENT_CHARGE_DELETED:      'rent_charge.deleted_by_owner',
  UTILITY_BILL_DELETED:     'utility_bill.deleted_by_owner',
  TENANT_DELETED:           'tenant.deleted_by_owner',
  TENANCY_DELETED:          'tenancy.deleted_by_owner',
  TICKET_DELETED:           'tenant_request.deleted_by_owner',
  // Configurable ledger columns (charge heads), Master Sheet entries and building expenses.
  CHARGE_HEAD_CREATE:       'charge_head.create',
  CHARGE_HEAD_UPDATE:       'charge_head.update',
  CHARGE_HEAD_UNIT_DEFAULT: 'charge_head.unit_default',
  SHEET_ENTRY:              'rent_sheet.entry',
  EXPENSE_CATEGORY_CREATE:  'expense_category.create',
  EXPENSE_CATEGORY_UPDATE:  'expense_category.update',
  RECURRING_BILL_CREATE:    'recurring_bill.create',
  RECURRING_BILL_UPDATE:    'recurring_bill.update',
  EXPENSE_CREATE:           'expense.create',
  EXPENSE_UPDATE:           'expense.update',
  EXPENSE_DELETE:           'expense.delete',
});

// Reserved for a later brick. Do not use until the feature exists.
// It is an agreement event: when added, the audit insert must run INSIDE the same transaction as the data change and
// must NOT be swallowed on failure (use audit.recordStrict).
//   agreement.change

const KNOWN = new Set(Object.values(ACTIONS));

module.exports = { ACTIONS, isKnownAction: (name) => KNOWN.has(name) };
