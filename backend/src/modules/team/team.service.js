'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const audit = require('../audit/audit.service');
const { ACTIONS } = require('../audit/actions');
const { newPublicId } = require('../../utils/ids');
const { normalizePhone } = require('../../utils/phone');
const { invalidateAuthUser } = require('../../middleware/requireAuth');
const { abilitiesForClient } = require('./abilities');
const authn = require('../auth/authenticator.service');

function teamError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.publicMessage = message;
  return err;
}

const NAME_MAX = 100;
const ALLOWED_CREATE = ['name', 'phone'];
const ALLOWED_UPDATE = ['name', 'status'];

function lastFour(phone) {
  return String(phone).replace(/\D/g, '').slice(-4);
}

function serialize(row) {
  return {
    public_id: row.public_id,
    name:      row.name,
    phone:     row.phone,
    role:      'staff',
    status:    row.status,
    has_password: Boolean(row.password_hash),
    has_authenticator: Boolean(row.totp_secret),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

function bodyObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw teamError(400, 'request body must be a JSON object');
  return body;
}

// Strict: a field that is not in the list is a 400, so role, owner_account_id, password_hash and the like can never be set here.
function onlyFields(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw teamError(400, `field not allowed: ${key.slice(0, 60)}`);
  }
}

function cleanName(value) {
  if (typeof value !== 'string' || value.trim().length === 0) throw teamError(400, 'name is required and must be a non-empty string');
  const out = value.trim();
  if (out.length > NAME_MAX) throw teamError(400, `name must be at most ${NAME_MAX} characters`);
  return out;
}

async function listStaff(ownerAccountId) {
  const [rows] = await pool.query(
    "SELECT `public_id`, `name`, `phone`, `status`, `password_hash`, `totp_secret`, `created_at` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'staff' ORDER BY `created_at` DESC, `id` DESC",
    [ownerAccountId]
  );
  return { staff: rows.map(serialize), abilities: abilitiesForClient() };
}

async function createStaff(ownerAccountId, body, ctx) {
  const input = bodyObject(body);
  onlyFields(input, ALLOWED_CREATE);
  const name = cleanName(input.name);
  const phone = normalizePhone(typeof input.phone === 'string' ? input.phone : null);
  if (!phone) throw teamError(400, 'phone must be a valid 10 digit Indian mobile number');

  return withTransaction(async (conn) => {
    const [[existing]] = await conn.query(
      'SELECT `role`, `status` FROM `user` WHERE `owner_account_id` = ? AND `phone` = ? LIMIT 1 FOR UPDATE',
      [ownerAccountId, phone]
    );
    if (existing) {
      if (existing.role === 'staff' && existing.status === 'inactive') {
        throw teamError(409, 'this phone number belongs to a staff member who was deactivated, reactivate them instead');
      }
      throw teamError(409, 'this phone number is already used in this account');
    }
    const publicId = newPublicId();
    let ins;
    try {
      [ins] = await conn.query(
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`) VALUES (?, ?, 'staff', ?, ?, 'active')",
        [publicId, ownerAccountId, name, phone]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) throw teamError(409, 'this phone number is already used in this account');
      throw err;
    }
    await audit.recordStrict(ctx, {
      action: ACTIONS.STAFF_CREATE, entityType: 'user', entityPublicId: publicId,
      summary: `Added staff member ${audit.quote(name)} (phone ending ${lastFour(phone)})`,
      changes: { name: { from: null, to: name }, status: { from: null, to: 'active' } },
    }, conn);
    // Staff sign in with an authenticator app, so nothing is texted: the owner shows them this QR code once.
    const setup = await authn.startSetup(conn, ins.insertId, publicId, phone, 60);
    const [[row]] = await conn.query('SELECT `public_id`, `name`, `phone`, `status`, `password_hash`, `totp_secret`, `created_at` FROM `user` WHERE `public_id` = ?', [publicId]);
    return { staff: serialize(row), authenticator: { secret: setup.secret, otpauth_uri: setup.otpauth_uri } };
  });
}

// A new QR code for a staff member (a new phone, or the app was lost). The old app stops working at once.
async function staffAuthenticator(ownerAccountId, staffPublicId, ctx) {
  return withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      "SELECT `id`, `public_id`, `name`, `phone`, `status` FROM `user` WHERE `public_id` = ? AND `owner_account_id` = ? AND `role` = 'staff' LIMIT 1 FOR UPDATE",
      [String(staffPublicId).toLowerCase(), ownerAccountId]
    );
    if (!row) throw teamError(404, 'staff not found');
    if (row.status !== 'active') throw teamError(409, 'reactivate this staff member first');
    const setup = await authn.startSetup(conn, row.id, row.public_id, row.phone, 60);
    await audit.recordStrict(ctx, {
      action: ACTIONS.STAFF_UPDATE, entityType: 'user', entityPublicId: row.public_id,
      summary: `Made a new authenticator QR for staff member ${audit.quote(row.name)} (phone ending ${lastFour(row.phone)})`,
    }, conn);
    invalidateAuthUser(row.public_id);
    return { authenticator: { secret: setup.secret, otpauth_uri: setup.otpauth_uri } };
  });
}

async function updateStaff(ownerAccountId, staffPublicId, body, ctx) {
  const input = bodyObject(body);
  onlyFields(input, ALLOWED_UPDATE);
  const data = {};
  if (input.name !== undefined) data.name = cleanName(input.name);
  if (input.status !== undefined) {
    if (input.status !== 'active' && input.status !== 'inactive') throw teamError(400, 'status must be one of: active, inactive');
    data.status = input.status;
  }
  if (Object.keys(data).length === 0) throw teamError(400, 'nothing to change: send name or status');

  const result = await withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      'SELECT `id`, `public_id`, `role`, `name`, `phone`, `status` FROM `user` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE',
      [staffPublicId, ownerAccountId]
    );
    // A user of another account is a plain 404. So is any user that is not staff (a tenant): this screen only manages staff.
    if (!row || (row.role !== 'staff' && row.role !== 'owner')) throw teamError(404, 'staff not found');
    if (row.id === ctx.actorUserId || row.role === 'owner') throw teamError(409, 'you can not change your own account here');

    const sets = [];
    const params = [];
    const changes = {};
    if (data.name !== undefined && data.name !== row.name) { sets.push('`name` = ?'); params.push(data.name); changes.name = { from: row.name, to: data.name }; }
    if (data.status !== undefined && data.status !== row.status) { sets.push('`status` = ?'); params.push(data.status); changes.status = { from: row.status, to: data.status }; }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`user\` SET ${sets.join(', ')} WHERE \`id\` = ?`, [...params, row.id]);
      const deactivated = changes.status && changes.status.to === 'inactive';
      const reactivated = changes.status && changes.status.to === 'active';
      const summary = deactivated
        ? `Deactivated staff member ${audit.quote(row.name)} (phone ending ${lastFour(row.phone)}), they are signed out`
        : reactivated
          ? `Reactivated staff member ${audit.quote(data.name || row.name)} (phone ending ${lastFour(row.phone)})`
          : `Renamed staff member ${audit.quote(row.name)} to ${audit.quote(data.name)}`;
      await audit.recordStrict(ctx, {
        action: deactivated ? ACTIONS.STAFF_DEACTIVATE : ACTIONS.STAFF_UPDATE, entityType: 'user', entityPublicId: row.public_id,
        summary, changes,
      }, conn);
    }
    const [[fresh]] = await conn.query('SELECT `public_id`, `name`, `phone`, `status`, `password_hash`, `created_at` FROM `user` WHERE `id` = ?', [row.id]);
    return { staff: serialize(fresh), statusChanged: Boolean(changes.status) };
  });

  // The user was active a moment ago and may sit in the 60 second "still active" cache. Drop it, so the very next request of a
  // deactivated user is a 401 (and a reactivated user is let in at once).
  if (result.statusChanged) invalidateAuthUser(staffPublicId);
  return { staff: result.staff };
}

module.exports = {
  staffAuthenticator, listStaff, createStaff, updateStaff };
