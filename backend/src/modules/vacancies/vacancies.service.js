'use strict';

// Phase 2 vacancy and notice period predictor. A vacancy is a vacate_notice (a tenant's WhatsApp message, or one the owner types in) of a tenancy that
// is still active. Nothing here ends a tenancy or frees a bed: the owner still does that in the normal move out flow. This only answers
// "what is leaving soon, when, and how much rent goes with it", and lets the owner confirm, mark as relisted, or cancel a notice.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const ist = require('../../utils/ist');
const { newPublicId } = require('../../utils/ids');
const { n, notFound, pathId, iso, unitLabel, today } = require('../tenancy/common');
const { single, queryUuid } = require('../tenancy/validate');
const { UUID } = require('../../middleware/requestId');

// Statuses that still count as a coming vacancy. A cancelled notice is gone.
const LIVE = ['open', 'acknowledged', 'confirmed', 'relisted'];
const ACTIONS_LIST = ['confirm', 'mark_relisted', 'cancel'];
const MAX_DAYS = 120;
const MAX_AHEAD_DAYS = 366;

const SELECT = `
  SELECT vn.id, vn.public_id, vn.status, vn.channel, vn.planned_date, vn.created_at, vn.updated_at,
         t.public_id AS tenancy_public_id, t.rent_paise, t.status AS tenancy_status,
         te.name AS tenant_name,
         p.public_id AS property_public_id, p.name AS property_name,
         r.public_id AS room_public_id, r.name AS room_name, r.unit_category,
         b.public_id AS bed_public_id, b.label AS bed_label
    FROM vacate_notice vn
    JOIN tenancy t   ON t.id = vn.tenancy_id AND t.owner_account_id = vn.owner_account_id
    JOIN tenant te   ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
    JOIN property p  ON p.id = t.property_id AND p.owner_account_id = t.owner_account_id
    JOIN room r      ON r.id = t.room_id AND r.owner_account_id = t.owner_account_id
    LEFT JOIN bed b  ON b.id = t.bed_id AND b.owner_account_id = t.owner_account_id`;

function serialize(row, todayDate) {
  const planned = String(row.planned_date).slice(0, 10);
  const days = ist.diffDays(todayDate, planned);
  return {
    public_id: row.public_id,
    status: row.status,
    channel: row.channel,
    expected_vacate_date: planned,
    days_remaining: days,
    overdue: days < 0,
    monthly_rent_at_risk_paise: n(row.rent_paise),
    tenant_name: row.tenant_name,
    tenancy_id: row.tenancy_public_id,
    property: { public_id: row.property_public_id, name: row.property_name },
    unit: {
      public_id: row.room_public_id,
      name: row.room_name,
      unit_category: row.unit_category || null,
      bed: row.bed_public_id ? { public_id: row.bed_public_id, label: row.bed_label } : null,
      label: unitLabel(row.room_name, row.bed_label),
    },
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

async function propertyInternalId(owner, publicId) {
  const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, owner]);
  if (!p) throw notFound('property');
  return p.id;
}

function bucket(items, limit) {
  const hit = items.filter((i) => i.days_remaining <= limit);
  return { count: hit.length, rent_at_risk_paise: hit.reduce((s, i) => s + i.monthly_rent_at_risk_paise, 0) };
}

// GET /vacancies/upcoming?days=30&property_id=. One row per tenancy (its newest live notice), soonest first. A planned date that has passed while the
// tenancy is still active is listed too, as overdue, because the bed is not free yet and the owner should act.
async function listUpcoming(owner, query) {
  const rawDays = single(query.days, 'days');
  let days = 30;
  if (rawDays !== undefined && rawDays !== '') {
    if (!/^\d{1,4}$/.test(rawDays) || Number(rawDays) < 1) throw propError(400, 'days must be a whole number of 1 or more');
    days = Math.min(Number(rawDays), MAX_DAYS);
  }
  const propertyPublic = queryUuid(query.property_id, 'property_id');
  const propertyId = propertyPublic ? await propertyInternalId(owner, propertyPublic) : null;
  const todayDate = today();
  const horizon = ist.addDays(todayDate, days);

  const [rows] = await pool.query(
    `${SELECT}
      WHERE vn.owner_account_id = ? AND vn.status IN (${LIVE.map(() => '?').join(',')}) AND t.status = 'active' AND vn.planned_date <= ?${propertyId ? ' AND t.property_id = ?' : ''}
        AND vn.id = (SELECT MAX(v2.id) FROM vacate_notice v2 WHERE v2.tenancy_id = vn.tenancy_id AND v2.status IN (${LIVE.map(() => '?').join(',')}))
      ORDER BY vn.planned_date, vn.id`,
    [owner, ...LIVE, horizon, ...(propertyId ? [propertyId] : []), ...LIVE]
  );
  const items = rows.map((r) => serialize(r, todayDate));
  return {
    today: todayDate,
    window_days: days,
    summary: {
      within_7: bucket(items, 7),
      within_15: bucket(items, 15),
      within_30: bucket(items, 30),
      total_count: items.length,
      total_rent_at_risk_paise: items.reduce((s, i) => s + i.monthly_rent_at_risk_paise, 0),
    },
    vacancies: items,
  };
}

function onlyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k}`);
}

function plannedDate(v, { allowPast }) {
  if (typeof v !== 'string' || !ist.isValidDate(v)) throw propError(400, 'planned_date must be a calendar date like 2026-04-01');
  const t = today();
  if (!allowPast && v < t) throw propError(400, 'planned_date can not be in the past');
  if (v > ist.addDays(t, MAX_AHEAD_DAYS)) throw propError(400, 'planned_date is more than a year away');
  return v;
}

async function loadOne(owner, publicId, db = pool, lock = false) {
  if (lock) {
    const [[held]] = await db.query('SELECT `id` FROM `vacate_notice` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [publicId, owner]);
    if (!held) throw notFound('vacancy');
  }
  const [[row]] = await db.query(`${SELECT} WHERE vn.public_id = ? AND vn.owner_account_id = ? LIMIT 1`, [publicId, owner]);
  if (!row) throw notFound('vacancy');
  return row;
}

// POST /vacancies { tenancy_id, planned_date }. A notice the owner types in (a phone call, a letter). It is born confirmed: the owner heard it first hand.
async function create(owner, body, ctx) {
  onlyFields(body, ['tenancy_id', 'planned_date']);
  if (typeof body.tenancy_id !== 'string' || !UUID.test(body.tenancy_id)) throw propError(400, 'tenancy_id is invalid');
  const date = plannedDate(body.planned_date, { allowPast: false });
  const publicId = newPublicId();
  return withTransaction(async (conn) => {
    const [[t]] = await conn.query(
      'SELECT t.`id`, t.`tenant_id`, t.`property_id`, t.`status`, p.`public_id` AS property_public_id FROM `tenancy` t JOIN `property` p ON p.`id` = t.`property_id` AND p.`owner_account_id` = t.`owner_account_id` WHERE t.`public_id` = ? AND t.`owner_account_id` = ? LIMIT 1 FOR UPDATE',
      [body.tenancy_id.toLowerCase(), owner]
    );
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has already ended');
    const [[live]] = await conn.query(`SELECT \`public_id\` FROM \`vacate_notice\` WHERE \`tenancy_id\` = ? AND \`status\` IN (${LIVE.map(() => '?').join(',')}) LIMIT 1`, [t.id, ...LIVE]);
    if (live) throw propError(409, 'this tenancy already has a move out notice: change that one instead', { vacancy_id: live.public_id });
    await conn.query(
      "INSERT INTO `vacate_notice` (`public_id`, `owner_account_id`, `property_id`, `tenancy_id`, `tenant_id`, `planned_date`, `channel`, `status`) VALUES (?, ?, ?, ?, ?, ?, 'manual', 'confirmed')",
      [publicId, owner, t.property_id, t.id, t.tenant_id, date]
    );
    await audit.recordStrict(ctx, {
      action: ACTIONS.VACANCY_CREATE, entityType: 'vacate_notice', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Move out notice entered for ${date}`, changes: { planned_date: { from: null, to: date }, status: { from: null, to: 'confirmed' } },
    }, conn);
    return { vacancy: serialize(await loadOne(owner, publicId, conn), today()) };
  });
}

const NEXT = {
  confirm:       { to: 'confirmed', from: ['open', 'acknowledged', 'confirmed', 'relisted'] },
  mark_relisted: { to: 'relisted',  from: ['open', 'acknowledged', 'confirmed'] },
  cancel:        { to: 'cancelled', from: ['open', 'acknowledged', 'confirmed', 'relisted'] },
};

// PATCH /vacancies/:id { action: confirm | mark_relisted | cancel, planned_date? }. planned_date is only for confirm (the owner agreed another date).
async function act(owner, vacancyPublicId, body, ctx) {
  onlyFields(body, ['action', 'planned_date']);
  if (!ACTIONS_LIST.includes(body.action)) throw propError(400, `action must be one of: ${ACTIONS_LIST.join(', ')}`);
  if (body.planned_date !== undefined && body.action !== 'confirm') throw propError(400, 'planned_date can only be changed when confirming');
  const publicId = pathId(vacancyPublicId, 'vacancy');
  const rule = NEXT[body.action];
  return withTransaction(async (conn) => {
    const before = await loadOne(owner, publicId, conn, true);
    if (before.status === 'cancelled') throw propError(409, 'this notice was cancelled');
    if (before.tenancy_status !== 'active') throw propError(409, 'this tenancy has already ended');
    if (!rule.from.includes(before.status)) throw propError(409, `a notice that is ${before.status} can not be ${rule.to}`);
    const newDate = body.planned_date === undefined ? null : plannedDate(body.planned_date, { allowPast: false });
    const oldDate = String(before.planned_date).slice(0, 10);
    await conn.query('UPDATE `vacate_notice` SET `status` = ?, `planned_date` = COALESCE(?, `planned_date`) WHERE `id` = ?', [rule.to, newDate, before.id]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.VACANCY_UPDATE, entityType: 'vacate_notice', entityPublicId: publicId, propertyPublicId: before.property_public_id,
      summary: `Move out notice ${body.action.replace('_', ' ')}`,
      changes: { status: { from: before.status, to: rule.to }, ...(newDate && newDate !== oldDate ? { planned_date: { from: oldDate, to: newDate } } : {}) },
    }, conn);
    return { vacancy: serialize(await loadOne(owner, publicId, conn), today()) };
  });
}

module.exports = { listUpcoming, create, act };
