'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const { UUID } = require('../../middleware/requestId');
const { isBedBasis, monthlyRentPaise } = require('../../utils/rentBasis');
const { effectiveBedRentPaise } = require('../../utils/rent');
const ist = require('../../utils/ist');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { parseBody, queryEnum, queryUuid, queryLimit, single } = require('./validate');
const { n, notFound, pathId, iso, rupees, today, TENANCY_SELECT, serializeTenancy, dueTotals, emptyDue } = require('./common');
const ledger = require('./ledger');
const payments = require('./payments.service');
const rateCard = require('../ratecard/ratecard.service');
const planLimits = require('../account/planLimits');

const EARLIEST = '2000-01-01';

function serializeCharge(r, todayDate) {
  const amount = n(r.amount_paise);
  const paid = n(r.paid);
  const outstanding = Math.max(0, amount - paid);
  return {
    public_id:         r.public_id,
    kind:              r.kind,
    extra_id:          r.extra_public_id || null,
    description:       r.description || null,
    // A utility charge says which bill it came from: the type, the month, the units, and whether a photo or a bill document can be opened.
    utility:           r.ub_public_id ? { bill_id: r.ub_public_id, utility_type: r.ub_type, period_ym: r.ub_period, units: r.ub_units != null ? n(r.ub_units) : null, has_file: Number(r.ub_has_file) === 1 } : null,
    period_start:      r.period_start,
    period_end:        r.period_end,
    due_date:          r.due_date,
    days_in_period:    n(r.days_in_period),
    days_charged:      n(r.days_charged),
    full_paise:        n(r.full_paise),
    base_paise:        n(r.base_paise),
    gst_paise:         n(r.gst_paise),
    amount_paise:      amount,
    paid_paise:        paid,
    outstanding_paise: outstanding,
    status:            ledger.chargeStatus({ amount_paise: amount, outstanding, due_date: r.due_date }, todayDate),
  };
}

async function chargesOf(db, ownerAccountId, tenancyId, todayDate) {
  const [rows] = await db.query(
    `SELECT c.*, x.public_id AS extra_public_id, ub.public_id AS ub_public_id, ua.utility_type AS ub_type, ub.period_ym AS ub_period, ub.units AS ub_units,
            (ub.doc_key IS NOT NULL OR mr.photo_key IS NOT NULL) AS ub_has_file, CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS paid
       FROM \`rent_charge\` c
       LEFT JOIN \`tenancy_extra\` x ON x.id = c.extra_id
       LEFT JOIN \`utility_bill\` ub ON ub.id = c.utility_bill_id
       LEFT JOIN \`utility_account\` ua ON ua.id = ub.utility_account_id
       LEFT JOIN \`meter_reading\` mr ON mr.id = ub.meter_reading_id
       LEFT JOIN \`payment_allocation\` a ON a.charge_id = c.id
      WHERE c.tenancy_id = ? AND c.owner_account_id = ?
      GROUP BY c.id, x.public_id, ub.public_id, ua.utility_type, ub.period_ym, ub.units, ub.doc_key, mr.photo_key
      ORDER BY c.period_start DESC, c.kind, c.id`,
    [tenancyId, ownerAccountId]
  );
  return rows.map((r) => serializeCharge(r, todayDate));
}

function serializeOccupant(r) {
  return { public_id: r.public_id, name: r.name, relation: r.relation || null, id_last4: r.id_last4 || null, phone: r.phone || null };
}

function serializeExtra(r) {
  return {
    public_id: r.public_id, name: r.name, amount_paise: n(r.amount_paise), prorate: n(r.prorate) === 1, active: n(r.active) === 1,
    start_date: r.start_date, end_date: r.end_date || null,
  };
}

// The whole picture of one tenancy: the agreement, occupants, extras, every charge, payments, credit, deposit and what is due.
async function buildDetail(db, ownerAccountId, internalId, todayDate) {
  const [[row]] = await db.query(`${TENANCY_SELECT} WHERE t.id = ? AND t.owner_account_id = ? LIMIT 1`, [internalId, ownerAccountId]);
  if (!row) return null;
  const [occupants] = await db.query('SELECT * FROM `tenancy_occupant` WHERE `tenancy_id` = ? AND `owner_account_id` = ? ORDER BY `id`', [internalId, ownerAccountId]);
  const [extras] = await db.query('SELECT * FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ? ORDER BY `id`', [internalId, ownerAccountId]);
  const charges = await chargesOf(db, ownerAccountId, internalId, todayDate);
  const [payRows] = await db.query(`${payments.PAYMENT_SELECT} WHERE pay.tenancy_id = ? AND pay.owner_account_id = ? ORDER BY pay.id DESC LIMIT 200`, [internalId, ownerAccountId]);
  const credit = (await ledger.creditPool(db, ownerAccountId, internalId)).total;
  const deposit = await ledger.depositState(db, ownerAccountId, internalId);
  const dues = (await dueTotals(ownerAccountId, [internalId], todayDate, db)).get(internalId) || emptyDue();
  const owing = charges.filter((c) => c.outstanding_paise > 0).sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : 0));
  return {
    ...serializeTenancy(row),
    occupants: occupants.map(serializeOccupant),
    extras: extras.map(serializeExtra),
    ledger: {
      charges,
      payments: payRows.map(payments.serializePayment),
      credit_paise: credit,
      deposit: { expected_paise: n(row.deposit_expected_paise), ...deposit },
      overdue_paise: dues.overdue_paise,
      pending_paise: dues.pending_paise,
      next_due: owing.length > 0 ? { charge_id: owing[0].public_id, due_date: owing[0].due_date, outstanding_paise: owing[0].outstanding_paise } : null,
    },
  };
}

async function detailByPublicId(db, ownerAccountId, publicId, todayDate) {
  const [[row]] = await db.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!row) throw notFound('tenancy');
  return buildDetail(db, ownerAccountId, row.id, todayDate);
}

// The unit the new tenancy sits on, its property and the settings that become the tenancy's own snapshot.
async function unitInfo(conn, ownerAccountId, roomId) {
  const [[row]] = await conn.query(
    `SELECT p.id AS property_id, p.public_id AS property_public_id, p.name AS property_name, p.status AS property_status,
            pc.gst_enabled AS pc_gst_enabled, pc.gst_rate_bps AS pc_gst_rate_bps, pc.escalation_enabled AS pc_esc_enabled,
            pc.escalation_pct_bps AS pc_esc_pct, pc.escalation_cycle_months AS pc_esc_cycle, pc.proration_enabled AS pc_proration
       FROM \`room\` r
       JOIN \`floor\` f    ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
       LEFT JOIN \`property_config\` pc ON pc.property_id = p.id AND pc.owner_account_id = p.owner_account_id
      WHERE r.id = ? AND r.owner_account_id = ? LIMIT 1`,
    [roomId, ownerAccountId]
  );
  return row;
}

// GST of the unit: its own override when set, otherwise the property default.
function inheritedGst(room, info) {
  const propertyOn = n(info.pc_gst_enabled || 0) === 1;
  const propertyRate = n(info.pc_gst_rate_bps || 0);
  if (room.gst_override !== null && room.gst_override !== undefined) {
    if (n(room.gst_override) !== 1) return { enabled: false, rate: 0 };
    return { enabled: true, rate: room.gst_rate_bps_override ? n(room.gst_rate_bps_override) : propertyRate };
  }
  return { enabled: propertyOn, rate: propertyOn ? propertyRate : 0 };
}

function resolveSnapshots(data, room, info) {
  const gstInherited = inheritedGst(room, info);
  let gstEnabled = gstInherited.enabled;
  let gstRate = gstInherited.rate;
  if (data.gst_rate_bps !== undefined && data.gst_enabled !== true) throw propError(400, 'gst_rate_bps needs gst_enabled true');
  if (data.gst_enabled !== undefined) {
    gstEnabled = data.gst_enabled;
    gstRate = gstEnabled ? (data.gst_rate_bps !== undefined ? data.gst_rate_bps : gstInherited.rate) : 0;
  }
  if (gstEnabled && gstRate === 0) throw propError(400, 'gst_rate_bps is required when GST is on and no rate is set on the unit or the property');

  if ((data.escalation_pct_bps !== undefined || data.escalation_cycle_months !== undefined) && data.escalation_enabled !== true) {
    throw propError(400, 'escalation_pct_bps and escalation_cycle_months need escalation_enabled true');
  }
  let escEnabled = n(info.pc_esc_enabled || 0) === 1;
  let escPct = n(info.pc_esc_pct || 0);
  let escCycle = n(info.pc_esc_cycle || 12) || 12;
  if (data.escalation_enabled !== undefined) escEnabled = data.escalation_enabled;
  if (data.escalation_pct_bps !== undefined) escPct = data.escalation_pct_bps;
  if (data.escalation_cycle_months !== undefined) escCycle = data.escalation_cycle_months;
  if (escEnabled && escPct === 0) throw propError(400, 'escalation_pct_bps is required when the yearly rent increase is on and the property has no percent set');
  if (!escEnabled) escPct = 0;

  const proration = data.proration_enabled !== undefined ? data.proration_enabled : (info.pc_proration === null || info.pc_proration === undefined ? true : n(info.pc_proration) === 1);
  return { gstEnabled, gstRate, escEnabled, escPct, escCycle, proration };
}

async function insertExtra(conn, ownerAccountId, tenancyId, tenancyStart, x, todayDate, { defaultStart, recurringDefaultId = null }) {
  const start = x.start_date || defaultStart;
  if (start < tenancyStart) throw propError(400, 'an extra can not start before the tenancy starts');
  if (x.end_date && x.end_date < start) throw propError(400, 'end_date can not be before start_date');
  const publicId = newPublicId();
  const [res] = await conn.query(
    'INSERT INTO `tenancy_extra` (`public_id`, `owner_account_id`, `tenancy_id`, `name`, `amount_paise`, `prorate`, `active`, `start_date`, `end_date`, `recurring_default_id`) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
    [publicId, ownerAccountId, tenancyId, x.name, x.amount_paise, x.prorate === undefined || x.prorate ? 1 : 0, start, x.end_date || null, recurringDefaultId]
  );
  return { id: res.insertId, public_id: publicId, start };
}

// Giving a tenant a flat, room or bed also switches their tenant app login on (starting password, no manual step), so host and tenant can talk at once.
async function createTenancy(ownerAccountId, body, ctx) {
  const out = await createTenancyCore(ownerAccountId, body, ctx);
  const tenantId = body && typeof body === 'object' ? body.tenant_id : null;
  if (tenantId) await require('../tenantapp/access.service').autoEnable(ownerAccountId, String(tenantId).toLowerCase(), ctx);
  return out;
}

async function createTenancyCore(ownerAccountId, body, ctx) {
  const data = parseBody('tenancy', 'create', body);
  const todayDate = today();
  if (data.start_date < EARLIEST || data.start_date > ist.addDays(todayDate, 366)) throw propError(400, 'start_date is outside the allowed range');

  try {
    return await withTransaction(async (conn) => {
      // Lock order is always tenant, unit (room), bed, so two requests never wait on each other in a circle.
      const [[tenant]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [data.tenant_id, ownerAccountId]);
      if (!tenant) throw notFound('tenant');
      if (tenant.status !== 'active') throw propError(409, 'this tenant is archived, restore the tenant first');
      // Plan limit (Brick POL1): an account already over its unit limit (a downgrade) can not start new tenancies. Existing ones are never touched.
      await planLimits.assertCanAdd(conn, ownerAccountId, 0);

      let roomId;
      if (data.bed_id) {
        const [[b]] = await conn.query(
          `SELECT b.\`room_id\`, r.\`public_id\` AS room_public_id FROM \`bed\` b JOIN \`room\` r ON r.id = b.room_id AND r.owner_account_id = b.owner_account_id
            WHERE b.\`public_id\` = ? AND b.\`owner_account_id\` = ? LIMIT 1`,
          [data.bed_id, ownerAccountId]
        );
        if (!b) throw notFound('bed');
        if (data.room_id && data.room_id !== b.room_public_id) throw propError(400, 'bed_id does not belong to room_id');
        roomId = b.room_id;
      } else if (data.room_id) {
        const [[r]] = await conn.query('SELECT `id` FROM `room` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [data.room_id, ownerAccountId]);
        if (!r) throw notFound('unit');
        roomId = r.id;
      } else {
        throw propError(400, 'room_id is required (and bed_id for a bed based unit)');
      }

      const [[room]] = await conn.query('SELECT * FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [roomId, ownerAccountId]);
      if (!room) throw notFound('unit');
      const bedBased = isBedBasis(room.rent_basis);
      let bed = null;
      if (bedBased) {
        if (!data.bed_id) throw propError(400, 'bed_id is required for a bed based unit');
        const [[b]] = await conn.query('SELECT * FROM `bed` WHERE `public_id` = ? AND `owner_account_id` = ? AND `room_id` = ? LIMIT 1 FOR UPDATE', [data.bed_id, ownerAccountId, room.id]);
        if (!b) throw notFound('bed');
        bed = b;
      } else if (data.bed_id) {
        throw propError(400, 'bed_id is not allowed for a whole unit, a tenancy covers the whole unit');
      }

      const info = await unitInfo(conn, ownerAccountId, room.id);
      if (!info) throw notFound('unit');
      if (room.status !== 'active' || info.property_status !== 'active') throw propError(409, 'this unit or its property is inactive');

      const [[open]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM `tenancy` WHERE `owner_account_id` = ? AND `status` = \'active\' AND (`bed_id` = ? OR (`room_id` = ? AND `bed_id` IS NULL))',
        [ownerAccountId, bed ? bed.id : 0, room.id]
      );
      if (n(open.cnt) > 0) throw propError(409, bed ? 'this bed already has an open tenancy' : 'this unit already has an open tenancy');

      let rent;
      try {
        if (data.rent_paise !== undefined) rent = data.rent_paise;
        else if (bed) rent = effectiveBedRentPaise(bed, room);
        else rent = monthlyRentPaise(room);
      } catch (_err) {
        throw propError(400, 'the rent of this unit can not be worked out, send rent_paise');
      }
      if (!Number.isSafeInteger(rent) || rent <= 0) throw propError(400, 'rent_paise must be above 0, set the rent of the unit or send rent_paise');

      const snap = resolveSnapshots(data, room, info);

      // The rate card (Brick D1). It only fills what the request left out, and only what the owner has set there. Nothing is invented:
      // a deposit not set anywhere is 0, a due day not set anywhere is a 400, and no card means no extras.
      const card = await rateCard.tenancyDefaults(conn, ownerAccountId, info.property_id, { monthlyRent: rent, bedBased: Boolean(bed) });
      const dueDay = data.due_day !== undefined ? data.due_day : card.due_day;
      if (dueDay === null || dueDay === undefined) throw propError(400, 'due_day is required: send it, or set a suggested due day in Property settings, Rate card');
      const deposit = data.deposit_expected_paise !== undefined ? data.deposit_expected_paise : (card.deposit_expected_paise || 0);
      const extrasToAttach = data.extras !== undefined ? data.extras.map((x) => ({ x, source: null })) : card.extras.map((d) => ({ x: { name: d.name, amount_paise: d.amount_paise, prorate: d.prorate }, source: d.recurring_default_id }));
      const applied = { due_day: data.due_day === undefined, deposit: data.deposit_expected_paise === undefined && card.deposit_expected_paise !== null, extras: data.extras === undefined && card.extras.length > 0 };
      const nextEscalation = snap.escEnabled ? ist.addMonths(data.start_date, snap.escCycle) : null;

      const publicId = newPublicId();
      const [res] = await conn.query(
        `INSERT INTO \`tenancy\`
           (\`public_id\`, \`owner_account_id\`, \`property_id\`, \`tenant_id\`, \`room_id\`, \`bed_id\`, \`start_date\`, \`status\`, \`rent_paise\`, \`due_day\`,
            \`deposit_expected_paise\`, \`proration_enabled\`, \`gst_enabled\`, \`gst_rate_bps\`, \`escalation_enabled\`, \`escalation_pct_bps\`,
            \`escalation_cycle_months\`, \`next_escalation_on\`, \`notes\`, \`late_fee_enabled\`, \`late_fee_paise_per_day\`, \`late_fee_grace_days\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [publicId, ownerAccountId, info.property_id, tenant.id, room.id, bed ? bed.id : null, data.start_date, rent, dueDay,
          deposit, snap.proration ? 1 : 0, snap.gstEnabled ? 1 : 0, snap.gstRate, snap.escEnabled ? 1 : 0, snap.escPct,
          snap.escCycle, nextEscalation, data.notes || null,
          card.late_fee.enabled ? 1 : 0, card.late_fee.paise_per_day, card.late_fee.grace_days]
      );
      if (bed) await conn.query("UPDATE `bed` SET `status` = 'occupied' WHERE `id` = ? AND `owner_account_id` = ?", [bed.id, ownerAccountId]);

      for (const { x, source } of extrasToAttach) await insertExtra(conn, ownerAccountId, res.insertId, data.start_date, x, todayDate, { defaultStart: data.start_date, recurringDefaultId: source });

      const t = await ledger.lockTenancy(conn, ownerAccountId, 'id', res.insertId);
      await ledger.generateCharges(conn, ctx, t, todayDate);
      await ledger.settleCredit(conn, ownerAccountId, t.id);
      // Opening balance (Brick POL1): remembered on the tenancy, then applied in this same transaction. If it ever is not applied, the
      // tenancy shows opening.pending and POST /tenancies/:id/opening-balance/retry finishes it.
      if (n(data.opening_deposit_paise || 0) > 0 || n(data.opening_due_paise || 0) > 0) {
        await conn.query('UPDATE `tenancy` SET `opening_deposit_paise` = ?, `opening_due_paise` = ? WHERE `id` = ?', [data.opening_deposit_paise || 0, data.opening_due_paise || 0, res.insertId]);
        await ledger.applyOpening(conn, ownerAccountId, res.insertId);
      }

      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANCY_ASSIGN, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: info.property_public_id,
        summary: `Assigned ${audit.quote(tenant.name)} to ${audit.quote(bed ? `${room.name} / ${bed.label}` : room.name)} in ${audit.quote(info.property_name)} from ${data.start_date}, rent ${rupees(rent)}`,
        changes: {
          start_date: { from: null, to: data.start_date }, rent_paise: { from: null, to: rent }, due_day: { from: null, to: dueDay },
          deposit_expected_paise: { from: null, to: deposit }, proration_enabled: { from: null, to: snap.proration },
          gst_enabled: { from: null, to: snap.gstEnabled }, escalation_enabled: { from: null, to: snap.escEnabled },
        },
      }, conn);

      return { tenancy: await buildDetail(conn, ownerAccountId, res.insertId, todayDate), applied_defaults: applied };
    });
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'this unit already has an open tenancy');
    throw err;
  }
}

// What a new tenancy on this unit or bed would start with (Brick D1): its rent and what the rate card fills in. Read only, nothing is
// saved. Every card value is null (or an empty list) until the owner sets it, and every one of them can be changed in the request.
async function getDefaults(ownerAccountId, query) {
  const roomPublic = queryUuid(query.room_id, 'room_id');
  const bedPublic = queryUuid(query.bed_id, 'bed_id');
  if (!roomPublic && !bedPublic) throw propError(400, 'room_id or bed_id is required');
  let room;
  let bed = null;
  if (bedPublic) {
    const [[b]] = await pool.query('SELECT * FROM `bed` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [bedPublic, ownerAccountId]);
    if (!b) throw notFound('bed');
    bed = b;
    [[room]] = await pool.query('SELECT * FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [b.room_id, ownerAccountId]);
    if (roomPublic && roomPublic !== room.public_id) throw propError(400, 'bed_id does not belong to room_id');
  } else {
    [[room]] = await pool.query('SELECT * FROM `room` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [roomPublic, ownerAccountId]);
    if (!room) throw notFound('unit');
    if (isBedBasis(room.rent_basis)) throw propError(400, 'bed_id is required for a bed based unit');
  }
  let rent = null;
  try { rent = bed ? effectiveBedRentPaise(bed, room) : monthlyRentPaise(room); } catch (_err) { rent = null; }
  const info = await unitInfo(pool, ownerAccountId, room.id);
  const card = await rateCard.tenancyDefaults(pool, ownerAccountId, info.property_id, { monthlyRent: rent, bedBased: Boolean(bed) });
  return {
    rent_paise: rent,
    deposit_expected_paise: card.deposit_expected_paise,
    due_day: card.due_day,
    extras: card.extras.map((d) => ({ name: d.name, amount_paise: d.amount_paise, prorate: d.prorate })),
    late_fee: card.late_fee,
  };
}

async function listTenancies(ownerAccountId, query) {
  const propertyId = queryUuid(query.property_id, 'property_id');
  const tenantId = queryUuid(query.tenant_id, 'tenant_id');
  const status = queryEnum(query.status, 'status', ['active', 'ended']);
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');
  const todayDate = today();

  const where = ['t.`owner_account_id` = ?'];
  const params = [ownerAccountId];
  if (propertyId) {
    const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyId, ownerAccountId]);
    if (!p) throw notFound('property');
    where.push('t.`property_id` = ?'); params.push(p.id);
  }
  if (tenantId) {
    const [[te]] = await pool.query('SELECT `id` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenantId, ownerAccountId]);
    if (!te) throw notFound('tenant');
    where.push('t.`tenant_id` = ?'); params.push(te.id);
  }
  if (status) { where.push('t.`status` = ?'); params.push(status); }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[cursor]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), ownerAccountId]);
    if (!cursor) throw propError(400, 'before is not a valid cursor');
    where.push('t.`id` < ?'); params.push(cursor.id);
  }
  const [rows] = await pool.query(`${TENANCY_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  const dues = await dueTotals(ownerAccountId, page.map((r) => r.id), todayDate);
  return {
    tenancies: page.map((r) => ({ ...serializeTenancy(r), ...(dues.get(r.id) || emptyDue()) })),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

async function getTenancy(ownerAccountId, tenancyPublicId) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  return { tenancy: await detailByPublicId(pool, ownerAccountId, publicId, today()) };
}

async function listCharges(ownerAccountId, tenancyPublicId) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const [[row]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!row) throw notFound('tenancy');
  return { charges: await chargesOf(pool, ownerAccountId, row.id, today()) };
}

// PATCH: the due day and the note only. Money terms move through rent-change. A new due day applies to charges made from now on.
async function updateTenancy(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('tenancy', 'update', body);
  const todayDate = today();
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (data.due_day !== undefined && t.status !== 'active') throw propError(409, 'the due day of an ended tenancy can not be changed');
    const changes = {};
    if (data.due_day !== undefined && data.due_day !== n(t.due_day)) changes.due_day = { from: n(t.due_day), to: data.due_day };
    if (data.notes !== undefined && data.notes !== (t.notes || null)) changes.notes = { from: '[redacted]', to: '[redacted]' };
    if (audit.hasChanges(changes)) {
      const sets = [];
      const vals = [];
      if (data.due_day !== undefined) { sets.push('`due_day` = ?'); vals.push(data.due_day); }
      if (data.notes !== undefined) { sets.push('`notes` = ?'); vals.push(data.notes); }
      await conn.query(`UPDATE \`tenancy\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, t.id, ownerAccountId]);
      await audit.record(ctx, {
        action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
        summary: `Updated tenancy: ${Object.keys(changes).join(', ')}`, changes,
      }, conn);
    }
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate) };
  });
}

// Owner only. The new rent applies from the first period that starts on or after effective_from, and only to charges not yet made.
async function changeRent(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('rentChange', 'create', body);
  const todayDate = today();
  if (data.effective_from < EARLIEST || data.effective_from > ist.addDays(todayDate, 3660)) throw propError(400, 'effective_from is outside the allowed range');
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'the rent of an ended tenancy can not be changed');

    const startMonth = ist.monthStart(t.start_date);
    let period = data.effective_from === ist.monthStart(data.effective_from) ? data.effective_from : ist.addMonths(ist.monthStart(data.effective_from), 1);
    if (period < startMonth) period = startMonth;

    const [[last]] = await conn.query('SELECT MAX(`period_start`) AS last_period FROM `rent_charge` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `kind` = \'rent\'', [t.id, ownerAccountId]);
    const nextPeriod = last.last_period ? ist.addMonths(last.last_period, 1) : startMonth;
    const applyNow = period <= nextPeriod;
    const before = n(t.rent_paise);
    await conn.query(
      'INSERT INTO `tenancy_rent_change` (`owner_account_id`, `tenancy_id`, `effective_from`, `effective_period`, `new_rent_paise`, `created_by_user_id`, `applied_at`) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [ownerAccountId, t.id, data.effective_from, period, data.new_rent_paise, ctx.actorUserId || null, applyNow ? new Date() : null]
    );
    if (applyNow) await conn.query('UPDATE `tenancy` SET `rent_paise` = ? WHERE `id` = ? AND `owner_account_id` = ?', [data.new_rent_paise, t.id, ownerAccountId]);

    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANCY_RENT_CHANGED, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Rent changed from ${rupees(before)} to ${rupees(data.new_rent_paise)} for periods starting ${period} onward${applyNow ? '' : ' (scheduled)'}`,
      changes: { rent_paise: { from: before, to: data.new_rent_paise }, effective_period: { from: null, to: period } },
    }, conn);
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate), effective_period: period, applied: applyNow };
  });
}

async function openTenancyForOccupants(conn, ownerAccountId, publicId) {
  const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
  if (!t) throw notFound('tenancy');
  return t;
}

async function addOccupant(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('occupant', 'create', body);
  return withTransaction(async (conn) => {
    const t = await openTenancyForOccupants(conn, ownerAccountId, publicId);
    if (t.status !== 'active') throw propError(409, 'this tenancy has ended');
    const [[room]] = await conn.query('SELECT `capacity`, `rent_basis` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [t.room_id, ownerAccountId]);
    if (isBedBasis(room.rent_basis)) throw propError(400, 'occupants can only be added to a whole unit');
    const [[cnt]] = await conn.query('SELECT COUNT(*) AS cnt FROM `tenancy_occupant` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [t.id, ownerAccountId]);
    if (1 + n(cnt.cnt) + 1 > n(room.capacity)) throw propError(409, `this unit holds at most ${n(room.capacity)} people including the tenant`);
    const occupantId = newPublicId();
    await conn.query(
      'INSERT INTO `tenancy_occupant` (`public_id`, `owner_account_id`, `tenancy_id`, `name`, `relation`, `id_last4`, `phone`) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [occupantId, ownerAccountId, t.id, data.name, data.relation || null, data.id_last4 || null, data.phone || null]
    );
    await audit.record(ctx, {
      action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Added occupant ${audit.quote(data.name)}`, changes: { occupant: { from: null, to: data.name } },
    }, conn);
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, today()) };
  });
}

async function removeOccupant(ownerAccountId, tenancyPublicId, occupantPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const occId = pathId(occupantPublicId, 'occupant');
  return withTransaction(async (conn) => {
    const t = await openTenancyForOccupants(conn, ownerAccountId, publicId);
    const [[occ]] = await conn.query('SELECT * FROM `tenancy_occupant` WHERE `public_id` = ? AND `tenancy_id` = ? AND `owner_account_id` = ? LIMIT 1', [occId, t.id, ownerAccountId]);
    if (!occ) throw notFound('occupant');
    await conn.query('DELETE FROM `tenancy_occupant` WHERE `id` = ? AND `owner_account_id` = ?', [occ.id, ownerAccountId]);
    await audit.record(ctx, {
      action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Removed occupant ${audit.quote(occ.name)}`, changes: { occupant: { from: occ.name, to: null } },
    }, conn);
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, today()) };
  });
}

// Extras change what is billed from now on, so the audit row is strict and charges that are now missing are made at once.
async function addExtra(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('extra', 'create', body);
  const todayDate = today();
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has ended');
    const extra = await insertExtra(conn, ownerAccountId, t.id, t.start_date, data, todayDate, { defaultStart: ist.maxDate(todayDate, t.start_date) });
    await ledger.generateCharges(conn, ctx, t, todayDate);
    await ledger.settleCredit(conn, ownerAccountId, t.id);
    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Added monthly extra ${audit.quote(data.name)} of ${rupees(data.amount_paise)} from ${extra.start}`,
      changes: { extra: { from: null, to: data.name }, extra_amount_paise: { from: null, to: data.amount_paise } },
    }, conn);
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate) };
  });
}

async function findExtra(conn, ownerAccountId, tenancyId, extraPublicId) {
  const [[x]] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `public_id` = ? AND `tenancy_id` = ? AND `owner_account_id` = ? LIMIT 1', [extraPublicId, tenancyId, ownerAccountId]);
  if (!x) throw notFound('extra');
  return x;
}

async function updateExtra(ownerAccountId, tenancyPublicId, extraPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const extraId = pathId(extraPublicId, 'extra');
  const data = parseBody('extra', 'update', body);
  const todayDate = today();
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has ended');
    const x = await findExtra(conn, ownerAccountId, t.id, extraId);
    if (data.end_date !== undefined && data.end_date !== null && data.end_date < x.start_date) throw propError(400, 'end_date can not be before start_date');
    const changes = {};
    const sets = [];
    const vals = [];
    if (data.name !== undefined && data.name !== x.name) { sets.push('`name` = ?'); vals.push(data.name); changes.name = { from: x.name, to: data.name }; }
    if (data.amount_paise !== undefined && data.amount_paise !== n(x.amount_paise)) { sets.push('`amount_paise` = ?'); vals.push(data.amount_paise); changes.amount_paise = { from: n(x.amount_paise), to: data.amount_paise }; }
    if (data.prorate !== undefined && (data.prorate ? 1 : 0) !== n(x.prorate)) { sets.push('`prorate` = ?'); vals.push(data.prorate ? 1 : 0); changes.prorate = { from: n(x.prorate) === 1, to: data.prorate }; }
    if (data.end_date !== undefined && data.end_date !== (x.end_date || null)) { sets.push('`end_date` = ?'); vals.push(data.end_date); changes.end_date = { from: x.end_date || null, to: data.end_date }; }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`tenancy_extra\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, x.id, ownerAccountId]);
      await ledger.generateCharges(conn, ctx, t, todayDate);
      await ledger.settleCredit(conn, ownerAccountId, t.id);
      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
        summary: `Changed monthly extra ${audit.quote(x.name)}: ${Object.keys(changes).join(', ')}`, changes,
      }, conn);
    }
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate) };
  });
}

// DELETE sets the extra inactive and ends it today. Charges already made stay, nothing is removed.
async function removeExtra(ownerAccountId, tenancyPublicId, extraPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const extraId = pathId(extraPublicId, 'extra');
  const todayDate = today();
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    const x = await findExtra(conn, ownerAccountId, t.id, extraId);
    if (n(x.active) === 1) {
      const end = x.end_date && x.end_date < todayDate ? x.end_date : todayDate;
      await conn.query('UPDATE `tenancy_extra` SET `active` = 0, `end_date` = ? WHERE `id` = ? AND `owner_account_id` = ?', [end, x.id, ownerAccountId]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANCY_UPDATE, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
        summary: `Stopped monthly extra ${audit.quote(x.name)} from ${end}`, changes: { extra: { from: x.name, to: null } },
      }, conn);
    }
    return { tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate) };
  });
}

// Owner only. Cuts the move out month, settles advance credit and the deposit to the paisa, frees the unit.
// With preview: true nothing is saved. The move out is worked out exactly as it would be (the cut month, the credit, the deposit held)
// and the transaction is rolled back, so the screen can show the final bill before anyone commits.
// Finishes the opening balance of a tenancy whose amounts are known but not in the ledger. Idempotent: running it again, or twice at once,
// returns the same rows and creates nothing more.
async function retryOpening(ownerAccountId, tenancyPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  return withTransaction(async (conn) => {
    const [[row]] = await conn.query('SELECT `id`, `opening_deposit_paise`, `opening_due_paise` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
    if (!row) throw notFound('tenancy');
    if (n(row.opening_deposit_paise || 0) === 0 && n(row.opening_due_paise || 0) === 0) throw propError(409, 'this tenancy has no opening balance to apply');
    const done = await ledger.applyOpening(conn, ownerAccountId, row.id);
    if (done.created > 0) {
      const [[p]] = await conn.query('SELECT p.`public_id` FROM `tenancy` t JOIN `property` p ON p.id = t.property_id WHERE t.id = ?', [row.id]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANCY_OPENING_APPLIED, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: p ? p.public_id : null,
        summary: 'Opening balance applied to the tenancy',
        changes: { opening_deposit_paise: { from: null, to: done.deposit_paise }, opening_due_paise: { from: null, to: done.due_paise } },
      }, conn);
    }
    return { opening: { deposit_paise: done.deposit_paise, due_paise: done.due_paise, applied: true, pending: false }, created: done.created, already: done.created === 0 };
  });
}

async function endTenancy(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('end', 'create', body);
  const todayDate = today();
  try {
    return await endInTransaction(ownerAccountId, publicId, data, ctx, todayDate);
  } catch (err) {
    if (err && err.previewResult) return err.previewResult;
    throw err;
  }
}

async function endInTransaction(ownerAccountId, publicId, data, ctx, todayDate) {
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has already ended');
    if (data.end_date < t.start_date) throw propError(400, 'end_date can not be before the start date');
    if (data.end_date > todayDate) throw propError(400, 'end_date can not be in the future');

    t.end_date = data.end_date;
    await ledger.generateCharges(conn, ctx, t, todayDate);
    const restated = await ledger.restateForMoveOut(conn, t, data.end_date);
    await ledger.settleCredit(conn, ownerAccountId, t.id);

    const credit = (await ledger.creditPool(conn, ownerAccountId, t.id)).total;
    if (data.preview) {
      const owedNow = (await ledger.outstandingCharges(conn, ownerAccountId, t.id)).reduce((s, c) => s + c.outstanding, 0);
      throw Object.assign(new Error('preview'), {
        previewResult: {
          preview: true,
          end_date: data.end_date,
          credit_paise: credit,
          owed_paise: owedNow,
          deposit: await ledger.depositState(conn, ownerAccountId, t.id),
          charges_restated: restated,
          charges: await chargesOf(conn, ownerAccountId, t.id, todayDate),
        },
      });
    }
    const creditRefund = data.credit_refund_paise || 0;
    if (credit > 0 && creditRefund !== credit) {
      throw propError(409, `advance credit is ${credit} paise and must be refunded exactly: send credit_refund_paise ${credit} (you sent ${creditRefund})`);
    }
    if (credit === 0 && creditRefund > 0) throw propError(409, `there is no advance credit to refund (you sent credit_refund_paise ${creditRefund})`);

    const dep = await ledger.depositState(conn, ownerAccountId, t.id);
    const deductions = data.deposit_deductions || [];
    const deducted = deductions.reduce((s, d) => s + d.amount_paise, 0);
    const depositRefund = data.deposit_refund_paise || 0;
    if (dep.held_paise !== deducted + depositRefund) {
      throw propError(409, `deposit held is ${dep.held_paise} paise but deductions (${deducted}) plus refund (${depositRefund}) is ${deducted + depositRefund}, they must be equal`);
    }

    const info = await payments.receiptInfo(conn, ownerAccountId, t);
    const method = data.refund_method || 'cash';
    const emptyPlan = { lines: [], allocated: 0, credit: 0 };
    const base = { method, reference: data.refund_reference || null, paidOn: todayDate, note: 'Refund at move out', userId: ctx.actorUserId, plan: emptyPlan, info };

    for (const d of deductions) {
      await conn.query('INSERT INTO `tenancy_deposit_deduction` (`owner_account_id`, `tenancy_id`, `reason`, `amount_paise`) VALUES (?, ?, ?, ?)', [ownerAccountId, t.id, d.reason, d.amount_paise]);
    }
    if (creditRefund > 0) {
      const row = await payments.insertPayment(conn, ownerAccountId, t, { ...base, kind: 'rent_refund', amount: creditRefund });
      await audit.recordStrict(ctx, {
        action: ACTIONS.RENT_PAYMENT_RECORDED, entityType: 'payment', entityPublicId: row.public_id, propertyPublicId: t.property_public_id,
        summary: `Refunded advance rent ${rupees(creditRefund)} to ${audit.quote(info.tenant_name)} at move out (receipt ${row.receipt_no})`,
        changes: { kind: { from: null, to: 'rent_refund' }, amount_paise: { from: null, to: creditRefund }, receipt_no: { from: null, to: row.receipt_no }, reference: { from: null, to: data.refund_reference || null } },
      }, conn);
    }
    if (depositRefund > 0) {
      const row = await payments.insertPayment(conn, ownerAccountId, t, { ...base, kind: 'deposit_refund', amount: depositRefund });
      await audit.recordStrict(ctx, {
        action: ACTIONS.DEPOSIT_REFUNDED, entityType: 'payment', entityPublicId: row.public_id, propertyPublicId: t.property_public_id,
        summary: `Refunded deposit ${rupees(depositRefund)} to ${audit.quote(info.tenant_name)} at move out (receipt ${row.receipt_no})`,
        changes: { kind: { from: null, to: 'deposit_refund' }, amount_paise: { from: null, to: depositRefund }, receipt_no: { from: null, to: row.receipt_no }, reference: { from: null, to: data.refund_reference || null } },
      }, conn);
    }

    await conn.query("UPDATE `tenancy` SET `status` = 'ended', `end_date` = ?, `end_reason` = ? WHERE `id` = ? AND `owner_account_id` = ?", [data.end_date, data.end_reason || null, t.id, ownerAccountId]);
    if (t.bed_id) await conn.query("UPDATE `bed` SET `status` = 'vacant' WHERE `id` = ? AND `owner_account_id` = ?", [t.bed_id, ownerAccountId]);

    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANCY_END, entityType: 'tenancy', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `Ended the tenancy of ${audit.quote(info.tenant_name)} on ${audit.quote(info.unit_label)} on ${data.end_date}. Advance refunded ${rupees(creditRefund)}, deposit refunded ${rupees(depositRefund)}, deposit kept ${rupees(deducted)}`,
      changes: {
        status: { from: 'active', to: 'ended' }, end_date: { from: null, to: data.end_date },
        credit_refund_paise: { from: null, to: creditRefund }, deposit_refund_paise: { from: null, to: depositRefund }, deposit_deducted_paise: { from: null, to: deducted },
        charges_restated: { from: null, to: restated },
      },
    }, conn);

    return {
      tenancy: await buildDetail(conn, ownerAccountId, t.id, todayDate),
      settlement: { credit_refund_paise: creditRefund, deposit_refund_paise: depositRefund, deposit_deducted_paise: deducted, charges_restated: restated },
    };
  });
}

module.exports = {
  retryOpening,
  getDefaults,
  createTenancy, listTenancies, getTenancy, listCharges, updateTenancy, changeRent, endTenancy,
  addOccupant, removeOccupant, addExtra, updateExtra, removeExtra, buildDetail, serializeCharge,
};
