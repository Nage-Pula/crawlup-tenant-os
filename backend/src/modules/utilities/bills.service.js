'use strict';

// Utility bills (Brick E1): readings, bills, and how a bill reaches tenants. A charge only reaches a tenant when a person distributes the
// bill (rule B). Everything the board or a meter produces first becomes a bill that waits "to_review". The app never takes a payment
// for a board: the tenant pays the owner through the usual UPI flow, and the owner pays the board on the board's own site.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { UUID } = require('../../middleware/requestId');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const ledger = require('../tenancy/ledger');
const { n, notFound, pathId, iso, rupees, today } = require('../tenancy/common');
const { queryEnum, queryUuid, queryLimit, single } = require('../tenancy/validate');
const ist = require('../../utils/ist');
const { newPublicId } = require('../../utils/ids');
const { getStorage, configured } = require('../../storage');
const { sniffFile } = require('../../utils/fileSniff');
const { findAccount } = require('./accounts.service');

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_PAISE = 100000000000;
const STATUSES = ['to_review', 'distributed', 'rejected'];
const TYPE_LABEL = { electricity: 'Electricity', water: 'Water', gas: 'Gas', other: 'Other' };

function period(value, name = 'period_ym') {
  if (typeof value !== 'string' || !PERIOD.test(value)) throw propError(400, `${name} must be a month like 2026-11`);
  if (value > ist.todayIST().slice(0, 7)) throw propError(400, `${name} can not be a month that has not started`);
  return value;
}
function whole(value, name, { min = 0, max = MAX_PAISE, label = 'a whole number' } = {}) {
  const raw = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(raw) || raw < min || raw > max) throw propError(400, `${name} must be ${label}${min > 0 ? ` of ${min} or more` : ''}`);
  return raw;
}
function reading(value, name) {
  const raw = typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(raw) || raw < 0 || raw > 2147483647) throw propError(400, `${name} must be a whole number of 0 or more`);
  return raw;
}
function dateOrNull(value, name) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !ist.isValidDate(value)) throw propError(400, `${name} must be a date like 2026-11-30`);
  return value;
}
function textOrNull(value, name, max) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw propError(400, `${name} must be a string`);
  const out = value.trim();
  if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  if (/[<>]/.test(out)) throw propError(400, `${name} must not contain angle brackets`);
  return out || null;
}
function onlyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
}

// What a stored file is called when it is sent back.
const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

async function storeFile(file, { allowPdf }) {
  if (!file) return null;
  if (!configured()) throw propError(503, 'files are not set up on this server');
  if (file.size > MAX_FILE_BYTES) throw propError(413, 'the file is too large (5 MB at most)');
  const ext = sniffFile(file.buffer, { allowPdf });
  if (!ext) throw propError(400, allowPdf ? 'the file must be a jpeg, png or webp picture, or a PDF' : 'the photo must be a jpeg, png or webp picture');
  return getStorage().put(file.buffer, ext);
}

// Serialisation

const BILL_SELECT = `
  SELECT b.*, p.public_id AS property_public_id, p.name AS property_name, ua.public_id AS account_public_id, ua.utility_type, ua.label AS account_label,
         ua.charge_method, ua.split_rule, ua.biller_name, r.public_id AS room_public_id, r.name AS room_name,
         m.prev_reading, m.curr_reading, m.rate_paise AS reading_rate, m.photo_key, m.note AS reading_note
    FROM utility_bill b
    JOIN property p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
    JOIN utility_account ua ON ua.id = b.utility_account_id AND ua.owner_account_id = b.owner_account_id
    LEFT JOIN room r ON r.id = ua.room_id
    LEFT JOIN meter_reading m ON m.id = b.meter_reading_id`;

function serializeBill(r, extra = {}) {
  return {
    public_id:     r.public_id,
    status:        r.status,
    source:        r.source,
    period_ym:     r.period_ym,
    amount_paise:  n(r.amount_paise),
    due_date:      r.due_date || null,
    units:         r.units != null ? n(r.units) : null,
    consumer_no:   r.consumer_no || null,
    has_file:      Boolean(r.doc_key || r.photo_key),
    reject_reason: r.reject_reason || null,
    distributed_at: r.distributed_at ? iso(r.distributed_at) : null,
    created_at:    iso(r.created_at),
    property:      { public_id: r.property_public_id, name: r.property_name },
    utility_account: { public_id: r.account_public_id, utility_type: r.utility_type, label: r.account_label || null, charge_method: r.charge_method, split_rule: r.split_rule, biller_name: r.biller_name || null },
    room:          r.room_public_id ? { public_id: r.room_public_id, name: r.room_name } : null,
    reading:       r.meter_reading_id ? { prev_reading: n(r.prev_reading), curr_reading: n(r.curr_reading), rate_paise: n(r.reading_rate), note: r.reading_note || null, has_photo: Boolean(r.photo_key) } : null,
    ...extra,
  };
}

async function findBill(owner, publicId, db = pool, lock = false) {
  const id = pathId(publicId, 'utility bill');
  // "FOR UPDATE OF b" is MySQL only (MariaDB 10.6 rejects it), so the bill row is locked on its own first and then read with its joins.
  if (lock) {
    const [[held]] = await db.query('SELECT `id` FROM `utility_bill` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
    if (!held) throw notFound('utility bill');
  }
  const [[row]] = await db.query(`${BILL_SELECT} WHERE b.public_id = ? AND b.owner_account_id = ? LIMIT 1`, [id, owner]);
  if (!row) throw notFound('utility bill');
  return row;
}

// Shares: who pays what

// The tenancies a bill can be charged to: open tenancies of the meter's room, or of the whole property, that had started by the end of the month.
async function targetsOf(conn, owner, account, periodYm) {
  const monthEnd = ist.monthEnd(`${periodYm}-01`);
  const params = [owner, account.property_id, monthEnd];
  let roomFilter = '';
  if (account.room_id) { roomFilter = ' AND t.room_id = ?'; params.push(account.room_id); }
  const [rows] = await conn.query(
    `SELECT t.id, t.public_id, t.room_id, t.bed_id, te.name AS tenant_name, r.name AS room_name, bd.label AS bed_label,
            (SELECT COUNT(*) FROM tenancy_occupant o WHERE o.tenancy_id = t.id) AS occupants
       FROM tenancy t
       JOIN tenant te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
       JOIN room r ON r.id = t.room_id AND r.owner_account_id = t.owner_account_id
       LEFT JOIN bed bd ON bd.id = t.bed_id AND bd.owner_account_id = t.owner_account_id
      WHERE t.owner_account_id = ? AND t.property_id = ? AND t.status = 'active' AND t.start_date <= ?${roomFilter}
      ORDER BY t.id`,
    params
  );
  return rows.map((t) => ({ ...t, heads: 1 + n(t.occupants) }));
}

function label(t) {
  return `${t.room_name}${t.bed_label ? ` / ${t.bed_label}` : ''}`;
}

// total split by weights, whole paise, each share rounded half up, the difference (at most a few paise) on the first share so the sum is exact.
// If rounding up would push the first share below 0, every share is rounded down instead and the remainder goes to the first.
function allocate(total, weights) {
  const W = weights.reduce((s, w) => s + BigInt(w), 0n);
  if (W === 0n) return weights.map(() => 0);
  const T = BigInt(total);
  const half = weights.map((w) => Number((2n * T * BigInt(w) + W) / (2n * W)));
  const diff = total - half.reduce((s, x) => s + x, 0);
  if (half[0] + diff >= 0) { half[0] += diff; return half; }
  const down = weights.map((w) => Number((T * BigInt(w)) / W));
  down[0] += total - down.reduce((s, x) => s + x, 0);
  return down;
}

// What each tenancy would be charged for this bill, by the rule of its account. Nothing is written.
async function computeShares(conn, owner, bill, account) {
  const targets = await targetsOf(conn, owner, account, bill.period_ym);
  if (targets.length === 0) return { shares: [], note: null, targets };
  const total = n(bill.amount_paise);
  let weights;
  let note = null;
  if (account.charge_method === 'fixed') {
    const fixed = n(account.fixed_paise);
    if (account.fixed_basis === 'per_head') weights = targets.map((t) => fixed * t.heads);
    else if (account.fixed_basis === 'per_unit') {
      const byRoom = new Map();
      for (const t of targets) byRoom.set(t.room_id, (byRoom.get(t.room_id) || 0) + 1);
      const seen = new Map();
      weights = targets.map((t) => {
        const k = byRoom.get(t.room_id);
        const i = seen.get(t.room_id) || 0;
        seen.set(t.room_id, i + 1);
        return allocate(fixed, Array(k).fill(1))[i];
      });
    } else weights = targets.map(() => fixed);
    if (weights.every((w) => w === 0)) weights = targets.map(() => 1);
  } else if (account.split_rule === 'whole_unit') {
    if (targets.length !== 1) throw propError(409, `this bill is for one whole unit but ${targets.length} tenancies are open there: change the split rule in Utilities settings`);
    weights = [1];
  } else if (account.split_rule === 'by_head') {
    weights = targets.map((t) => t.heads);
  } else {
    if (account.split_rule === 'by_reading') note = 'There are no readings for each bed yet, so this bill is shared equally.';
    weights = targets.map(() => 1);
  }
  const amounts = allocate(total, weights);
  return {
    shares: targets.map((t, i) => ({ tenancy_id: t.id, tenancy_public_id: t.public_id, tenant_name: t.tenant_name, unit_label: label(t), heads: t.heads, amount_paise: amounts[i] })),
    note,
    targets,
  };
}

function serializeShare(s) {
  return { tenancy_id: s.tenancy_public_id, tenant_name: s.tenant_name, unit_label: s.unit_label, heads: s.heads, amount_paise: s.amount_paise };
}

// GET /utility-bills/:id/shares
async function getShares(owner, billPublicId) {
  const bill = await findBill(owner, billPublicId);
  const account = await findAccount(owner, bill.account_public_id);
  const { shares, note } = await computeShares(pool, owner, bill, account);
  return { shares: shares.map(serializeShare), note, bill_amount_paise: n(bill.amount_paise), total_paise: shares.reduce((s, x) => s + x.amount_paise, 0) };
}

// GET /utility-accounts/:id/split-preview?amount_paise=&period_ym=: the same split for an amount that is not a bill yet (the reading screen).
async function splitPreview(owner, accountPublicId, query) {
  const account = await findAccount(owner, accountPublicId);
  const amount = whole(single(query.amount_paise, 'amount_paise'), 'amount_paise', { min: 0 });
  const ym = query.period_ym === undefined ? ist.todayIST().slice(0, 7) : period(single(query.period_ym, 'period_ym'));
  assertMeter(account);
  const { shares, note } = await computeShares(pool, owner, { period_ym: ym, amount_paise: amount }, account);
  return { shares: shares.map(serializeShare), note, total_paise: shares.reduce((s, x) => s + x.amount_paise, 0) };
}

// A meter is an account that can have readings and bills: one of a room, or the shared meter of the whole property.
function assertMeter(account) {
  if (account.charge_method === 'off') throw propError(409, 'this utility is switched off in Utilities settings');
  if (!account.room_id && account.meter_scope && account.meter_scope !== 'property' && account.charge_method !== 'fixed') {
    throw propError(409, `this is the setting for every ${account.meter_scope}: add the meter of a room first, then use that`);
  }
}

// Readings

async function lastReading(db, accountId) {
  const [[row]] = await db.query('SELECT * FROM `meter_reading` WHERE `utility_account_id` = ? ORDER BY `period_ym` DESC LIMIT 1', [accountId]);
  return row || null;
}

async function listReadings(owner, accountPublicId) {
  const account = await findAccount(owner, accountPublicId);
  const [rows] = await pool.query('SELECT * FROM `meter_reading` WHERE `utility_account_id` = ? AND `owner_account_id` = ? ORDER BY `period_ym` DESC LIMIT 24', [account.id, owner]);
  return {
    utility_account: { public_id: account.public_id, utility_type: account.utility_type, charge_method: account.charge_method, rate_paise: account.rate_paise != null ? n(account.rate_paise) : null, require_photo: Number(account.require_photo) === 1 },
    readings: rows.map((r) => ({ public_id: r.public_id, period_ym: r.period_ym, prev_reading: n(r.prev_reading), curr_reading: n(r.curr_reading), units: n(r.units), amount_paise: n(r.amount_paise), has_photo: Boolean(r.photo_key), note: r.note || null, created_at: iso(r.created_at) })),
  };
}

// POST /utility-accounts/:id/readings. units = current minus previous, amount = units times the rate (BigInt, whole paise).
async function recordReading(owner, accountPublicId, body, file, ctx) {
  onlyFields(body, ['period_ym', 'curr_reading', 'prev_reading', 'note']);
  const account = await findAccount(owner, accountPublicId);
  if (account.charge_method !== 'submeter') throw propError(409, 'readings are for a utility charged by submeter: set that in Utilities settings');
  assertMeter(account);
  if (Number(account.active) !== 1) throw propError(409, 'this meter is switched off');
  const ym = period(body.period_ym);
  const curr = reading(body.curr_reading, 'curr_reading');
  const note = textOrNull(body.note, 'note', 255);
  const startPrev = body.prev_reading === undefined || body.prev_reading === '' ? undefined : reading(body.prev_reading, 'prev_reading');
  if (!file && Number(account.require_photo) === 1) throw propError(400, 'a photo of the meter is required for this meter');
  const key = await storeFile(file, { allowPdf: false });

  try {
    return await withTransaction(async (conn) => {
      await conn.query('SELECT `id` FROM `utility_account` WHERE `id` = ? FOR UPDATE', [account.id]);
      const last = await lastReading(conn, account.id);
      let prev;
      if (last) {
        if (startPrev !== undefined && startPrev !== n(last.curr_reading)) throw propError(400, 'prev_reading is only for the first reading: the previous reading is the last one entered');
        if (ym <= last.period_ym) throw propError(409, `a reading for ${last.period_ym} or later is already entered`);
        prev = n(last.curr_reading);
      } else {
        if (startPrev === undefined) throw propError(400, 'prev_reading is required for the first reading of this meter: the number on the meter when you start');
        prev = startPrev;
      }
      if (curr < prev) throw propError(400, `curr_reading can not be below the previous reading (${prev})`);
      const units = curr - prev;
      const rate = n(account.rate_paise);
      const amountBig = BigInt(units) * BigInt(rate);
      if (amountBig > BigInt(MAX_PAISE)) throw propError(400, 'that reading gives an amount that is too large');
      const amount = Number(amountBig);

      const readingId = newPublicId();
      const [rres] = await conn.query(
        'INSERT INTO `meter_reading` (`public_id`, `owner_account_id`, `utility_account_id`, `period_ym`, `prev_reading`, `curr_reading`, `units`, `photo_key`, `amount_paise`, `rate_paise`, `note`, `created_by_user_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [readingId, owner, account.id, ym, prev, curr, units, key, amount, rate, note, ctx.actorUserId || null]
      );
      let bill = null;
      if (amount > 0) {
        const billId = newPublicId();
        await conn.query(
          'INSERT INTO `utility_bill` (`public_id`, `owner_account_id`, `property_id`, `utility_account_id`, `meter_reading_id`, `source`, `period_ym`, `amount_paise`, `units`, `status`, `created_by_user_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [billId, owner, account.property_id, account.id, rres.insertId, 'submeter', ym, amount, units, 'to_review', ctx.actorUserId || null]
        );
        bill = billId;
      }
      await audit.recordStrict(ctx, {
        action: ACTIONS.METER_READING_CREATE, entityType: 'meter_reading', entityPublicId: readingId, propertyPublicId: account.property_public_id,
        summary: `Meter reading ${ym} for ${account.utility_type}${account.room_name ? ` of room ${audit.quote(account.room_name)}` : ''} in ${audit.quote(account.property_name)}: ${units} units, ${rupees(amount)}`,
        changes: { curr_reading: { from: prev, to: curr }, amount_paise: { from: null, to: amount } },
      }, conn);
      const billRow = bill ? await findBill(owner, bill, conn) : null;
      return {
        reading: { public_id: readingId, period_ym: ym, prev_reading: prev, curr_reading: curr, units, amount_paise: amount, has_photo: Boolean(key) },
        bill: billRow ? serializeBill(billRow) : null,
        note: bill ? null : 'No units were used this month, so there is no bill.',
      };
    });
  } catch (err) {
    if (key) await getStorage().delete(key).catch(() => {});
    if (isDuplicate(err)) throw propError(409, `a reading for ${ym} is already entered`);
    throw err;
  }
}

// Bills

async function propertyIdOf(owner, publicId) {
  const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, owner]);
  if (!p) throw notFound('property');
  return p.id;
}

async function listBills(owner, query) {
  const status = queryEnum(query.status, 'status', STATUSES) || 'to_review';
  const propertyPublic = queryUuid(query.property_id, 'property_id');
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');
  const where = ['b.owner_account_id = ?', 'b.status = ?'];
  const params = [owner, status];
  if (propertyPublic) { where.push('b.property_id = ?'); params.push(await propertyIdOf(owner, propertyPublic)); }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[c]] = await pool.query('SELECT `id` FROM `utility_bill` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), owner]);
    if (!c) throw propError(400, 'before is not a valid cursor');
    where.push('b.id < ?'); params.push(c.id);
  }
  const [rows] = await pool.query(`${BILL_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.id DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  return { bills: page.map((r) => serializeBill(r)), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

async function countBills(owner, query) {
  const propertyPublic = queryUuid(query.property_id, 'property_id');
  const propertyId = propertyPublic ? await propertyIdOf(owner, propertyPublic) : null;
  const [[row]] = await pool.query(`SELECT COUNT(*) AS c FROM utility_bill WHERE owner_account_id = ? AND status = 'to_review'${propertyId ? ' AND property_id = ?' : ''}`, propertyId ? [owner, propertyId] : [owner]);
  return { count: n(row.c) };
}

async function getBill(owner, billPublicId) {
  const bill = await findBill(owner, billPublicId);
  return { bill: serializeBill(bill) };
}

// POST /utility-bills: a bill of the board, typed in (the same for every way a bill can arrive, now and later).
async function createManualBill(owner, body, file, ctx) {
  onlyFields(body, ['utility_account_id', 'period_ym', 'amount_paise', 'due_date', 'units', 'consumer_no']);
  if (typeof body.utility_account_id !== 'string' || !UUID.test(body.utility_account_id)) throw propError(400, 'utility_account_id is invalid');
  const account = await findAccount(owner, body.utility_account_id);
  if (account.charge_method !== 'govt') throw propError(409, 'a bill is typed in for a utility set to Govt bill: set that in Utilities settings');
  if (Number(account.active) !== 1) throw propError(409, 'this utility entry is switched off');
  assertMeter(account);
  const ym = period(body.period_ym);
  const amount = whole(body.amount_paise, 'amount_paise', { min: 1, label: 'whole paise' });
  const due = dateOrNull(body.due_date === undefined ? null : body.due_date, 'due_date');
  const units = body.units === undefined || body.units === null || body.units === '' ? null : whole(body.units, 'units', { max: 2147483647 });
  const consumer = textOrNull(body.consumer_no, 'consumer_no', 40) || account.consumer_no || null;
  const key = await storeFile(file, { allowPdf: true });
  try {
    return await withTransaction(async (conn) => {
      const publicId = newPublicId();
      const source = account.arrival === 'manual' ? 'manual' : account.arrival;
      await conn.query(
        'INSERT INTO `utility_bill` (`public_id`, `owner_account_id`, `property_id`, `utility_account_id`, `source`, `period_ym`, `amount_paise`, `due_date`, `units`, `consumer_no`, `doc_key`, `status`, `created_by_user_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [publicId, owner, account.property_id, account.id, source, ym, amount, due, units, consumer, key, 'to_review', ctx.actorUserId || null]
      );
      await audit.recordStrict(ctx, {
        action: ACTIONS.UTILITY_BILL_CREATE, entityType: 'utility_bill', entityPublicId: publicId, propertyPublicId: account.property_public_id,
        summary: `Added ${account.utility_type} bill ${ym} of ${rupees(amount)} for ${audit.quote(account.property_name)}${account.room_name ? `, room ${audit.quote(account.room_name)}` : ''}`,
        changes: { amount_paise: { from: null, to: amount }, period_ym: { from: null, to: ym } },
      }, conn);
      return { bill: serializeBill(await findBill(owner, publicId, conn)) };
    });
  } catch (err) {
    if (key) await getStorage().delete(key).catch(() => {});
    throw err;
  }
}

// PATCH /utility-bills/:id: fix the fields of a bill that still waits for review.
async function updateBill(owner, billPublicId, body, ctx) {
  onlyFields(body, ['period_ym', 'amount_paise', 'due_date', 'units', 'consumer_no']);
  const data = {};
  if (body.period_ym !== undefined) data.period_ym = period(body.period_ym);
  if (body.amount_paise !== undefined) data.amount_paise = whole(body.amount_paise, 'amount_paise', { min: 1, label: 'whole paise' });
  if (body.due_date !== undefined) data.due_date = dateOrNull(body.due_date, 'due_date');
  if (body.units !== undefined) data.units = body.units === null || body.units === '' ? null : whole(body.units, 'units', { max: 2147483647 });
  if (body.consumer_no !== undefined) data.consumer_no = textOrNull(body.consumer_no, 'consumer_no', 40);
  if (Object.keys(data).length === 0) throw propError(400, 'nothing to change');
  return withTransaction(async (conn) => {
    const bill = await findBill(owner, billPublicId, conn, true);
    if (bill.status !== 'to_review') throw propError(409, 'only a bill that waits for review can be changed');
    const changes = {};
    const sets = [];
    const params = [];
    for (const [k, v] of Object.entries(data)) {
      const from = k === 'amount_paise' || k === 'units' ? (bill[k] != null ? n(bill[k]) : null) : (bill[k] || null);
      if (from === v) continue;
      changes[k] = { from, to: v };
      sets.push(`\`${k}\` = ?`);
      params.push(v);
    }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`utility_bill\` SET ${sets.join(', ')} WHERE \`id\` = ?`, [...params, bill.id]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.UTILITY_BILL_UPDATE, entityType: 'utility_bill', entityPublicId: bill.public_id, propertyPublicId: bill.property_public_id,
        summary: `Changed ${bill.utility_type} bill ${bill.period_ym} of ${audit.quote(bill.property_name)}: ${Object.keys(changes).join(', ')}`, changes,
      }, conn);
    }
    return { bill: serializeBill(await findBill(owner, billPublicId, conn)) };
  });
}

async function rejectBill(owner, billPublicId, body, ctx) {
  onlyFields(body, ['reason']);
  const reason = textOrNull(body.reason, 'reason', 200);
  return withTransaction(async (conn) => {
    const bill = await findBill(owner, billPublicId, conn, true);
    if (bill.status !== 'to_review') throw propError(409, 'only a bill that waits for review can be rejected');
    await conn.query("UPDATE `utility_bill` SET `status` = 'rejected', `reject_reason` = ? WHERE `id` = ?", [reason, bill.id]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.UTILITY_BILL_REJECTED, entityType: 'utility_bill', entityPublicId: bill.public_id, propertyPublicId: bill.property_public_id,
      summary: `Rejected ${bill.utility_type} bill ${bill.period_ym} of ${rupees(n(bill.amount_paise))} for ${audit.quote(bill.property_name)}`, changes: { status: { from: 'to_review', to: 'rejected' } },
    }, conn);
    return { bill: serializeBill(await findBill(owner, billPublicId, conn)) };
  });
}

// GET /utility-bills/:id/file: the bill document, or the photo of the meter. Streamed through the login, only for the account that owns it.
async function openFile(owner, billPublicId) {
  const bill = await findBill(owner, billPublicId);
  const key = bill.doc_key || bill.photo_key;
  if (!key) throw notFound('utility bill');
  const stream = await getStorage().openReadStream(key);
  if (!stream) throw notFound('utility bill');
  return { stream, contentType: CONTENT_TYPE[key.split('.').pop()] || 'application/octet-stream' };
}

// Distribute and reverse

function monthDays(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

async function distribute(owner, billPublicId, body, ctx) {
  onlyFields(body, ['shares']);
  let overrides = null;
  if (body.shares !== undefined) {
    if (!Array.isArray(body.shares) || body.shares.length > 500) throw propError(400, 'shares must be a list');
    overrides = new Map();
    for (const s of body.shares) {
      onlyFields(s, ['tenancy_id', 'amount_paise']);
      if (typeof s.tenancy_id !== 'string' || !UUID.test(s.tenancy_id)) throw propError(400, 'tenancy_id is invalid');
      if (overrides.has(s.tenancy_id.toLowerCase())) throw propError(400, 'a tenancy is listed twice in shares');
      overrides.set(s.tenancy_id.toLowerCase(), whole(s.amount_paise, 'amount_paise', { min: 0, label: 'whole paise' }));
    }
  }
  const todayDate = today();
  const result = await withTransaction(async (conn) => {
    const bill = await findBill(owner, billPublicId, conn, true);
    if (bill.status !== 'to_review') throw propError(409, bill.status === 'distributed' ? 'this bill is already added to the tenants' : 'a rejected bill can not be added');
    const account = await findAccount(owner, bill.account_public_id, conn, true);
    const { shares, note } = await computeShares(conn, owner, bill, account);
    if (shares.length === 0) throw propError(409, 'nobody is living there to charge: a vacant bed carries no share, so the owner pays this bill');
    if (overrides) {
      const known = new Set(shares.map((s) => s.tenancy_public_id));
      for (const key of overrides.keys()) if (!known.has(key)) throw propError(400, 'tenancy_id is not one of the tenancies of this bill');
      for (const s of shares) if (overrides.has(s.tenancy_public_id)) s.amount_paise = overrides.get(s.tenancy_public_id);
    }
    const final = shares.filter((s) => s.amount_paise > 0);
    if (final.length === 0) throw propError(409, 'every share is 0, so there is nothing to add');

    const ym = bill.period_ym;
    const start = `${ym}-01`;
    const days = monthDays(ym);
    const desc = `${TYPE_LABEL[bill.utility_type] || 'Utility'} ${ym}${bill.units != null ? `, ${n(bill.units)} units` : ''}`.slice(0, 120);
    const due = bill.due_date || todayDate;
    const created = [];
    // lock order: the bill first, then the tenancies by id
    for (const s of final.slice().sort((a, b) => a.tenancy_id - b.tenancy_id)) {
      const t = await ledger.lockTenancy(conn, owner, 'id', s.tenancy_id);
      if (!t || t.status !== 'active') throw propError(409, 'a tenancy of this bill has ended: open the bill again');
      const [res] = await conn.query(
        `INSERT INTO \`rent_charge\` (\`public_id\`, \`owner_account_id\`, \`tenancy_id\`, \`utility_bill_id\`, \`kind\`, \`period_start\`, \`period_end\`, \`due_date\`, \`days_in_period\`, \`days_charged\`, \`full_paise\`, \`base_paise\`, \`gst_paise\`, \`amount_paise\`, \`description\`)
         VALUES (?, ?, ?, ?, 'utility', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [newPublicId(), owner, s.tenancy_id, bill.id, start, ist.monthEnd(start), due, days, days, s.amount_paise, s.amount_paise, s.amount_paise, desc]
      );
      await conn.query('INSERT INTO `utility_charge_link` (`owner_account_id`, `utility_bill_id`, `rent_charge_id`, `tenancy_id`, `amount_paise`) VALUES (?, ?, ?, ?, ?)', [owner, bill.id, res.insertId, s.tenancy_id, s.amount_paise]);
      await ledger.settleCredit(conn, owner, s.tenancy_id);
      created.push(s);
    }
    await conn.query("UPDATE `utility_bill` SET `status` = 'distributed', `distributed_at` = UTC_TIMESTAMP() WHERE `id` = ?", [bill.id]);
    const total = created.reduce((sum, s) => sum + s.amount_paise, 0);
    await audit.recordStrict(ctx, {
      action: ACTIONS.UTILITY_BILL_DISTRIBUTED, entityType: 'utility_bill', entityPublicId: bill.public_id, propertyPublicId: bill.property_public_id,
      summary: `Added ${bill.utility_type} bill ${ym} of ${audit.quote(bill.property_name)} to ${created.length} tenant${created.length === 1 ? '' : 's'}: ${rupees(total)} of ${rupees(n(bill.amount_paise))}${overrides ? ' (amounts edited)' : ''}`,
      changes: { status: { from: 'to_review', to: 'distributed' }, charged_paise: { from: null, to: total } },
    }, conn);
    return {
      bill: serializeBill(await findBill(owner, billPublicId, conn)),
      charged: created.map(serializeShare),
      total_charged_paise: total,
      note,
    };
  });
  // A bill of a room's own meter gets one line (with the room scoreboard) in that room's feed. Best effort, in app, free.
  require('../room_bus/roomBus.service').onBillDistributed(owner, billPublicId);
  return result;
}

// POST /utility-bills/:id/reverse (owner). Takes the charges back, only when none of them has been paid in any part.
async function reverse(owner, billPublicId, body, ctx) {
  onlyFields(body, ['reason']);
  const reason = textOrNull(body.reason, 'reason', 200);
  if (!reason || reason.length < 3) throw propError(400, 'reason is required: 3 to 200 characters');
  return withTransaction(async (conn) => {
    const bill = await findBill(owner, billPublicId, conn, true);
    if (bill.status !== 'distributed') throw propError(409, 'only a bill that was added to the tenants can be undone');
    const [links] = await conn.query(
      `SELECT l.id, l.rent_charge_id, l.tenancy_id, l.amount_paise, te.name AS tenant_name,
              CAST(COALESCE((SELECT SUM(a.amount_paise) FROM payment_allocation a WHERE a.charge_id = l.rent_charge_id), 0) AS SIGNED) AS paid
         FROM utility_charge_link l
         JOIN tenancy t ON t.id = l.tenancy_id AND t.owner_account_id = l.owner_account_id
         JOIN tenant te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
        WHERE l.utility_bill_id = ? AND l.owner_account_id = ? ORDER BY l.tenancy_id`,
      [bill.id, owner]
    );
    for (const l of links) await ledger.lockTenancy(conn, owner, 'id', l.tenancy_id);
    // paid is read again under the lock: a payment racing this request can not slip through
    const [fresh] = await conn.query(
      `SELECT l.rent_charge_id, CAST(COALESCE((SELECT SUM(a.amount_paise) FROM payment_allocation a WHERE a.charge_id = l.rent_charge_id), 0) AS SIGNED) AS paid
         FROM utility_charge_link l WHERE l.utility_bill_id = ? AND l.owner_account_id = ?`,
      [bill.id, owner]
    );
    const paidBy = new Map(fresh.map((f) => [f.rent_charge_id, n(f.paid)]));
    for (const l of links) {
      if ((paidBy.get(l.rent_charge_id) || 0) > 0) throw propError(409, `the charge of ${l.tenant_name} is already paid (${rupees(paidBy.get(l.rent_charge_id))}), so this bill can not be undone`);
    }
    await conn.query('DELETE FROM `utility_charge_link` WHERE `utility_bill_id` = ? AND `owner_account_id` = ?', [bill.id, owner]);
    if (links.length > 0) await conn.query(`DELETE FROM \`rent_charge\` WHERE \`owner_account_id\` = ? AND \`id\` IN (${links.map(() => '?').join(',')})`, [owner, ...links.map((l) => l.rent_charge_id)]);
    await conn.query("UPDATE `utility_bill` SET `status` = 'to_review', `distributed_at` = NULL WHERE `id` = ?", [bill.id]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.UTILITY_BILL_REVERSED, entityType: 'utility_bill', entityPublicId: bill.public_id, propertyPublicId: bill.property_public_id,
      summary: `Undid ${bill.utility_type} bill ${bill.period_ym} of ${audit.quote(bill.property_name)}: ${links.length} charge${links.length === 1 ? '' : 's'} removed. Reason: ${reason}`,
      changes: { status: { from: 'distributed', to: 'to_review' } },
    }, conn);
    return { bill: serializeBill(await findBill(owner, billPublicId, conn)), removed_charges: links.length };
  });
}

// Fixed bills

// One bill for a fixed account and month, from who lives there now. Idempotent: the month's fixed bill exists once (unique key).
async function createFixedBill(conn, account, ym, ctx) {
  const probe = { period_ym: ym, amount_paise: 0 };
  const targets = await targetsOf(conn, account.owner_account_id, account, ym);
  if (targets.length === 0) return null;
  const fixed = n(account.fixed_paise);
  let amount;
  if (account.fixed_basis === 'per_head') amount = targets.reduce((s, t) => s + fixed * t.heads, 0);
  else if (account.fixed_basis === 'per_unit') amount = fixed * new Set(targets.map((t) => t.room_id)).size;
  else amount = fixed * targets.length;
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  probe.amount_paise = amount;
  const publicId = newPublicId();
  const [res] = await conn.query(
    "INSERT IGNORE INTO `utility_bill` (`public_id`, `owner_account_id`, `property_id`, `utility_account_id`, `source`, `period_ym`, `amount_paise`, `status`, `created_by_user_id`) VALUES (?, ?, ?, ?, 'fixed', ?, ?, 'to_review', NULL)",
    [publicId, account.owner_account_id, account.property_id, account.id, ym, amount]
  );
  if (res.affectedRows === 0) return null;
  await audit.recordStrict(ctx, {
    action: ACTIONS.UTILITY_BILL_CREATE, entityType: 'utility_bill', entityPublicId: publicId, propertyPublicId: account.property_public_id || null,
    summary: `Made the fixed ${account.utility_type} bill ${ym} of ${rupees(amount)} for review`, changes: { amount_paise: { from: null, to: amount }, period_ym: { from: null, to: ym } },
  }, conn);
  return publicId;
}

// POST /properties/:id/utility-bills/generate-fixed { period_ym? } (owner). Month defaults to the current IST month.
async function generateFixed(owner, propertyPublicId, body, ctx) {
  onlyFields(body, ['period_ym']);
  const ym = body.period_ym === undefined ? ist.todayIST().slice(0, 7) : period(body.period_ym);
  const [[p]] = await pool.query('SELECT `id`, `public_id`, `name` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [typeof propertyPublicId === 'string' ? propertyPublicId.toLowerCase() : '', owner]);
  if (!p) throw notFound('property');
  const [accounts] = await pool.query("SELECT * FROM `utility_account` WHERE `owner_account_id` = ? AND `property_id` = ? AND `charge_method` = 'fixed' AND `active` = 1 ORDER BY `id`", [owner, p.id]);
  const created = [];
  for (const a of accounts) {
    const id = await withTransaction((conn) => createFixedBill(conn, { ...a, property_public_id: p.public_id }, ym, ctx));
    if (id) created.push(id);
  }
  return { period_ym: ym, created: created.length, skipped: accounts.length - created.length };
}

module.exports = {
  recordReading, listReadings, splitPreview, listBills, countBills, getBill, createManualBill, updateBill, rejectBill, openFile,
  getShares, distribute, reverse, generateFixed, createFixedBill, computeShares, allocate, PERIOD,
};
