'use strict';

// The tenant guard. It sits after requireAuth and requireRole('tenant') on every /me route and answers one question: which tenant person,
// and which of their tenancies, is calling. Nothing the client sends decides that. The caller's user row is linked to exactly one tenant
// row (tenant.user_id), and a tenancy_id in the query only picks one of THAT tenant's own tenancies (any other id is the same 404).
//   no tenant row linked to this login      404 (nothing to show)
//   tenant archived, or the app switched off 401 (the app signs the person out; the login itself is also cut when the owner disables)

const pool = require('../../db/pool');
const { isUuid } = require('../../utils/ids');
const { notFound } = require('../tenancy/common');

function sendError(res, err) {
  return res.status(err.status || 500).json({ error: err.publicMessage || 'server error' });
}

async function requireTenantLink(req, res, next) {
  try {
    const [[te]] = await pool.query(
      'SELECT `id`, `public_id`, `owner_account_id`, `name`, `phone`, `id_proof_type`, `id_last4`, `status`, `app_access` FROM `tenant` WHERE `user_id` = ? AND `owner_account_id` = ? LIMIT 1',
      [req.context.userId, req.context.ownerAccountId]
    );
    if (!te) return sendError(res, notFound('tenant'));
    if (te.status !== 'active' || !['invited', 'active'].includes(te.app_access)) return res.status(401).json({ error: 'unauthorized' });
    req.tenant = { id: te.id, publicId: te.public_id, accountId: te.owner_account_id, name: te.name, phone: te.phone, idProofType: te.id_proof_type, idLast4: te.id_last4 };
    return next();
  } catch (err) { return next(err); }
}

// All tenancies of the caller, open ones first, newest first. Used by every route that works on one tenancy.
async function myTenancies(req) {
  const [rows] = await pool.query(
    `SELECT t.*, p.public_id AS property_public_id, p.name AS property_name, p.address_line, p.area, p.city, p.pincode,
            r.name AS room_name, r.unit_category, b.label AS bed_label
       FROM \`tenancy\` t
       JOIN \`property\` p ON p.id = t.property_id AND p.owner_account_id = t.owner_account_id
       JOIN \`room\` r ON r.id = t.room_id AND r.owner_account_id = t.owner_account_id
       LEFT JOIN \`bed\` b ON b.id = t.bed_id AND b.owner_account_id = t.owner_account_id
      WHERE t.tenant_id = ? AND t.owner_account_id = ?
      ORDER BY (t.status = 'active') DESC, t.id DESC`,
    [req.tenant.id, req.tenant.accountId]
  );
  return rows;
}

// Which tenancy the caller asks for: the X-Tenancy-Id header (what the renter app sends for the stay chosen in its header switcher), else ?tenancy_id.
// The query wins when both are present. undefined when neither is given.
function wantedTenancy(req) {
  if (req.query && req.query.tenancy_id !== undefined) return req.query.tenancy_id;
  const h = req.headers && req.headers['x-tenancy-id'];
  return h === undefined || h === '' ? undefined : String(h);
}

// The tenancy the call is about: the wanted one when given (must be the caller's own), else the first open one, else the latest ended one.
async function selectedTenancy(req) {
  const rows = await myTenancies(req);
  const wanted = wantedTenancy(req);
  if (wanted !== undefined) {
    const hit = isUuid(wanted) ? rows.find((r) => r.public_id === String(wanted).toLowerCase()) : null;
    if (!hit) throw notFound('tenancy');
    return { row: hit, all: rows };
  }
  if (rows.length === 0) throw notFound('tenancy');
  return { row: rows[0], all: rows };
}

module.exports = { requireTenantLink, myTenancies, selectedTenancy, wantedTenancy };
