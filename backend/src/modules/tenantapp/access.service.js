'use strict';

// Owner side of the tenant app: who may sign in to it. The login is the existing `user` table (role tenant) linked by tenant.user_id.
//   enable   makes (or wakes) the login of one tenant, state invited. Needs a phone, refuses an archived tenant, refuses a phone that already
//            belongs to a team member of the same account.
//   disable  the login goes inactive at once (its sessions stop within the auth cache window, which is cleared here), state disabled.
//   invite   the same state again and the text the owner sends on WhatsApp. Nothing is sent from here.
// State: not_enabled (never), invited (enabled, no sign in yet), active (signed in at least once), disabled.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const config = require('../../config/env');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId } = require('../../utils/ids');
const { invalidateUser } = require('../../middleware/authCache');
const { notFound, pathId, iso } = require('../tenancy/common');
const { hashValue } = require('../../utils/hash');
const loginThrottle = require('../auth/loginThrottle.service');
const { makeSharedPassword } = require('./sharedPassword');
const { sendTenantLoginLink, sendTenantLoginWithPassword, sendBotCtaUrl, whatsappConfigured } = require('../auth/whatsapp.sender');
const { compareValue } = require('../../utils/hash');

const ON = ['invited', 'active'];

// password is given only on the call that just made it (it is never stored in plain text, so a later invite can not repeat it).
function inviteText(name, password) {
  const first = String(name || '').trim().split(/\s+/)[0] || 'there';
  const url = config.TENANT_APP_URL;
  const how = password
    ? `Sign in with this phone number and the password ${password} . You can change the password after you sign in.`
    : 'Sign in with this phone number and the password your host gave you.';
  return url
    ? `Hi ${first}, you can now see your rent, pay and send requests to your host in the CrawlUP renter app: ${url} . ${how} The first time, you will confirm your number on WhatsApp, link your Google account and choose your own password.`
    : `Hi ${first}, you can now see your rent, pay and send requests to your host in the CrawlUP renter app. ${how}`;
}

async function accountAllowsEdit(owner, db = pool) {
  const [[a]] = await db.query('SELECT `allow_tenant_edit` FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  return Boolean(a && a.allow_tenant_edit);
}

function view(row, accountOn) {
  const choice = Boolean(row.self_edit_allowed);
  return {
    app_access: row.app_access, app_invited_at: row.app_invited_at ? iso(row.app_invited_at) : null, login_link_sent_at: row.login_link_sent_at ? iso(row.login_link_sent_at) : null, can_sign_in: ON.includes(row.app_access) && row.status === 'active',
    password_shared: Boolean(row.app_password_shared),
    whatsapp: { configured: whatsappConfigured() },
    app_url: config.TENANT_APP_URL || null,
    self_edit: { account_enabled: Boolean(accountOn), choice, allowed: Boolean(accountOn) && choice },
  };
}

// A fresh shared password for a locked tenant row, hashed into user.password_hash. Returns the plain text once. Runs inside the caller's transaction.
async function issuePassword(conn, owner, tenant, userId, ctx, summary) {
  const plain = makeSharedPassword(tenant.name, tenant.phone);
  const hash = await hashValue(plain);
  await conn.query("UPDATE `user` SET `password_hash` = ?, `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant'", [hash, userId, owner]);
  await conn.query('UPDATE `tenant` SET `app_password_shared` = 1 WHERE `id` = ? AND `owner_account_id` = ?', [tenant.id, owner]);
  await audit.recordStrict(ctx, { action: ACTIONS.TENANT_APP_PASSWORD, entityType: 'tenant', entityPublicId: tenant.public_id, summary }, conn);
  return plain;
}

function boolOpt(v) {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw propError(400, 'allow_self_edit must be true or false');
  return v;
}

// The owner's per tenant choice. true needs the account switch (Settings) to be on.
async function applySelfEdit(conn, owner, t, allowed, ctx) {
  if (allowed === undefined) return;
  if (allowed && !(await accountAllowsEdit(owner, conn))) throw propError(409, 'turn on "Let tenants edit their details" in Settings first');
  if (Boolean(t.self_edit_allowed) === allowed) return;
  await conn.query('UPDATE `tenant` SET `self_edit_allowed` = ? WHERE `id` = ? AND `owner_account_id` = ?', [allowed ? 1 : 0, t.id, owner]);
  await audit.recordStrict(ctx, {
    action: ACTIONS.TENANT_SELF_EDIT_SET, entityType: 'tenant', entityPublicId: t.public_id,
    summary: allowed ? 'Allowed a tenant to edit their own details' : 'Stopped a tenant from editing their own details',
    changes: { self_edit_allowed: { from: Boolean(t.self_edit_allowed), to: allowed } },
  }, conn);
}

async function lockTenant(conn, owner, tenantPublicId) {
  const [[row]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!row) throw notFound('tenant');
  return row;
}

async function getAccess(owner, tenantPublicId) {
  const [[row]] = await pool.query('SELECT `app_access`, `app_invited_at`, `login_link_sent_at`, `status`, `app_password_shared`, `self_edit_allowed` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!row) throw notFound('tenant');
  return { tenant_app: view(row, await accountAllowsEdit(owner)) };
}

async function enable(owner, tenantPublicId, ctx, body) {
  const wantEdit = boolOpt(body && typeof body === 'object' ? body.allow_self_edit : undefined);
  const done = await withTransaction(async (conn) => {
    const t = await lockTenant(conn, owner, tenantPublicId);
    if (t.status !== 'active') throw propError(409, 'an archived tenant can not use the app, restore the tenant first');
    if (!t.phone) throw propError(409, 'this tenant has no phone number, add one first');
    let userId = t.user_id;
    let userPublic;
    if (userId) {
      await conn.query("UPDATE `user` SET `status` = 'active', `name` = ? WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant'", [t.name, userId, owner]);
      const [[u]] = await conn.query('SELECT `public_id` FROM `user` WHERE `id` = ? AND `owner_account_id` = ?', [userId, owner]);
      userPublic = u.public_id;
    } else {
      const [[clash]] = await conn.query('SELECT `id` FROM `user` WHERE `owner_account_id` = ? AND `phone` = ? LIMIT 1', [owner, t.phone]);
      if (clash) throw propError(409, 'this phone number already signs in as a member of your team, so it can not also be a tenant login');
      userPublic = newPublicId();
      const [ins] = await conn.query(
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`, `signup_pending`) VALUES (?, ?, 'tenant', ?, ?, 'active', 1)",
        [userPublic, owner, t.name, t.phone]
      );
      userId = ins.insertId;
      await conn.query('UPDATE `tenant` SET `user_id` = ? WHERE `id` = ? AND `owner_account_id` = ?', [userId, t.id, owner]);
    }
    // A password is made the first time, and for a login that has none yet. An existing one is kept (use regenerate to replace it).
    const [[pw]] = await conn.query('SELECT `password_hash` FROM `user` WHERE `id` = ? AND `owner_account_id` = ?', [userId, owner]);
    let plain = null;
    if (!pw.password_hash) plain = await issuePassword(conn, owner, t, userId, ctx, 'Made a shared sign in password for a tenant');
    await applySelfEdit(conn, owner, t, wantEdit, ctx);
    const next = t.app_access === 'active' ? 'active' : 'invited';
    await conn.query('UPDATE `tenant` SET `app_access` = ?, `app_invited_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [next, t.id, owner]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANT_APP_ENABLE, entityType: 'tenant', entityPublicId: t.public_id,
      summary: 'Let a tenant sign in to the tenant app', changes: { app_access: { from: t.app_access, to: next } },
    }, conn);
    return { userPublic, tenantPublic: t.public_id, name: t.name, plain, phone: t.phone };
  });
  invalidateUser(done.userPublic);
  await loginThrottle.reset(done.phone);
  return {
    ...(await getAccess(owner, done.tenantPublic)),
    invite: { text: inviteText(done.name, done.plain), app_url: config.TENANT_APP_URL || null },
    ...(done.plain ? { credentials: { password: done.plain, shown_once: true } } : {}),
  };
}

async function disable(owner, tenantPublicId, ctx) {
  const done = await withTransaction(async (conn) => {
    const t = await lockTenant(conn, owner, tenantPublicId);
    let userPublic = null;
    if (t.user_id) {
      await conn.query("UPDATE `user` SET `status` = 'inactive' WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant'", [t.user_id, owner]);
      const [[u]] = await conn.query('SELECT `public_id` FROM `user` WHERE `id` = ?', [t.user_id]);
      userPublic = u ? u.public_id : null;
      await conn.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [t.user_id]);
    }
    if (t.app_access !== 'not_enabled') {
      await conn.query("UPDATE `tenant` SET `app_access` = 'disabled' WHERE `id` = ? AND `owner_account_id` = ?", [t.id, owner]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANT_APP_DISABLE, entityType: 'tenant', entityPublicId: t.public_id,
        summary: 'Switched off the tenant app for a tenant', changes: { app_access: { from: t.app_access, to: 'disabled' } },
      }, conn);
    }
    return { userPublic, tenantPublic: t.public_id };
  });
  if (done.userPublic) invalidateUser(done.userPublic);
  return getAccess(owner, done.tenantPublic);
}

async function invite(owner, tenantPublicId, ctx, body) {
  const wantEdit = boolOpt(body && typeof body === 'object' ? body.allow_self_edit : undefined);
  const [[t]] = await pool.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!t) throw notFound('tenant');
  if (!ON.includes(t.app_access) || t.status !== 'active') throw propError(409, 'switch the app on for this tenant first');
  await withTransaction((conn) => applySelfEdit(conn, owner, t, wantEdit, ctx));
  await pool.query('UPDATE `tenant` SET `app_invited_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [t.id, owner]);
  await audit.record(ctx, { action: ACTIONS.TENANT_APP_INVITE, entityType: 'tenant', entityPublicId: t.public_id, summary: 'Prepared the tenant app invite for a tenant' });
  return { ...(await getAccess(owner, t.public_id)), invite: { text: inviteText(t.name), app_url: config.TENANT_APP_URL || null } };
}

// POST /tenants/:id/app-access/regenerate-password. A new shared password, shown once. The old one stops working at once.
async function regeneratePassword(owner, tenantPublicId, ctx) {
  const done = await withTransaction(async (conn) => {
    const t = await lockTenant(conn, owner, tenantPublicId);
    if (!ON.includes(t.app_access) || t.status !== 'active' || !t.user_id) throw propError(409, 'switch the app on for this tenant first');
    const plain = await issuePassword(conn, owner, t, t.user_id, ctx, 'Made a new shared sign in password for a tenant');
    const [[u]] = await conn.query('SELECT `public_id` FROM `user` WHERE `id` = ? AND `owner_account_id` = ?', [t.user_id, owner]);
    return { plain, userPublic: u.public_id, tenantPublic: t.public_id, name: t.name, phone: t.phone };
  });
  invalidateUser(done.userPublic);
  await loginThrottle.reset(done.phone);
  return { ...(await getAccess(owner, done.tenantPublic)), invite: { text: inviteText(done.name, done.plain), app_url: config.TENANT_APP_URL || null }, credentials: { password: done.plain, shown_once: true } };
}

// PUT /tenants/:id/self-edit { allowed }. The owner's per tenant choice, any time.
async function setSelfEdit(owner, tenantPublicId, body, ctx) {
  const allowed = boolOpt(body && typeof body === 'object' ? body.allowed : undefined);
  if (allowed === undefined) throw propError(400, 'allowed is required (true or false)');
  await withTransaction(async (conn) => {
    const t = await lockTenant(conn, owner, tenantPublicId);
    await applySelfEdit(conn, owner, t, allowed, ctx);
  });
  return getAccess(owner, tenantPublicId);
}

// POST /tenants/:id/app-access/send-login-link { initial_password? }. WhatsApp off or failing is a normal answer (200, sent false, a reason), never an error.
// Every call sends the app link. The FIRST time (the app was just switched on, the tenant has never signed in) the caller may pass the starting password it
// just got from enable: it is checked against the stored hash (so a wrong or old value is simply not sent) and, only while the tenant is still `invited`,
// goes in the same WhatsApp message with a prompt to change it after signing in. An existing password is never touched or revealed: later calls send the link only.
async function sendLoginLink(owner, tenantPublicId, ctx, req, body) {
  const [[t]] = await pool.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!t) throw notFound('tenant');
  if (!ON.includes(t.app_access) || t.status !== 'active') throw propError(409, 'switch the app on for this tenant first');
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  for (const k of Object.keys(given)) if (k !== 'initial_password') throw propError(400, `field not allowed: ${String(k).slice(0, 60)}`);
  let password = null;
  if (given.initial_password !== undefined) {
    if (typeof given.initial_password !== 'string' || given.initial_password.length < 4 || given.initial_password.length > 100) throw propError(400, 'initial_password is not valid');
    if (t.app_access === 'invited' && t.user_id) {
      const [[u]] = await pool.query("SELECT `password_hash` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant' LIMIT 1", [t.user_id, owner]);
      if (u && u.password_hash && await compareValue(given.initial_password, u.password_hash)) password = given.initial_password;
    }
  }
  const base = { ...(await getAccess(owner, t.public_id)), app_url: config.TENANT_APP_URL || null, invite: { text: inviteText(t.name), app_url: config.TENANT_APP_URL || null } };
  if (!config.TENANT_APP_URL) return { ...base, sent: false, reason: 'app_url_missing', message: 'The tenant app link is not set up on this server yet.' };
  if (!whatsappConfigured()) return { ...base, sent: false, reason: 'whatsapp_not_configured', message: 'Automatic WhatsApp send starts once WhatsApp is enabled. Share the link and password yourself for now.' };
  const first = String(t.name || '').trim().split(/\s+/)[0] || 'there';
  const sendCtx = req || { ownerAccountId: owner };
  // Inside the 24 hour window the tenant's own message opened, the link goes free (a message with an open button). Outside it, as the approved login link template.
  let r; let mode = 'template'; let passwordSent = false;
  if (await require('./ticket.service').inWindow(t.phone)) {
    mode = 'free';
    const text = password
      ? `Hi ${first}, welcome to your CrawlUP renter app. Sign in with this phone number and the password ${password} . Please change this password after you sign in (Profile, Change password).`
      : `Hi ${first}, here is your CrawlUP renter app. Sign in with this phone number and the password your host gave you. Forgot it? Tap Forgot password on the sign in page.`;
    r = await sendBotCtaUrl(t.phone, { body: text, buttonText: 'Open CrawlUP', url: config.TENANT_APP_URL }, sendCtx);
    passwordSent = Boolean(password && r.sent);
    if (!r.sent) { mode = 'template'; r = null; }
  }
  if (!r) {
    // Outside the window (or the free message was refused): the password rides along only in the approved password template. Without it, the plain link goes
    // and the host shares the password from the one time screen.
    if (password) {
      r = await sendTenantLoginWithPassword(t.phone, { firstName: first, appUrl: config.TENANT_APP_URL, password }, sendCtx);
      passwordSent = Boolean(r.sent);
    }
    if (!r || !r.sent) r = await sendTenantLoginLink(t.phone, { firstName: first, appUrl: config.TENANT_APP_URL }, sendCtx);
  }
  if (!r.sent) return { ...base, sent: false, reason: 'whatsapp_failed', message: 'WhatsApp could not send it just now. Share the link yourself, or try again.' };
  await pool.query('UPDATE `tenant` SET `app_invited_at` = UTC_TIMESTAMP(), `login_link_sent_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [t.id, owner]);
  await audit.record(ctx, { action: ACTIONS.TENANT_APP_LOGIN_LINK, entityType: 'tenant', entityPublicId: t.public_id, summary: passwordSent ? 'Sent the tenant app login link and starting password on WhatsApp' : 'Sent the tenant app login link on WhatsApp' });
  return { ...base, ...(await getAccess(owner, t.public_id)), sent: true, mode, password_sent: passwordSent, message: passwordSent ? 'Sent on WhatsApp with the starting password.' : 'Sent on WhatsApp.' };
}

// Of the matches (users of role tenant), those whose tenant row is active and switched on. Used by every tenant sign in.
async function onlyEnabledTenants(matches, db = pool) {
  const ids = matches.filter((m) => m.user.role === 'tenant').map((m) => m.user.id);
  if (ids.length === 0) return [];
  const [rows] = await db.query("SELECT `user_id` FROM `tenant` WHERE `user_id` IN (?) AND `status` = 'active' AND `app_access` IN ('invited','active')", [ids]);
  const ok = new Set(rows.map((r) => r.user_id));
  return matches.filter((m) => m.user.role === 'tenant' && ok.has(m.user.id));
}

async function markTenantSignedIn(userPublicId) {
  await pool.query("UPDATE `tenant` te JOIN `user` u ON u.id = te.user_id SET te.app_access = 'active' WHERE u.public_id = ? AND te.app_access = 'invited'", [userPublicId]);
}

module.exports = { regeneratePassword, setSelfEdit, sendLoginLink, accountAllowsEdit, enable, disable, invite, getAccess, onlyEnabledTenants, markTenantSignedIn, inviteText };
