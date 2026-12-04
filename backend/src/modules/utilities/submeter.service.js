'use strict';

// Phase 3 smart sub-meter. Two steps, both owner or staff:
//   scan  a photo of the room's meter goes to the OCR service; the answer (reading, confidence) and the previous reading of that room come back
//         for the person to check. Nothing is charged by a scan.
//   bill  the person confirms the reading and the rate; the bill is split among the tenants living in the room (equally, or by days stayed in the
//         month) and added to their ledgers as utility charges. A dry_run only shows the split.
// The money work is done by the Brick E1 machinery (bills.recordReading and bills.distribute), so a bill made here is an ordinary utility bill: it
// shows in Bills, it can be reversed there, and the meter's next "previous reading" is this reading. This file adds the photo scan, the room
// level split and the optional WhatsApp notice. Readings are whole units.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const ist = require('../../utils/ist');
const { newPublicId } = require('../../utils/ids');
const { UUID } = require('../../middleware/requestId');
const { sniffFile } = require('../../utils/fileSniff');
const { getStorage, configured } = require('../../storage');
const { n, notFound, rupees, today } = require('../tenancy/common');
const ocrClient = require('../ocr/ocrClient');
const bills = require('./bills.service');
const sender = require('../auth/whatsapp.sender');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_UNITS = 10000000;
const MAX_PAISE = 100000000000;
const LOW_CONFIDENCE = 0.8;
const SPLITS = ['equal', 'prorata'];
const SCAN_KEEP_DAYS = 2;

function onlyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k}`);
}

function uuid(v, name) {
  if (typeof v !== 'string' || !UUID.test(v)) throw propError(400, `${name} is invalid`);
  return v.toLowerCase();
}

// multipart text fields arrive as strings, JSON as numbers: both are accepted for a whole number
function wholeNumber(v, name, { max = MAX_UNITS } = {}) {
  const num = typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isSafeInteger(num) || num < 0 || num > max) throw propError(400, `${name} must be a whole number of 0 or more`);
  return num;
}

// A rate in rupees per unit, at most 2 decimals ("8", "8.5", 8.75), kept as whole paise.
function ratePaise(v) {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^\d{1,4}(\.\d{1,2})?$/.test(s.trim())) throw propError(400, 'rate_per_unit must be rupees per unit with at most 2 decimals, like 8.5');
  const paise = Math.round(Number(s.trim()) * 100);
  if (paise <= 0) throw propError(400, 'rate_per_unit must be above 0');
  return paise;
}

function periodOf(v) {
  if (v === undefined || v === '') return today().slice(0, 7);
  if (typeof v !== 'string' || !bills.PERIOD.test(v)) throw propError(400, 'period_ym must look like 2026-04');
  return v;
}

async function roomOf(owner, publicId) {
  const [[r]] = await pool.query(
    `SELECT r.id, r.public_id, r.name, p.id AS property_id, p.public_id AS property_public_id, p.name AS property_name
       FROM room r JOIN floor f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN building bl ON bl.id = f.building_id AND bl.owner_account_id = f.owner_account_id
       JOIN property p ON p.id = bl.property_id AND p.owner_account_id = bl.owner_account_id
      WHERE r.public_id = ? AND r.owner_account_id = ? LIMIT 1`,
    [publicId, owner]
  );
  if (!r) throw notFound('room');
  return r;
}

// The electricity meter account of a room that bills by readings: the newest active one.
async function meterAccount(owner, roomId) {
  const [[a]] = await pool.query(
    "SELECT * FROM `utility_account` WHERE `owner_account_id` = ? AND `room_id` = ? AND `utility_type` = 'electricity' AND `active` = 1 ORDER BY (`charge_method` = 'submeter') DESC, `id` DESC LIMIT 1",
    [owner, roomId]
  );
  return a || null;
}

async function lastReadingOf(account) {
  if (!account) return null;
  const [[row]] = await pool.query('SELECT `curr_reading`, `period_ym` FROM `meter_reading` WHERE `utility_account_id` = ? ORDER BY `period_ym` DESC LIMIT 1', [account.id]);
  return row ? { reading: n(row.curr_reading), period_ym: row.period_ym } : null;
}

// Scans nobody billed within a couple of days are dropped with their photos, so abandoned scans do not pile up.
async function pruneStale(owner, roomId) {
  const [rows] = await pool.query(
    "SELECT `id`, `photo_path` FROM `submeter_reading` WHERE `owner_account_id` = ? AND `room_id` = ? AND `status` = 'scanned' AND `created_at` < (UTC_TIMESTAMP() - INTERVAL ? DAY)",
    [owner, roomId, SCAN_KEEP_DAYS]
  );
  for (const r of rows) {
    if (r.photo_path) await getStorage().delete(r.photo_path).catch(() => {});
    await pool.query('DELETE FROM `submeter_reading` WHERE `id` = ?', [r.id]);
  }
}

// POST /utilities/submeter/scan (multipart: photo, room_id, optional period_ym)
async function scan(owner, body, file, ctx) {
  body = body || {};
  onlyFields(body, ['room_id', 'period_ym']);
  const roomPublic = uuid(body.room_id, 'room_id');
  const period = periodOf(body.period_ym);
  const room = await roomOf(owner, roomPublic);
  if (!file) throw propError(400, 'a photo of the meter is required (send it as "photo")');
  const ext = sniffFile(file.buffer, { allowPdf: false });
  if (!ext) throw propError(400, 'the photo must be a jpeg, png or webp picture');
  if (file.size > MAX_IMAGE_BYTES) throw propError(413, 'the photo is too large (5 MB at most)');
  if (!configured()) throw propError(503, 'files are not set up on this server');

  const account = await meterAccount(owner, room.id);
  const last = await lastReadingOf(account);
  const r = await ocrClient.scan('meter', file);
  let ocr = { available: false, reading: null, confidence: null, reason: r.available ? undefined : r.reason };
  if (r.available) {
    const d = r.data || {};
    const reading = Number.isSafeInteger(d.reading_kwh) && d.reading_kwh >= 0 && d.reading_kwh <= MAX_UNITS ? d.reading_kwh : null;
    const confidence = typeof d.confidence === 'number' && d.confidence >= 0 && d.confidence <= 1 ? Math.round(d.confidence * 1000) / 1000 : null;
    ocr = { available: true, reading, confidence, reason: reading === null ? 'no_reading_found' : undefined };
  }

  await pruneStale(owner, room.id);
  const key = await getStorage().put(file.buffer, ext);
  const publicId = newPublicId();
  try {
    await pool.query(
      'INSERT INTO `submeter_reading` (`public_id`, `owner_account_id`, `property_id`, `room_id`, `period_ym`, `ocr_reading`, `ocr_confidence`, `previous_reading`, `photo_path`, `created_by_user_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [publicId, owner, room.property_id, room.id, period, ocr.reading, ocr.confidence, last ? last.reading : null, key, ctx.actorUserId || null]
    );
  } catch (err) {
    await getStorage().delete(key).catch(() => {});
    throw err;
  }
  return {
    scan_id: publicId,
    period_ym: period,
    room: { public_id: room.public_id, name: room.name },
    property: { public_id: room.property_public_id, name: room.property_name },
    previous_reading: last ? last.reading : null,
    previous_period_ym: last ? last.period_ym : null,
    needs_previous_reading: !last,
    ocr_available: ocr.available,
    reading_kwh: ocr.reading,
    confidence: ocr.confidence,
    low_confidence: ocr.reading !== null && (ocr.confidence === null || ocr.confidence < LOW_CONFIDENCE),
    reason: ocr.reason || null,
    rate_per_unit: account && account.rate_paise ? n(account.rate_paise) / 100 : null,
  };
}

// Days a tenancy lives in the month of the bill: from the later of its start and the 1st, to the end of the month.
function stayDays(startDate, ym) {
  const monthStart = `${ym}-01`;
  const from = String(startDate).slice(0, 10) > monthStart ? String(startDate).slice(0, 10) : monthStart;
  return Math.max(0, ist.diffDays(from, ist.monthEnd(monthStart)) + 1);
}

async function roomTenancies(conn, owner, roomId, ym) {
  const [rows] = await conn.query(
    `SELECT t.id, t.public_id, t.start_date, te.name AS tenant_name, te.phone AS tenant_phone, r.name AS room_name, bd.label AS bed_label
       FROM tenancy t JOIN tenant te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
       JOIN room r ON r.id = t.room_id AND r.owner_account_id = t.owner_account_id
       LEFT JOIN bed bd ON bd.id = t.bed_id AND bd.owner_account_id = t.owner_account_id
      WHERE t.owner_account_id = ? AND t.room_id = ? AND t.status = 'active' AND t.start_date <= ? ORDER BY t.id`,
    [owner, roomId, ist.monthEnd(`${ym}-01`)]
  );
  return rows.map((t) => ({ ...t, days: stayDays(t.start_date, ym) }));
}

// Pure: the per tenancy amounts for a total (whole paise, the sum is exact). Exported for the tests.
function splitTotal(total, weights) {
  return bills.allocate(total, weights);
}

function plan(tenancies, mode, total) {
  const weights = tenancies.map((t) => (mode === 'prorata' ? t.days : 1));
  const amounts = splitTotal(total, weights);
  return tenancies.map((t, i) => ({
    tenancy_id: t.public_id,
    tenant_name: t.tenant_name,
    unit_label: t.bed_label ? `${t.room_name} / ${t.bed_label}` : t.room_name,
    days: t.days,
    amount_paise: amounts[i],
  }));
}

async function loadScan(owner, publicId, db = pool) {
  const [[row]] = await db.query(
    `SELECT s.*, r.public_id AS room_public_id, r.name AS room_name, p.public_id AS property_public_id, p.name AS property_name
       FROM submeter_reading s JOIN room r ON r.id = s.room_id JOIN property p ON p.id = s.property_id AND p.owner_account_id = s.owner_account_id
      WHERE s.public_id = ? AND s.owner_account_id = ? LIMIT 1`,
    [publicId, owner]
  );
  if (!row) throw notFound('scan');
  return row;
}

async function readPhoto(key) {
  const stream = await getStorage().openReadStream(key);
  if (!stream) return null;
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  const buffer = Buffer.concat(chunks);
  return { buffer, size: buffer.length };
}

// POST /utilities/submeter/bill { scan_id, current_reading, previous_reading?, rate_per_unit, split_mode?, notify?, dry_run? }
async function bill(owner, body, ctx) {
  onlyFields(body, ['scan_id', 'current_reading', 'previous_reading', 'rate_per_unit', 'split_mode', 'notify', 'dry_run']);
  const scanPublic = uuid(body.scan_id, 'scan_id');
  const mode = body.split_mode === undefined ? 'equal' : body.split_mode;
  if (!SPLITS.includes(mode)) throw propError(400, `split_mode must be one of: ${SPLITS.join(', ')}`);
  for (const k of ['notify', 'dry_run']) if (body[k] !== undefined && typeof body[k] !== 'boolean') throw propError(400, `${k} must be true or false`);
  const current = wholeNumber(body.current_reading, 'current_reading');
  const rate = ratePaise(body.rate_per_unit);

  const row = await loadScan(owner, scanPublic);
  if (row.status !== 'scanned') throw propError(409, 'this scan is already billed');
  let previous = row.previous_reading === null ? null : n(row.previous_reading);
  if (previous === null) {
    if (body.previous_reading === undefined) throw propError(400, 'previous_reading is required for the first reading of this meter: the number on the meter when you start');
    previous = wholeNumber(body.previous_reading, 'previous_reading');
  } else if (body.previous_reading !== undefined && wholeNumber(body.previous_reading, 'previous_reading') !== previous) {
    throw propError(400, `previous_reading is the last one entered (${previous}) and can not be changed here`);
  }
  if (current < previous) throw propError(400, `current_reading can not be below the previous reading (${previous})`);
  const units = current - previous;
  if (units === 0) throw propError(409, 'no units were used, so there is nothing to bill');
  const totalBig = BigInt(units) * BigInt(rate);
  if (totalBig > BigInt(MAX_PAISE)) throw propError(400, 'that reading gives an amount that is too large');
  const total = Number(totalBig);

  const tenancies = await roomTenancies(pool, owner, row.room_id, row.period_ym);
  if (tenancies.length === 0) throw propError(409, 'nobody is living in this room, so the owner pays this bill');
  const shares = plan(tenancies, mode, total);
  const preview = { scan_id: scanPublic, period_ym: row.period_ym, previous_reading: previous, current_reading: current, units_consumed: units, rate_per_unit_paise: rate, total_amount_paise: total, split_mode: mode, shares };
  if (body.dry_run === true) return { dry_run: true, ...preview };

  // The room's meter account: reuse the room's electricity account, or make one. A meter that is set to "fixed" or "govt" does not take readings.
  let account = await meterAccount(owner, row.room_id);
  if (account && account.charge_method !== 'submeter') throw propError(409, 'this room\'s electricity is not charged by sub meter: change that in Utilities settings first');
  if (!account) {
    const accountPublic = newPublicId();
    await pool.query(
      "INSERT INTO `utility_account` (`public_id`, `owner_account_id`, `property_id`, `room_id`, `utility_type`, `charge_method`, `rate_paise`, `meter_scope`, `split_rule`, `active`) VALUES (?, ?, ?, ?, 'electricity', 'submeter', ?, 'room', 'equal', 1)",
      [accountPublic, owner, row.property_id, row.room_id, rate]
    );
    account = await meterAccount(owner, row.room_id);
  } else if (n(account.rate_paise) !== rate) {
    await pool.query('UPDATE `utility_account` SET `rate_paise` = ? WHERE `id` = ?', [rate, account.id]);
  }

  // Another reading may have been entered since the scan (in Bills, or from a second scan): the units would no longer match what was shown.
  const lastNow = await lastReadingOf(account);
  if (lastNow && lastNow.reading !== previous) throw propError(409, `the meter's last reading is now ${lastNow.reading}, not ${previous}: scan the meter again`);
  const photo = row.photo_path ? await readPhoto(row.photo_path) : null;
  const reading = await bills.recordReading(
    owner, account.public_id,
    { period_ym: row.period_ym, curr_reading: current, ...(lastNow ? {} : { prev_reading: previous }) },
    photo, ctx
  );
  const billPublic = reading.bill && reading.bill.public_id;
  if (!billPublic) throw propError(409, 'no units were used, so there is nothing to bill');
  const overrides = shares.map((s) => ({ tenancy_id: s.tenancy_id, amount_paise: s.amount_paise }));
  let distributed;
  try {
    distributed = await bills.distribute(owner, billPublic, { shares: overrides }, ctx);
  } catch (err) {
    // The reading and its bill exist (waiting in Bills, to review); say so rather than leave the person guessing.
    if (err.status && err.publicMessage) err.extra = { ...(err.extra || {}), bill_id: billPublic };
    throw err;
  }

  const [[billRow]] = await pool.query('SELECT `id` FROM `utility_bill` WHERE `public_id` = ? AND `owner_account_id` = ?', [billPublic, owner]);
  const [[newPhoto]] = await pool.query('SELECT m.`photo_key` FROM `meter_reading` m JOIN `utility_bill` b ON b.`meter_reading_id` = m.`id` WHERE b.`id` = ?', [billRow.id]);
  await pool.query(
    "UPDATE `submeter_reading` SET `status` = 'billed', `previous_reading` = ?, `current_reading` = ?, `units_consumed` = ?, `rate_per_unit_paise` = ?, `total_amount_paise` = ?, `split_mode` = ?, `photo_path` = ?, `utility_bill_id` = ?, `billed_at` = UTC_TIMESTAMP() WHERE `id` = ?",
    [previous, current, units, rate, total, mode, newPhoto && newPhoto.photo_key ? newPhoto.photo_key : null, billRow.id, row.id]
  );
  // The scan's own copy of the photo is no longer needed: the meter reading keeps one.
  if (row.photo_path && newPhoto && newPhoto.photo_key && newPhoto.photo_key !== row.photo_path) await getStorage().delete(row.photo_path).catch(() => {});

  await audit.record(ctx, {
    action: ACTIONS.SUBMETER_BILLED, entityType: 'utility_bill', entityPublicId: billPublic, propertyPublicId: row.property_public_id,
    summary: `Sub meter bill ${row.period_ym} for room ${audit.quote(row.room_name)}: ${units} units, ${rupees(total)}, split ${mode === 'prorata' ? 'by days stayed' : 'equally'}`,
    changes: { units: { from: null, to: units }, amount_paise: { from: null, to: total } },
  });

  let notified = { requested: body.notify === true, sent: 0, failed: 0, skipped: null };
  if (body.notify === true) {
    for (const s of shares) {
      const t = tenancies.find((x) => x.public_id === s.tenancy_id);
      if (!t || !t.tenant_phone || s.amount_paise <= 0) continue;
      const r = await sender.sendUtilityBillNotice(t.tenant_phone, {
        tenantName: t.tenant_name, amountFormatted: rupees(s.amount_paise), unitLabel: s.unit_label, propertyName: row.property_name, period: row.period_ym, units: String(units),
      }, { ownerAccountId: owner, requestId: ctx.requestId });
      if (r.sent) notified.sent += 1;
      else if (r.skipped) notified.skipped = r.skipped;
      else notified.failed += 1;
    }
  }
  return { dry_run: false, ...preview, utility_bill_id: billPublic, total_charged_paise: distributed.total_charged_paise, notified };
}

module.exports = { scan, bill, splitTotal, stayDays };
