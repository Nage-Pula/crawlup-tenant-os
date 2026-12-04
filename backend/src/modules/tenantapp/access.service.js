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
const { sendTenantLoginLink, sendTenantInviteTemplate, sendTenantLoginWithPassword, sendBotCtaUrl, sendBotText, whatsappConfigured } = require('../auth/whatsapp.sender');
const { compareValue } = require('../../utils/hash');
const { buildTenantLoginUrl, tenantOrigin } = require('../../utils/appUrls');
const { normalizePhone } = require('../../utils/phone');

const ON = ['invited', 'active'];

// password is given only while the tenant is still on the starting password (it is never stored in plain text). The link carries ?phone= so the
// login page opens with the number filled in.
function inviteText(name, password, phone) {
  const first = String(name || '').trim().split(/\s+/)[0] || 'there';
  const url = buildTenantLoginUrl(phone);
  const how = password
    ? `Join the CrawlUP Tenant App with your mobile number and the password ${password} . You will be asked to choose your own password after you sign in.`
    : 'Join the CrawlUP Tenant App with your mobile number and the password your host gave you.';
  return `Hi ${first}, welcome! See your rent, pay and message your host in the CrawlUP Tenant App: ${url} . ${how}`;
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
    app_url: tenantOrigin(),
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
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`, `signup_pending`) VALUES (?, ?, 'tenant', ?, ?, 'active', 0)",
        [userPublic, owner, t.name, t.phone]
      );
      userId = ins.insertId;
      await conn.query('UPDATE `tenant` SET `user_id` = ? WHERE `id` = ? AND `owner_account_id` = ?', [userId, t.id, owner]);
    }
    // A password is made the first time, and for a login that has none yet. An existing one is kept (use regenerate to replace it).
    const [[pw]] = await conn.query('SELECT `password_hash` FROM `user` WHERE `id` = ? AND `owner_account_id` = ?', [userId, owner]);
    let plain = null;
    if (!pw.password_hash) plain = await issuePassword(conn, owner, t, userId, ctx, 'Made a shared sign in password for a tenant');
    // The starting password is deterministic (4 name letters + last 4 phone digits), so while the tenant has not chosen their own it can be shown again.
    else if (t.app_password_shared) {
      const starting = makeSharedPassword(t.name, t.phone);
      if (await compareValue(starting, pw.password_hash)) plain = starting;
    }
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
    invite: { text: inviteText(done.name, done.plain, done.phone), app_url: buildTenantLoginUrl(done.phone) },
    ...(done.plain ? { credentials: { password: done.plain, shown_once: true } } : {}),
  };
}

// Called after a flat, room or bed was given to a tenant (Add stay, Assign, onboarding form, import): switches the tenant app login on right away so the
// host and the tenant can talk at once. Never throws: a tenant with no phone, an archived tenant or a phone that is a team member's login simply stays off.
async function autoEnable(owner, tenantPublicId, ctx) {
  try {
    const [[t]] = await pool.query('SELECT `app_access` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenantPublicId, owner]);
    if (!t || t.app_access === 'invited' || t.app_access === 'active') return { enabled: false, reason: 'already_on' };
    if (t.app_access === 'disabled') return { enabled: false, reason: 'host_disabled' }; // the host switched it off on purpose: never turn it back on silently
    await enable(owner, tenantPublicId, ctx, {});
    return { enabled: true };
  } catch (err) {
    return { enabled: false, reason: err && err.publicMessage ? err.publicMessage : 'failed' };
  }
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
  return { ...(await getAccess(owner, t.public_id)), invite: { text: inviteText(t.name, null, t.phone), app_url: buildTenantLoginUrl(t.phone) } };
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
  return { ...(await getAccess(owner, done.tenantPublic)), invite: { text: inviteText(done.name, done.plain, done.phone), app_url: buildTenantLoginUrl(done.phone) }, credentials: { password: done.plain, shown_once: true } };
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

// POST /tenants/:id/app-access/send-login-link. Sent from the official CrawlUP Tenant Services number (Cloud API), never from the host's phone.
// WhatsApp off or failing is a normal answer (200, sent false, a reason), never an error. Every call sends the app link (with ?phone= so the login page opens
// filled in). While the tenant is still on the starting password (tenant.app_password_shared = 1) the 4 letters + 4 digits password rides in the message; it is
// recomputed here and checked against the stored hash, so a changed or reset password is never sent. Once the tenant chose their own, only the link goes.
// Inside the 24 hour window: a free message with an open button. Outside it: the approved invite template, then the older login templates.
// `initial_password` is still accepted from older clients but ignored: the server decides.
async function sendLoginLink(owner, tenantPublicId, ctx, req, body) {
  const [[t]] = await pool.query('SELECT te.*, p.name AS property_name, (SELECT r0.name FROM `room` r0 WHERE r0.id = ty.room_id) AS room_name FROM `tenant` te LEFT JOIN `tenancy` ty ON ty.tenant_id = te.id AND ty.status = \'active\' LEFT JOIN `property` p ON p.id = ty.property_id WHERE te.`public_id` = ? AND te.`owner_account_id` = ? ORDER BY ty.id DESC LIMIT 1', [pathId(tenantPublicId, 'tenant'), owner]);
  if (!t) throw notFound('tenant');
  if (!ON.includes(t.app_access) || t.status !== 'active') throw propError(409, 'switch the app on for this tenant first');
  const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  for (const k of Object.keys(given)) if (k !== 'initial_password') throw propError(400, `field not allowed: ${String(k).slice(0, 60)}`);
  const password = await startingPasswordOf(owner, t);
  const url = buildTenantLoginUrl(t.phone);
  const base = { ...(await getAccess(owner, t.public_id)), app_url: url, invite: { text: inviteText(t.name, password, t.phone), app_url: url } };
  if (!whatsappConfigured()) return { ...base, sent: false, reason: 'whatsapp_not_configured', message: 'Automatic WhatsApp send starts once WhatsApp is enabled. Share the link and password yourself for now.' };
  const first = String(t.name || '').trim().split(/\s+/)[0] || 'there';
  const sendCtx = req || { ownerAccountId: owner };
  let r; let mode = 'template'; let passwordSent = false;
  if (await require('./ticket.service').inWindow(t.phone)) {
    mode = 'free';
    r = await sendLoginDetails(t.phone, first, url, password, sendCtx);
    passwordSent = Boolean(password && r.sent);
    if (!r.sent) { mode = 'template'; r = null; }
  }
  if (!r) {
    // The approved invite carries no password (Meta UTILITY rules): the tenant taps "Get Login Details" and the webhook answers with the link and password.
    r = await sendTenantInviteTemplate(t.phone, { firstName: first, propertyName: [t.property_name || 'your stay', t.room_name].filter(Boolean).join(' - ') }, sendCtx);
    if (r.sent) mode = 'invite';
    if (!r.sent && password) { r = await sendTenantLoginWithPassword(t.phone, { firstName: first, appUrl: url, password }, sendCtx); passwordSent = Boolean(r.sent); }
    if (!r || !r.sent) r = await sendTenantLoginLink(t.phone, { firstName: first, appUrl: url }, sendCtx);
  }
  if (!r.sent) return { ...base, sent: false, reason: 'whatsapp_failed', message: 'WhatsApp could not send it just now. Try again, or share the link yourself.' };
  await pool.query('UPDATE `tenant` SET `app_invited_at` = UTC_TIMESTAMP(), `login_link_sent_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [t.id, owner]);
  await audit.record(ctx, { action: ACTIONS.TENANT_APP_LOGIN_LINK, entityType: 'tenant', entityPublicId: t.public_id, summary: passwordSent ? 'Sent the tenant app login link and starting password on WhatsApp' : 'Sent the tenant app login link on WhatsApp' });
  return { ...base, ...(await getAccess(owner, t.public_id)), sent: true, mode, password_sent: passwordSent, message: passwordSent ? 'Sent on WhatsApp with the starting password.' : mode === 'invite' ? 'Invite sent. The tenant taps Get Login Details to receive the link and password.' : 'Sent on WhatsApp.' };
}

// The 4 letters + 4 digits starting password, only while the tenant is still on it. It is recomputed and checked against the stored hash, so a changed or
// reset password is never sent. null otherwise.
async function startingPasswordOf(owner, t) {
  if (!t.app_password_shared || !t.user_id) return null;
  const [[u]] = await pool.query("SELECT `password_hash` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant' LIMIT 1", [t.user_id, owner]);
  const starting = makeSharedPassword(t.name, t.phone);
  return u && u.password_hash && await compareValue(starting, u.password_hash) ? starting : null;
}

// The free form login message (inside the 24 hour window): link, mobile and starting password, with an open button. Falls back to plain text.
async function sendLoginDetails(phone, first, url, password, ctx, textFallback = false) {
  const mobile = String(phone).replace(/\D/g, '').slice(-10);
  const text = `Hi ${first}, here are your CrawlUP Tenant App sign in details.\n\nLogin: ${url}\nMobile: ${mobile}\nPassword: ${password || 'use your chosen password, or ask your host to reset it'}\n\n${password ? 'You will choose your own password after you sign in.' : 'Forgot it? Tap Forgot password on the sign in page.'}`;
  const r = await sendBotCtaUrl(phone, { body: text, buttonText: 'Join Tenant App', url }, ctx);
  return r.sent || !textFallback ? r : sendBotText(phone, text, ctx);
}

const LOGIN_TAP = 'get login details';
const isLoginDetailsTap = (m) => {
  if (!m || typeof m !== 'object') return false;
  const said = m.type === 'button' ? (m.button && (m.button.text || m.button.payload))
    : m.type === 'interactive' ? (m.interactive && m.interactive.button_reply && m.interactive.button_reply.title)
    : m.type === 'text' ? (m.text && m.text.body) : '';
  return typeof said === 'string' && said.trim().toLowerCase().replace(/[.!\s]+$/g, '') === LOGIN_TAP;
};

// The tenant tapped "Get Login Details" on the invite template (or typed those words). That opens the 24 hour window, so the link, mobile and starting
// password go straight back. Works whatever the host's WhatsApp bot switch says. Resolves true when the message was ours (even if nothing was sent).
async function handleLoginDetailsTap(m) {
  if (!isLoginDetailsTap(m)) return false;
  try {
    const from = String(m.from || '').replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(from)) return true;
    if (typeof m.id === 'string' && m.id) {
      const [ins] = await pool.query('INSERT IGNORE INTO `webhook_event` (`provider`, `external_id`) VALUES (?, ?)', ['whatsapp', m.id.slice(0, 100)]);
      if (!ins.affectedRows) return true;
    }
    const [[t]] = await pool.query(
      `SELECT te.* FROM \`tenant\` te JOIN \`owner_account\` a ON a.id = te.owner_account_id AND a.status = 'active'
        WHERE te.phone = ? AND te.status = 'active' AND te.app_access IN ('invited','active') ORDER BY te.id DESC LIMIT 1`, [`+${from}`]);
    if (!t) return true;
    const first = String(t.name || '').trim().split(/\s+/)[0] || 'there';
    const password = await startingPasswordOf(t.owner_account_id, t);
    await sendLoginDetails(t.phone, first, buildTenantLoginUrl(t.phone), password, { ownerAccountId: t.owner_account_id }, true);
  } catch (err) {
    console.warn(`login details tap failed name=${err && err.name}`);
  }
  return true;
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

module.exports = { handleLoginDetailsTap, isLoginDetailsTap, autoEnable, regeneratePassword, setSelfEdit, sendLoginLink, accountAllowsEdit, enable, disable, invite, getAccess, onlyEnabledTenants, markTenantSignedIn, inviteText };
