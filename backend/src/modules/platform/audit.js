'use strict';

// The platform audit log. Append only: this file only INSERTs and SELECTs, and no other file touches the table.
// Meta holds public ids and plain facts, never a name, phone, email, secret or numeric id.

const pool = require('../../db/pool');
const { newPublicId } = require('../../utils/ids');

const ACTIONS = Object.freeze({
  LOGIN: 'admin.login', LOGIN_FAILED: 'admin.login_failed', PASSWORD_RESET: 'admin.password_reset', PASSWORD_RESET_FAILED: 'admin.password_reset_failed',
  ACCOUNTS_LISTED: 'accounts.listed', ACCOUNT_OPENED: 'account.opened', ACCOUNT_CREATED: 'account.created', ACCOUNT_UPDATED: 'account.updated',
  AUDIT_VIEWED: 'audit.viewed', STATS_VIEWED: 'stats.viewed', LEADS_VIEWED: 'leads.viewed',
  IMPERSONATION_STARTED: 'impersonation.started', IMPERSONATION_ENDED: 'impersonation.ended', IMPERSONATION_REQUEST: 'impersonation.request',
  IMPERSONATION_DENIED: 'impersonation.denied',
  SETTINGS_VIEWED: 'settings.viewed', SETTINGS_REVEALED: 'settings.revealed', SETTINGS_UPDATED: 'settings.updated', SETTINGS_TESTED: 'settings.tested',
  REGISTRATIONS_VIEWED: 'registrations.viewed', USERS_VIEWED: 'users.viewed', USER_UPDATED: 'user.updated', ACCOUNT_DELETED: 'account.deleted', USER_CASCADE_DELETED: 'platform.user_cascade_deleted', LOGS_VIEWED: 'logs.viewed', RECORDS_VIEWED: 'records.viewed', RECORD_DELETED: 'platform.record_deleted', AUTHENTICATOR_RESET: 'user.authenticator_reset',
  TEMPLATES_VIEWED: 'templates.viewed', TEMPLATE_CREATED: 'template.created', TEMPLATE_UPDATED: 'template.updated', TEMPLATE_SUBMITTED: 'template.submitted', TEMPLATE_SYNCED: 'template.synced', TEMPLATE_ACTIVATED: 'template.activated', TEMPLATE_DELETED: 'template.deleted',
});

async function record(db, { adminId = null, action, targetAccountId = null, targetUserId = null, reason = null, meta = null }) {
  await (db || pool).query(
    'INSERT INTO `platform_audit` (`public_id`, `admin_id`, `action`, `target_account_id`, `target_user_id`, `reason`, `meta`) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [newPublicId(), adminId, action, targetAccountId, targetUserId, reason ? String(reason).slice(0, 200) : null, meta ? JSON.stringify(meta) : null]
  );
}

// For reads and logins: a lost line is logged by code and the request carries on.
async function recordSoft(db, entry) {
  try { await record(db, entry); } catch (err) { console.error(`platform audit failed action=${entry.action} code=${err.code || err.name}`); }
}

module.exports = { ACTIONS, record, recordSoft };
