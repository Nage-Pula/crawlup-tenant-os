'use strict';

// Host omnisearch (the header search bar and Cmd/Ctrl+K). One call, four groups, always scoped to the caller's account:
//   rooms     room name (302), floor label, property name
//   tenants   name or phone digits
//   payments  payments waiting to be verified: UTR, amount in rupees, tenant name, or the words "verify" / "pending"
//   tickets   TKT-1001 code (or just the number), or words of the summary
// Each hit is { type, id, title, subtitle, url }, url being a path inside the host app. At most 5 hits per group.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');

const PER_GROUP = 5;
const MAX_Q = 60;

const like = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const prefix = (text) => `${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

async function rooms(owner, q) {
  let [rows] = await pool.query(
    `SELECT r.public_id, r.name, f.label AS floor_label, p.name AS property_name
       FROM \`room\` r
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = r.owner_account_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = r.owner_account_id
      WHERE r.owner_account_id = ? AND (r.name LIKE ? OR f.label LIKE ? OR p.name LIKE ?)
      ORDER BY (r.name = ?) DESC, (r.name LIKE ?) DESC, r.name
      LIMIT ?`,
    [owner, like(q), like(q), like(q), q, prefix(q), PER_GROUP]
  );
  // exact and prefix matches first (as the query ordered them), then the rest in natural order
  const rank = (r) => (r.name === q ? 0 : String(r.name).toLowerCase().startsWith(String(q).toLowerCase()) ? 1 : 2);
  rows = require('../../utils/naturalSort').sortNatural(rows, (r) => String(rank(r)), 'name');
  return rows.map((r) => ({ type: 'room', id: r.public_id, title: r.name, subtitle: `${r.floor_label} · ${r.property_name}`, url: `/rooms/${r.public_id}/edit` }));
}

async function tenants(owner, q) {
  const digits = q.replace(/\D/g, '');
  const [rows] = await pool.query(
    `SELECT te.public_id, te.name, te.phone, te.status
       FROM \`tenant\` te
      WHERE te.owner_account_id = ? AND (te.name LIKE ?${digits.length >= 2 ? ' OR te.phone LIKE ?' : ''})
      ORDER BY (te.status = 'active') DESC, (te.name LIKE ?) DESC, te.name
      LIMIT ?`,
    digits.length >= 2 ? [owner, like(q), like(digits), prefix(q), PER_GROUP] : [owner, like(q), prefix(q), PER_GROUP]
  );
  return rows.map((r) => ({ type: 'tenant', id: r.public_id, title: r.name, subtitle: `${r.phone}${r.status === 'active' ? '' : ' · archived'}`, url: `/tenants/${r.public_id}` }));
}

async function payments(owner, q) {
  const lower = q.toLowerCase();
  const all = ['verify', 'pending', 'payment', 'payments'].some((w) => w.startsWith(lower) && lower.length >= 2);
  const conds = ['te.name LIKE ?', 's.utr_number LIKE ?'];
  const params = [like(q), like(q.replace(/\D/g, '') || '\u0000')];
  if (/^\d{1,9}(\.\d{1,2})?$/.test(q)) { conds.push('s.amount_paise = ?'); params.push(Math.round(Number(q) * 100)); }
  const [rows] = await pool.query(
    `SELECT s.public_id, s.utr_number, s.amount_paise, te.name AS tenant_name, ro.name AS room_name
       FROM \`payment_submission\` s
       JOIN \`tenancy\` t ON t.id = s.tenancy_id AND t.owner_account_id = s.owner_account_id
       JOIN \`tenant\` te ON te.id = t.tenant_id AND te.owner_account_id = s.owner_account_id
       JOIN \`room\` ro ON ro.id = t.room_id
      WHERE s.owner_account_id = ? AND s.status = 'pending_verification' AND (${all ? '1 = 1' : conds.join(' OR ')})
      ORDER BY s.id DESC
      LIMIT ?`,
    [owner, ...(all ? [] : params), PER_GROUP]
  );
  return rows.map((r) => ({
    type: 'payment', id: r.public_id, title: `Rs ${(Number(r.amount_paise) / 100).toFixed(2)} from ${r.tenant_name}`,
    subtitle: `To verify · room ${r.room_name} · UTR ending ${String(r.utr_number).slice(-4)}`, url: '/verify',
  }));
}

async function tickets(owner, q) {
  const code = /^(?:tkt-?)?(\d{1,6})$/i.exec(q);
  const [rows] = await pool.query(
    `SELECT q.public_id, q.ticket_code, q.summary, q.status, te.name AS tenant_name
       FROM \`tenant_request\` q
       JOIN \`tenant\` te ON te.id = q.tenant_id AND te.owner_account_id = q.owner_account_id
      WHERE q.owner_account_id = ? AND (q.ticket_code LIKE ? OR q.summary LIKE ?${code ? ' OR q.ticket_code = ?' : ''})
      ORDER BY q.id DESC
      LIMIT ?`,
    code ? [owner, like(q.toUpperCase()), like(q), `TKT-${code[1]}`, PER_GROUP] : [owner, like(q.toUpperCase()), like(q), PER_GROUP]
  );
  return rows.map((r) => ({ type: 'ticket', id: r.public_id, title: `${r.ticket_code} ${r.summary || ''}`.trim(), subtitle: `${r.tenant_name} · ${String(r.status).replace('_', ' ')}`, url: '/requests' }));
}

async function search(owner, query) {
  const raw = query && query.q;
  if (typeof raw !== 'string') throw propError(400, 'q is required');
  const q = raw.trim();
  if (q.length < 1) throw propError(400, 'q must be at least 1 character');
  if (q.length > MAX_Q) throw propError(400, `q must be at most ${MAX_Q} characters`);
  const [r, t, p, k] = await Promise.all([rooms(owner, q), tenants(owner, q), payments(owner, q), tickets(owner, q)]);
  return { q, groups: { rooms: r, tenants: t, payments: p, tickets: k }, total: r.length + t.length + p.length + k.length };
}

module.exports = { search };
