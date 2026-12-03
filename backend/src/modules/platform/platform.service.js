'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { isUuid } = require('../../utils/ids');
const { queryLimit, queryText, queryEnum, single } = require('../tenancy/validate');
const authCache = require('../../middleware/authCache');
const auditService = require('../audit/audit.service');
const { ACTIONS: APP_ACTIONS } = require('../audit/actions');
const session = require('./session');
const pa = require('./audit');
const { SERVICES: LEAD_SERVICES } = require('../payments_p1/leads.service');

const n = Number;
const PLANS = ['free', 'trial', 'pro', 'enterprise'];
const STATUSES = ['active', 'suspended'];
const FLAGS = ['bulk_import', 'ocr', 'utilities', 'pay_links'];
const LIMITS = ['max_properties', 'max_units', 'max_staff'];
const iso = (v) => (v ? (v instanceof Date ? v.toISOString() : new Date(v).toISOString()) : null);
const json = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
const notFound = (what = 'account') => propError(404, `${what} not found`);
// What the platform may know about how a person signs in: yes or no facts, never a hash, secret or id.
const authFacts = (u) => ({
  signup_pending: Number(u.signup_pending) === 1, google_linked: Number(u.google_linked) === 1, phone_verified: Boolean(u.phone_verified_at),
  whatsapp_status: u.whatsapp_status, second_step: u.two_factor_method || null,
});
const maskPhone = (p) => (p ? `${'*'.repeat(Math.max(0, String(p).length - 4))}${String(p).slice(-4)}` : null);

async function accountByPublic(publicId, db = pool) {
  if (!isUuid(publicId)) throw notFound();
  const [[a]] = await db.query('SELECT * FROM `owner_account` WHERE `public_id` = ? LIMIT 1', [publicId.toLowerCase()]);
  if (!a) throw notFound();
  return a;
}

const COUNTS = `
  (SELECT COUNT(*) FROM \`property\` p WHERE p.owner_account_id = a.id) AS properties,
  (SELECT COUNT(*) FROM \`room\` r WHERE r.owner_account_id = a.id) AS units,
  (SELECT COUNT(*) FROM \`tenant\` t WHERE t.owner_account_id = a.id) AS tenants,
  (SELECT COUNT(*) FROM \`tenancy\` ty WHERE ty.owner_account_id = a.id AND ty.status = 'active') AS active_tenancies,
  (SELECT COUNT(*) FROM \`user\` u WHERE u.owner_account_id = a.id) AS users`;

function serializeAccount(a) {
  return {
    public_id: a.public_id, name: a.name, plan: a.plan, status: a.status, created_at: iso(a.created_at), trial_ends_at: iso(a.trial_ends_at),
    limits: json(a.limits_json) || {}, feature_flags: json(a.feature_flags_json) || {},
    counts: { properties: n(a.properties), units: n(a.units), tenants: n(a.tenants), active_tenancies: n(a.active_tenancies), users: n(a.users) },
  };
}

async function listAccounts(admin, query) {
  const limit = queryLimit(query.limit);
  const q = queryText(query.q, 'q', 100);
  const plan = queryEnum(query.plan, 'plan', PLANS);
  const status = queryEnum(query.status, 'status', STATUSES);
  const before = single(query.before, 'before');
  const where = ['1 = 1']; const params = [];
  if (q) { where.push('a.`name` LIKE ?'); params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); }
  if (plan) { where.push('a.`plan` = ?'); params.push(plan); }
  if (status) { where.push('a.`status` = ?'); params.push(status); }
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `owner_account` WHERE `public_id` = ? LIMIT 1', [before.toLowerCase()]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('a.`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(`SELECT a.*, ${COUNTS} FROM \`owner_account\` a WHERE ${where.join(' AND ')} ORDER BY a.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.ACCOUNTS_LISTED, meta: { searched: Boolean(q), plan: plan || null, status: status || null } });
  return { items: page.map(serializeAccount), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

function serializeAuditRow(r) {
  return {
    public_id: r.public_id, action: r.action, reason: r.reason || null, meta: json(r.meta) || {}, created_at: iso(r.created_at),
    admin: r.admin_public_id ? { public_id: r.admin_public_id, name: r.admin_name } : null,
    account: r.account_public_id ? { public_id: r.account_public_id, name: r.account_name } : null,
  };
}

const AUDIT_SELECT = `SELECT pa.*, ad.public_id AS admin_public_id, ad.name AS admin_name, ac.public_id AS account_public_id, ac.name AS account_name
  FROM \`platform_audit\` pa LEFT JOIN \`platform_admin\` ad ON ad.id = pa.admin_id LEFT JOIN \`owner_account\` ac ON ac.id = pa.target_account_id`;

async function getAccount(admin, publicId) {
  const base = await accountByPublic(publicId);
  const [[a]] = await pool.query(`SELECT a.*, ${COUNTS} FROM \`owner_account\` a WHERE a.id = ?`, [base.id]);
  const [users] = await pool.query('SELECT `public_id`, `name`, `role`, `status`, `phone`, `totp_confirmed_at`, `signup_pending`, `google_sub` IS NOT NULL AS google_linked, `phone_verified_at`, `whatsapp_status`, `two_factor_method` FROM `user` WHERE `owner_account_id` = ? ORDER BY `id` LIMIT 50', [base.id]);
  const [props] = await pool.query('SELECT `public_id`, `name`, `city`, `type`, `status` FROM `property` WHERE `owner_account_id` = ? ORDER BY `id` LIMIT 100', [base.id]);
  const [[reg]] = await pool.query('SELECT `contact_name`, `business_name`, `email`, `city`, `expected_properties`, `created_at` FROM `owner_registration` WHERE `owner_account_id` = ? LIMIT 1', [base.id]);
  const [recent] = await pool.query(`${AUDIT_SELECT} WHERE pa.target_account_id = ? ORDER BY pa.id DESC LIMIT 20`, [base.id]);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.ACCOUNT_OPENED, targetAccountId: base.id });
  return {
    account: serializeAccount(a),
    // Phone numbers are cut to the last 4 digits. No hash, token, UPI id or ID number is part of this answer.
    users: users.map((u) => ({ public_id: u.public_id, name: u.name, role: u.role, status: u.status, phone_masked: maskPhone(u.phone), authenticator_confirmed: Boolean(u.totp_confirmed_at), ...authFacts(u) })),
    properties: props.map((p) => ({ public_id: p.public_id, name: p.name, city: p.city || null, type: p.type, status: p.status })),
    registration: reg ? { contact_name: reg.contact_name, business_name: reg.business_name, email: reg.email, city: reg.city, expected_properties: n(reg.expected_properties), created_at: iso(reg.created_at) } : null,
    recent_audit: recent.map(serializeAuditRow),
    options: { plans: PLANS, statuses: STATUSES, feature_flags: FLAGS, limits: LIMITS },
  };
}

function cleanBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['name', 'plan', 'status', 'limits', 'feature_flags', 'trial_extend_days'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const out = {};
  if (body.name !== undefined) {
    const nm = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (nm.length < 2 || nm.length > 150) throw propError(400, 'name must be 2 to 150 characters');
    out.name = nm;
  }
  if (body.plan !== undefined) { if (!PLANS.includes(body.plan)) throw propError(400, `plan must be one of: ${PLANS.join(', ')}`); out.plan = body.plan; }
  if (body.status !== undefined) { if (!STATUSES.includes(body.status)) throw propError(400, `status must be one of: ${STATUSES.join(', ')}`); out.status = body.status; }
  if (body.trial_extend_days !== undefined && body.trial_extend_days !== null) {
    if (!(Number.isInteger(body.trial_extend_days) && body.trial_extend_days >= 1 && body.trial_extend_days <= 365)) throw propError(400, 'trial_extend_days must be a whole number from 1 to 365');
    out.trial_extend_days = body.trial_extend_days;
  }
  if (body.feature_flags !== undefined) {
    if (body.feature_flags === null || typeof body.feature_flags !== 'object' || Array.isArray(body.feature_flags)) throw propError(400, 'feature_flags must be an object');
    out.feature_flags = {};
    for (const [k, v] of Object.entries(body.feature_flags)) {
      if (!FLAGS.includes(k)) throw propError(400, `feature flag not allowed: ${k.slice(0, 40)}`);
      if (typeof v !== 'boolean') throw propError(400, `${k} must be true or false`);
      out.feature_flags[k] = v;
    }
  }
  if (body.limits !== undefined) {
    if (body.limits === null || typeof body.limits !== 'object' || Array.isArray(body.limits)) throw propError(400, 'limits must be an object');
    out.limits = {};
    for (const [k, v] of Object.entries(body.limits)) {
      if (!LIMITS.includes(k)) throw propError(400, `limit not allowed: ${k.slice(0, 40)}`);
      if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 100000)) throw propError(400, `${k} must be a whole number from 1 to 100000, or null to remove it`);
      out.limits[k] = v;
    }
  }
  if (Object.keys(out).length === 0) throw propError(400, 'nothing to change');
  return out;
}

async function updateAccount(admin, publicId, body) {
  const data = cleanBody(body);
  return withTransaction(async (conn) => {
    const [[a]] = await conn.query('SELECT * FROM `owner_account` WHERE `public_id` = ? LIMIT 1 FOR UPDATE', [isUuid(publicId) ? publicId.toLowerCase() : '']);
    if (!a) throw notFound();
    const changes = {};
    const sets = []; const params = [];
    if (data.name !== undefined && data.name !== a.name) { changes.name = { changed: true }; sets.push('`name` = ?'); params.push(data.name); }
    if (data.plan !== undefined && data.plan !== a.plan) { changes.plan = { from: a.plan, to: data.plan }; sets.push('`plan` = ?'); params.push(data.plan); }
    if (data.status !== undefined && data.status !== a.status) { changes.status = { from: a.status, to: data.status }; sets.push('`status` = ?'); params.push(data.status); }
    if (data.trial_extend_days) {
      changes.trial_extend_days = { days: data.trial_extend_days };
      sets.push('`trial_ends_at` = GREATEST(COALESCE(`trial_ends_at`, UTC_TIMESTAMP()), UTC_TIMESTAMP()) + INTERVAL ? DAY'); params.push(data.trial_extend_days);
    }
    if (data.feature_flags) {
      const was = json(a.feature_flags_json) || {}; const now = { ...was, ...data.feature_flags };
      if (JSON.stringify(was) !== JSON.stringify(now)) { changes.feature_flags = { from: was, to: now }; sets.push('`feature_flags_json` = ?'); params.push(JSON.stringify(now)); }
    }
    if (data.limits) {
      const was = json(a.limits_json) || {}; const now = { ...was, ...data.limits };
      for (const k of Object.keys(now)) if (now[k] === null) delete now[k];
      if (JSON.stringify(was) !== JSON.stringify(now)) { changes.limits = { from: was, to: now }; sets.push('`limits_json` = ?'); params.push(JSON.stringify(now)); }
    }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`owner_account\` SET ${sets.join(', ')} WHERE \`id\` = ?`, [...params, a.id]);
      await pa.record(conn, { adminId: admin.id, action: pa.ACTIONS.ACCOUNT_UPDATED, targetAccountId: a.id, meta: { changes } });
    }
    authCache.clear();
    const [[after]] = await conn.query(`SELECT a.*, ${COUNTS} FROM \`owner_account\` a WHERE a.id = ?`, [a.id]);
    return { account: serializeAccount(after), changed: Object.keys(changes) };
  });
}

async function listAudit(admin, query) {
  const limit = queryLimit(query.limit);
  const action = queryText(query.action, 'action', 60);
  const accountId = single(query.account_id, 'account_id');
  const before = single(query.before, 'before');
  const where = ['1 = 1']; const params = [];
  if (action) { where.push('pa.`action` = ?'); params.push(action); }
  if (accountId !== undefined && accountId !== '') { const a = await accountByPublic(accountId); where.push('pa.`target_account_id` = ?'); params.push(a.id); }
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `platform_audit` WHERE `public_id` = ? LIMIT 1', [before.toLowerCase()]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('pa.`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(`${AUDIT_SELECT} WHERE ${where.join(' AND ')} ORDER BY pa.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.AUDIT_VIEWED, meta: { filtered: Boolean(action || accountId) } });
  return { items: page.map(serializeAuditRow), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

// Leads from the company site form (table lead). Newest first. The name, email, phone and message are what the visitor typed, so the
// platform audit records only that the list was opened (never a value).
async function listLeads(admin, query) {
  const limit = queryLimit(query.limit);
  const q = queryText(query.q, 'q', 100);
  const service = queryEnum(query.service, 'service', LEAD_SERVICES);
  const before = single(query.before, 'before');
  const where = ['1 = 1']; const params = [];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(`name` LIKE ? OR `email` LIKE ? OR `phone` LIKE ? OR `message` LIKE ?)'); params.push(like, like, like, like);
  }
  if (service) { where.push('`service` = ?'); params.push(service); }
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `lead` WHERE `public_id` = ? LIMIT 1', [before.toLowerCase()]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(`SELECT \`public_id\`, \`name\`, \`email\`, \`phone\`, \`message\`, \`service\`, \`source\`, \`created_at\` FROM \`lead\` WHERE ${where.join(' AND ')} ORDER BY \`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const [[{ c }]] = await pool.query('SELECT COUNT(*) AS c FROM `lead`');
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.LEADS_VIEWED, meta: { searched: Boolean(q), service: service || null } });
  return {
    total: n(c), services: LEAD_SERVICES,
    items: page.map((r) => ({ public_id: r.public_id, name: r.name, email: r.email, phone: r.phone || null, message: r.message, service: r.service, source: r.source, created_at: iso(r.created_at) })),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

async function stats(admin) {
  const one = async (sql) => n((await pool.query(sql))[0][0].c);
  const [byPlan] = await pool.query('SELECT `plan`, `status`, COUNT(*) AS c FROM `owner_account` GROUP BY `plan`, `status`');
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.STATS_VIEWED });
  return {
    accounts: { total: byPlan.reduce((s, r) => s + n(r.c), 0), by_plan_status: byPlan.map((r) => ({ plan: r.plan, status: r.status, count: n(r.c) })) },
    users: await one('SELECT COUNT(*) AS c FROM `user`'),
    properties: await one('SELECT COUNT(*) AS c FROM `property`'),
    units: await one('SELECT COUNT(*) AS c FROM `room`'),
    tenants: await one('SELECT COUNT(*) AS c FROM `tenant`'),
    active_tenancies: await one("SELECT COUNT(*) AS c FROM `tenancy` WHERE `status` = 'active'"),
    registrations_7d: await one('SELECT COUNT(*) AS c FROM `owner_registration` WHERE `created_at` > UTC_TIMESTAMP() - INTERVAL 7 DAY'),
    registrations_total: await one('SELECT COUNT(*) AS c FROM `owner_registration`'),
    leads_total: await one('SELECT COUNT(*) AS c FROM `lead`'),
    users_with_authenticator: await one('SELECT COUNT(*) AS c FROM `user` WHERE `totp_confirmed_at` IS NOT NULL'),
    open_support_sessions: await one('SELECT COUNT(*) AS c FROM `platform_impersonation` WHERE `ended_at` IS NULL AND `expires_at` > UTC_TIMESTAMP()'),
  };
}

// Owners who signed up on the register form, newest first, with everything they typed. "pending" is a registration whose authenticator
// app was never confirmed (the person left the page). The audit records that the list was opened, never a value.
async function listRegistrations(admin, query) {
  const limit = queryLimit(query.limit);
  const q = queryText(query.q, 'q', 100);
  const status = queryEnum(query.status, 'status', ['pending', 'active', 'suspended']);
  const before = single(query.before, 'before');
  const where = ['1 = 1']; const params = [];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(r.`contact_name` LIKE ? OR r.`business_name` LIKE ? OR r.`email` LIKE ? OR r.`city` LIKE ? OR u.`phone` LIKE ?)'); params.push(like, like, like, like, like);
  }
  if (status === 'pending') where.push('u.`signup_pending` = 1');
  if (status === 'active') { where.push('u.`signup_pending` = 0'); where.push("a.`status` = 'active'"); }
  if (status === 'suspended') where.push("a.`status` = 'suspended'");
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `owner_registration` WHERE `public_id` = ? LIMIT 1', [before.toLowerCase()]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('r.`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(
    `SELECT r.public_id, r.contact_name, r.business_name, r.email, r.city, r.expected_properties, r.created_at,
            u.phone, u.public_id AS user_public_id, u.totp_confirmed_at, u.signup_pending, u.google_sub IS NOT NULL AS google_linked, u.phone_verified_at, u.whatsapp_status, u.two_factor_method, a.public_id AS account_public_id, a.plan, a.status AS account_status
       FROM \`owner_registration\` r JOIN \`user\` u ON u.id = r.user_id JOIN \`owner_account\` a ON a.id = r.owner_account_id
      WHERE ${where.join(' AND ')} ORDER BY r.\`id\` DESC LIMIT ?`,
    [...params, limit + 1]
  );
  const [[{ c }]] = await pool.query('SELECT COUNT(*) AS c FROM `owner_registration`');
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.REGISTRATIONS_VIEWED, meta: { searched: Boolean(q), status: status || null } });
  return {
    total: n(c),
    items: page.map((r) => ({
      public_id: r.public_id, contact_name: r.contact_name, business_name: r.business_name, email: r.email, phone: r.phone, city: r.city,
      expected_properties: n(r.expected_properties), created_at: iso(r.created_at),
      authenticator_confirmed: Boolean(r.totp_confirmed_at), ...authFacts(r), account: { public_id: r.account_public_id, plan: r.plan, status: r.account_status },
    })),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

// The admin opens an account for a host (a phone call, a sales visit). Same as the register form, and the admin gets the QR to hand over.
async function createAccount(admin, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  const allowed = ['business_name', 'name', 'phone', 'email', 'city', 'plan', 'expected_properties'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const plan = body.plan === undefined ? 'trial' : body.plan;
  if (!PLANS.includes(plan)) throw propError(400, `plan must be one of: ${PLANS.join(', ')}`);
  const { plan: _p, ...form } = body;
  const made = await require('../auth/signup.service').registerByAdmin({ expected_properties: 1, ...form, accept_terms: true });
  const [[u]] = await pool.query('SELECT `owner_account_id` AS aid FROM `user` WHERE `public_id` = ? LIMIT 1', [require('jsonwebtoken').decode(made.setup_token).su]);
  if (plan !== 'trial') await pool.query('UPDATE `owner_account` SET `plan` = ? WHERE `id` = ?', [plan, u.aid]);
  const [[a]] = await pool.query('SELECT `public_id` FROM `owner_account` WHERE `id` = ?', [u.aid]);
  await pa.record(null, { adminId: admin.id, action: pa.ACTIONS.ACCOUNT_CREATED, targetAccountId: u.aid, meta: { plan } });
  return { account_public_id: a.public_id, secret: made.secret, otpauth_uri: made.otpauth_uri };
}

const USER_ROLES = ['owner', 'staff', 'tenant'];
const USER_STATUSES = ['active', 'inactive'];

// People across every account (owners, staff, tenants). The phone is masked in the list, as in the account page.
async function listUsers(admin, query) {
  const limit = queryLimit(query.limit);
  const q = queryText(query.q, 'q', 100);
  const role = queryEnum(query.role, 'role', USER_ROLES);
  const status = queryEnum(query.status, 'status', USER_STATUSES);
  const before = single(query.before, 'before');
  const where = ['1 = 1']; const params = [];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(u.`name` LIKE ? OR u.`phone` LIKE ? OR a.`name` LIKE ?)'); params.push(like, like, like);
  }
  if (role) { where.push('u.`role` = ?'); params.push(role); }
  if (status) { where.push('u.`status` = ?'); params.push(status); }
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `user` WHERE `public_id` = ? LIMIT 1', [before.toLowerCase()]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('u.`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(
    `SELECT u.public_id, u.name, u.role, u.status, u.phone, u.totp_confirmed_at, u.signup_pending, u.google_sub IS NOT NULL AS google_linked, u.phone_verified_at, u.whatsapp_status, u.two_factor_method, u.created_at, a.public_id AS account_public_id, a.name AS account_name
       FROM \`user\` u JOIN \`owner_account\` a ON a.id = u.owner_account_id WHERE ${where.join(' AND ')} ORDER BY u.\`id\` DESC LIMIT ?`,
    [...params, limit + 1]
  );
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.USERS_VIEWED, meta: { searched: Boolean(q), role: role || null, status: status || null } });
  return {
    items: page.map((r) => ({
      public_id: r.public_id, name: r.name, role: r.role, status: r.status, phone_masked: maskPhone(r.phone), created_at: iso(r.created_at),
      authenticator_confirmed: Boolean(r.totp_confirmed_at), ...authFacts(r), account: { public_id: r.account_public_id, name: r.account_name },
    })),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

async function userByPublic(conn, publicId) {
  if (!isUuid(publicId)) throw notFound('user');
  const [[u]] = await conn.query('SELECT `id`, `public_id`, `owner_account_id`, `phone`, `status` FROM `user` WHERE `public_id` = ? LIMIT 1 FOR UPDATE', [publicId.toLowerCase()]);
  if (!u) throw notFound('user');
  return u;
}

// Switch a person on or off (off signs them out at once, the auth cache is cleared), and correct their name.
async function updateUser(admin, publicId, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['status', 'name'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  if (body.status === undefined && body.name === undefined) throw propError(400, 'nothing to change');
  if (body.status !== undefined && !USER_STATUSES.includes(body.status)) throw propError(400, `status must be one of: ${USER_STATUSES.join(', ')}`);
  let name;
  if (body.name !== undefined) {
    name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (name.length < 2 || name.length > 100) throw propError(400, 'name must be 2 to 100 characters');
  }
  return withTransaction(async (conn) => {
    const u = await userByPublic(conn, publicId);
    const meta = {};
    if (body.status !== undefined && u.status !== body.status) {
      await conn.query('UPDATE `user` SET `status` = ? WHERE `id` = ?', [body.status, u.id]);
      meta.status = { from: u.status, to: body.status };
    }
    if (name !== undefined) { await conn.query('UPDATE `user` SET `name` = ? WHERE `id` = ?', [name, u.id]); meta.name = { changed: true }; }
    if (Object.keys(meta).length > 0) await pa.record(conn, { adminId: admin.id, action: pa.ACTIONS.USER_UPDATED, targetAccountId: u.owner_account_id, targetUserId: u.id, meta });
    authCache.clear();
    return { user: { public_id: u.public_id, status: body.status === undefined ? u.status : body.status }, changed: Object.keys(meta).length > 0 };
  });
}

// For a person who lost their phone: the old authenticator is removed and a new secret is made. The admin gets the QR for the person
// to scan (valid 24 hours); the person's first right code switches the new one on. A reason is required and goes in the platform audit.
async function resetAuthenticator(admin, publicId, body) {
  const reason = body && typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5 || reason.length > 200) throw propError(400, 'a reason of 5 to 200 characters is required');
  return withTransaction(async (conn) => {
    const u = await userByPublic(conn, publicId);
    const setup = await require('../auth/authenticator.service').startSetup(conn, u.id, u.public_id, u.phone, 24 * 60);
    await pa.record(conn, { adminId: admin.id, action: pa.ACTIONS.AUTHENTICATOR_RESET, targetAccountId: u.owner_account_id, targetUserId: u.id, reason });
    return setup;
  });
}

const IST = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });

// A read only support session. The owner reads it in their own Activity ("CrawlUP support viewed your account on ...").
async function startImpersonation(admin, accountPublicId, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['reason', 'mode'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5 || reason.length > 200) throw propError(400, 'reason is required, 5 to 200 characters (for example the support ticket)');
  const mode = body.mode === undefined ? 'read_only' : body.mode;
  if (!['read_only', 'act_as'].includes(mode)) throw propError(400, 'mode must be read_only or act_as');
  if (mode === 'act_as' && !session.actAsEnabled()) throw propError(403, 'act as is not enabled');
  if (mode === 'act_as') throw propError(403, 'act as is not available in this version');

  const account = await accountByPublic(accountPublicId);
  if (account.status !== 'active') throw propError(409, 'this account is suspended, there is nobody to view it as');
  const minutes = session.impersonationMinutes();
  return withTransaction(async (conn) => {
    const [[owner]] = await conn.query("SELECT `id`, `public_id` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' AND `status` = 'active' ORDER BY `id` LIMIT 1", [account.id]);
    if (!owner) throw propError(409, 'this account has no active owner to view as');
    const { newPublicId } = require('../../utils/ids');
    const sid = newPublicId();
    const expires = new Date(Date.now() + minutes * 60000);
    await conn.query('INSERT INTO `platform_impersonation` (`public_id`, `admin_id`, `account_id`, `user_id`, `mode`, `reason`, `expires_at`) VALUES (?, ?, ?, ?, ?, ?, ?)', [sid, admin.id, account.id, owner.id, mode, reason, expires]);
    await pa.record(conn, { adminId: admin.id, action: pa.ACTIONS.IMPERSONATION_STARTED, targetAccountId: account.id, targetUserId: owner.id, reason, meta: { session_id: sid, mode, minutes } });
    await auditService.recordStrict({ ownerAccountId: account.id, actorUserId: null, actorRole: 'support' }, {
      action: APP_ACTIONS.SUPPORT_VIEWED, entityType: 'account', entityPublicId: account.public_id,
      summary: `CrawlUP support viewed your account on ${IST.format(new Date())} IST`,
    }, conn);
    const token = session.signSupportToken({ userPublicId: owner.public_id, accountPublicId: account.public_id, sessionPublicId: sid, expiresAtSeconds: Math.floor(expires.getTime() / 1000) });
    return { token, session: { public_id: sid, mode, expires_at: expires.toISOString(), account: { public_id: account.public_id, name: account.name } } };
  });
}

// Ends the session: by the support token itself (the Exit button) or by the admin who started it (session_id in the body).
async function endImpersonation(principal, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (k !== 'session_id') throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  let where; let params;
  if (principal.sessionId) { where = 's.`public_id` = ?'; params = [principal.sessionId]; }
  else {
    if (!isUuid(body.session_id)) throw propError(400, 'session_id is invalid');
    where = 's.`public_id` = ? AND s.`admin_id` = ?'; params = [body.session_id.toLowerCase(), principal.admin.id];
  }
  return withTransaction(async (conn) => {
    const [[s]] = await conn.query(`SELECT s.*, a.public_id AS apub FROM \`platform_impersonation\` s JOIN \`owner_account\` a ON a.id = s.account_id WHERE ${where} LIMIT 1 FOR UPDATE`, params);
    if (!s) throw notFound('session');
    if (s.ended_at) return { ended: true, already: true };
    const kind = principal.sessionId ? 'exit' : 'admin';
    await conn.query('UPDATE `platform_impersonation` SET `ended_at` = UTC_TIMESTAMP(), `end_kind` = ? WHERE `id` = ?', [kind, s.id]);
    await pa.record(conn, { adminId: s.admin_id, action: pa.ACTIONS.IMPERSONATION_ENDED, targetAccountId: s.account_id, targetUserId: s.user_id, reason: s.reason, meta: { session_id: s.public_id, end: kind } });
    await auditService.recordStrict({ ownerAccountId: s.account_id, actorUserId: null, actorRole: 'support' }, {
      action: APP_ACTIONS.SUPPORT_ENDED, entityType: 'account', entityPublicId: s.apub,
      summary: `CrawlUP support stopped viewing your account on ${IST.format(new Date())} IST`,
    }, conn);
    return { ended: true, already: false };
  });
}

module.exports = {
  createAccount, listRegistrations, listUsers, updateUser, resetAuthenticator, listAccounts, getAccount, updateAccount, listAudit, listLeads, stats, startImpersonation, endImpersonation, PLANS, STATUSES, FLAGS, LIMITS };
