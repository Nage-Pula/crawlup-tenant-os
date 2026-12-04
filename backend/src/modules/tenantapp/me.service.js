'use strict';

// What a signed in tenant sees and does, always for their own tenancy only (see guard.js). Every query below carries the owner account AND the
// tenancy id the guard resolved. The money rules are the host app's own functions (dues, ledger, receipts, UTR checks), not copies.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { logSystemEvent } = require('../syslog/systemLog.service');
const ledger = require('../tenancy/ledger');
const payments = require('../tenancy/payments.service');
const tenancies = require('../tenancy/tenancies.service');
const { n, notFound, pathId, iso, unitLabel, dueTotals, emptyDue, today } = require('../tenancy/common');
const { queryLimit, single } = require('../tenancy/validate');
const { UUID } = require('../../middleware/requestId');
const { buildUpiUri, noteFor, resolveUpi } = require('../payments_p1/upi');
const pub = require('../payments_p1/public.service');
const ocr = require('../ocr/ocr.service');
const { getStorage } = require('../../storage');
const { selectedTenancy, myTenancies, wantedTenancy } = require('./guard');

const maskUtr = (v) => (typeof v === 'string' && /^\d{12}$/.test(v) ? `********${v.slice(-4)}` : v ? '********' : null);
const maskPhone = (p) => (typeof p === 'string' && p.length > 6 ? `${p.slice(0, 3)}${'*'.repeat(p.length - 7)}${p.slice(-4)}` : '');
const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };

function address(r) {
  return [r.address_line, r.area, r.city, r.pincode].filter(Boolean).join(', ') || null;
}

// The part of a tenancy the tenant may see. No notes, no opening balance internals, no escalation settings of the owner.
function summary(r, due) {
  const d = due || emptyDue();
  return {
    public_id: r.public_id,
    status: r.status,
    start_date: r.start_date,
    end_date: r.end_date || null,
    rent_paise: n(r.rent_paise),
    due_day: n(r.due_day),
    deposit_expected_paise: n(r.deposit_expected_paise),
    property: { name: r.property_name, address: address(r) },
    unit: { name: r.room_name, bed: r.bed_label || null, label: unitLabel(r.room_name, r.bed_label), category: r.unit_category },
    overdue_paise: d.overdue_paise,
    pending_paise: d.pending_paise,
    outstanding_paise: d.overdue_paise + d.pending_paise,
    next_due_date: d.oldest_due_date || null,
  };
}

async function ownerContact(accountId) {
  const [[o]] = await pool.query("SELECT u.`name`, u.`phone`, a.`name` AS business FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id WHERE u.`owner_account_id` = ? AND u.`role` = 'owner' AND u.`status` = 'active' ORDER BY u.`id` LIMIT 1", [accountId]);
  if (!o) return null;
  const digits = String(o.phone || '').replace(/\D/g, '');
  return { business_name: o.business, name: o.name, phone: o.phone || null, whatsapp_url: digits ? `https://wa.me/${digits}` : null };
}

// GET /me/home
async function home(req) {
  const sel = await selectedTenancy(req).catch((e) => { if (e.status === 404 && wantedTenancy(req) === undefined) return null; throw e; });
  const rows = sel ? sel.all : await myTenancies(req);
  const dues = await dueTotals(req.tenant.accountId, rows.map((r) => r.id), today());
  const list = rows.map((r) => summary(r, dues.get(r.id)));
  const row = sel ? sel.row : null;
  let detail = null;
  if (row) {
    const credit = (await ledger.creditPool(pool, req.tenant.accountId, row.id)).total;
    const deposit = await ledger.depositState(pool, req.tenant.accountId, row.id);
    detail = { ...summary(row, dues.get(row.id)), credit_paise: credit, deposit: { expected_paise: n(row.deposit_expected_paise), paid_paise: deposit.paid_paise, held_paise: deposit.held_paise } };
  }
  return {
    tenant: { name: req.tenant.name },
    owner: await ownerContact(req.tenant.accountId),
    tenancies: list,
    selected: detail,
  };
}

// GET /me/dues
async function dues(req) {
  const { row } = await selectedTenancy(req);
  const a = req.tenant.accountId;
  const due = (await dueTotals(a, [row.id], today())).get(row.id) || emptyDue();
  const charges = (await tenancies.listCharges(a, row.public_id)).charges.filter((c) => c.outstanding_paise > 0).map(chargeView).reverse();
  const credit = (await ledger.creditPool(pool, a, row.id)).total;
  return {
    tenancy_id: row.public_id,
    overdue_paise: due.overdue_paise,
    pending_paise: due.pending_paise,
    outstanding_paise: due.overdue_paise + due.pending_paise,
    next_due_date: due.oldest_due_date || null,
    credit_paise: credit,
    charges,
  };
}

function chargeView(c) {
  return {
    public_id: c.public_id, kind: c.kind, description: c.description, period_start: c.period_start, period_end: c.period_end, due_date: c.due_date,
    days_charged: c.days_charged, days_in_period: c.days_in_period, base_paise: c.base_paise, gst_paise: c.gst_paise, amount_paise: c.amount_paise,
    paid_paise: c.paid_paise, outstanding_paise: c.outstanding_paise, status: c.status,
    utility: c.utility ? { bill_id: c.utility.bill_id, utility_type: c.utility.utility_type, period_ym: c.utility.period_ym } : null,
  };
}

// GET /me/rent-history: every charge, newest first, and the rent changes (including escalations) with their dates.
async function rentHistory(req) {
  const { row } = await selectedTenancy(req);
  const a = req.tenant.accountId;
  const charges = (await tenancies.listCharges(a, row.public_id)).charges.map(chargeView);
  const [changes] = await pool.query(
    'SELECT `effective_from`, `new_rent_paise`, `applied_at` FROM `tenancy_rent_change` WHERE `tenancy_id` = ? AND `owner_account_id` = ? ORDER BY `effective_from` DESC, `id` DESC LIMIT 50',
    [row.id, a]
  );
  return {
    tenancy_id: row.public_id,
    current_rent_paise: n(row.rent_paise),
    rent_changes: changes.map((c) => ({ effective_from: c.effective_from, new_rent_paise: n(c.new_rent_paise), applied: Boolean(c.applied_at) })),
    charges,
  };
}

// GET /me/pay: what the Pay screen needs. The UPI id is shown because the tenant is paying it.
async function payInfo(req) {
  const { row } = await selectedTenancy(req);
  const a = req.tenant.accountId;
  const due = (await dueTotals(a, [row.id], today())).get(row.id) || emptyDue();
  const outstanding = due.overdue_paise + due.pending_paise;
  const open = await ledger.outstandingCharges(pool, a, row.id);
  const period = open.length > 0 ? open[0].period_start : `${today().slice(0, 7)}-01`;
  const upi = row.status === 'active' ? await resolveUpi(a, row.property_id) : null;
  const [[pend]] = await pool.query("SELECT COUNT(*) AS cnt FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` = 'pending_verification'", [row.id, a]);
  return {
    tenancy_id: row.public_id,
    active: row.status === 'active',
    outstanding_paise: outstanding,
    overdue_paise: due.overdue_paise,
    next_due_date: due.oldest_due_date || null,
    payee_name: upi ? upi.payee : null,
    upi_vpa: upi ? upi.vpa : null,
    upi_uri: upi ? buildUpiUri({ vpa: upi.vpa, payee: upi.payee, amountPaise: outstanding, note: noteFor(period) }) : null,
    max_amount_paise: 12 * n(row.rent_paise),
    pending_count: n(pend.cnt),
    max_pending: pub.MAX_PENDING,
  };
}

// POST /me/payment-submissions (multipart: utr, amount_paise, optional screenshot). The owner still confirms: nothing reaches the ledger here.
async function submitPayment(req, file) {
  const { row } = await selectedTenancy(req);
  if (row.status !== 'active') throw propError(409, 'this tenancy has ended, a payment can no longer be sent');
  const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
  delete body.tenancy_id;
  const out = await pub.submitFor(
    { owner_account_id: req.tenant.accountId, tenancy_id: row.id, rent_paise: row.rent_paise, link_id: null },
    body, file,
    { ip: req.ip ? String(req.ip).slice(0, 45) : null, userAgent: (req.get('user-agent') || '').slice(0, 255) || null, requestId: req.id || null },
    { channel: 'tenant_app', actorUserId: req.context.userId, actorRole: 'tenant' }
  );
  return out;
}

function submissionView(s) {
  return {
    public_id: s.public_id, status: s.status, amount_paise: n(s.amount_paise), utr_number: maskUtr(s.utr_number), has_screenshot: Boolean(s.screenshot_key),
    submitted_at: iso(s.submitted_at), decided_at: s.decided_at ? iso(s.decided_at) : null, reject_reason: s.reject_reason || null,
    receipt_no: s.receipt_no ? n(s.receipt_no) : null,
  };
}

// GET /me/payment-submissions
async function listSubmissions(req) {
  const { row } = await selectedTenancy(req);
  const [rows] = await pool.query(
    `SELECT s.*, pay.receipt_no FROM \`payment_submission\` s LEFT JOIN \`payment\` pay ON pay.id = s.payment_id AND pay.owner_account_id = s.owner_account_id
      WHERE s.tenancy_id = ? AND s.owner_account_id = ? ORDER BY s.id DESC LIMIT 50`,
    [row.id, req.tenant.accountId]
  );
  return { tenancy_id: row.public_id, items: rows.map(submissionView) };
}

// POST /me/scan-payment (multipart "file"): the same screenshot reader the host uses, scored against this tenancy. Stores nothing.
async function scanPayment(req, file) {
  const { row } = await selectedTenancy(req);
  return ocr.scanPayment(req.tenant.accountId, { tenancy_id: row.public_id }, file);
}

// GET /me/payments
async function listPayments(req) {
  const { row } = await selectedTenancy(req);
  const limit = queryLimit(req.query.limit);
  const before = single(req.query.before, 'before');
  const where = ['pay.`tenancy_id` = ?', 'pay.`owner_account_id` = ?'];
  const params = [row.id, req.tenant.accountId];
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[c]] = await pool.query('SELECT `id` FROM `payment` WHERE `public_id` = ? AND `tenancy_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), row.id, req.tenant.accountId]);
    if (!c) throw propError(400, 'before is not a valid cursor');
    where.push('pay.`id` < ?'); params.push(c.id);
  }
  const [rows] = await pool.query(`${payments.PAYMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY pay.id DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  return { tenancy_id: row.public_id, items: page.map(paymentView), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

function paymentView(r) {
  return { public_id: r.public_id, receipt_no: n(r.receipt_no), kind: r.kind, amount_paise: n(r.amount_paise), method: r.method, paid_on: r.paid_on, status: r.status, reference: maskUtr(r.reference) };
}

// GET /me/payments/:paymentId: the receipt. The payment must belong to the caller's own tenancy.
async function getPayment(req) {
  const id = pathId(req.params.paymentId, 'payment');
  const [[p]] = await pool.query(`${payments.PAYMENT_SELECT} WHERE pay.public_id = ? AND pay.owner_account_id = ? AND ty.tenant_id = ? LIMIT 1`, [id, req.tenant.accountId, req.tenant.id]);
  if (!p) throw notFound('payment');
  const full = await payments.getPayment(req.tenant.accountId, id);
  const r = full.payment;
  return {
    payment: {
      ...paymentView(p),
      tenancy_id: r.tenancy_id,
      property: { name: r.property.name },
      unit_label: r.unit_label,
      receipt: r.receipt,
      allocations: r.allocations.map((a) => ({ kind: a.kind, description: a.description, period_start: a.period_start, due_date: a.due_date, amount_paise: a.amount_paise })),
      reversed: r.status === 'reversed',
    },
  };
}

// GET /me/bills: the utility bills charged to this tenancy. My share only. Other tenants' shares and names never appear.
async function listBills(req) {
  const { row } = await selectedTenancy(req);
  const a = req.tenant.accountId;
  const [rows] = await pool.query(
    `SELECT b.public_id, b.period_ym, b.amount_paise AS bill_paise, b.units, b.due_date, b.distributed_at, b.doc_key,
            l.amount_paise AS my_paise, ua.utility_type, ua.label AS account_label, ua.charge_method, ua.split_rule, ua.fixed_basis, ua.pay_url, ua.biller_name,
            m.prev_reading, m.curr_reading, m.rate_paise AS reading_rate, m.photo_key AS meter_photo,
            (SELECT COUNT(*) FROM \`utility_charge_link\` l2 WHERE l2.utility_bill_id = b.id AND l2.owner_account_id = b.owner_account_id) AS sharing,
            c.id AS charge_id, CAST(COALESCE((SELECT SUM(pa.amount_paise) FROM \`payment_allocation\` pa WHERE pa.charge_id = c.id), 0) AS SIGNED) AS paid, c.amount_paise AS charge_paise
       FROM \`utility_charge_link\` l
       JOIN \`utility_bill\` b ON b.id = l.utility_bill_id AND b.owner_account_id = l.owner_account_id
       JOIN \`utility_account\` ua ON ua.id = b.utility_account_id AND ua.owner_account_id = b.owner_account_id
       JOIN \`rent_charge\` c ON c.id = l.rent_charge_id AND c.owner_account_id = l.owner_account_id
       LEFT JOIN \`meter_reading\` m ON m.id = b.meter_reading_id
      WHERE l.tenancy_id = ? AND l.owner_account_id = ? AND b.status = 'distributed'
      ORDER BY b.period_ym DESC, b.id DESC LIMIT 100`,
    [row.id, a]
  );
  return { tenancy_id: row.public_id, items: rows.map(billView) };
}

function methodText(r) {
  if (r.charge_method === 'submeter') return n(r.reading_rate) > 0 ? `Metered, Rs ${(n(r.reading_rate) / 100).toFixed(2)} per unit` : 'Metered';
  if (r.charge_method === 'fixed') return r.fixed_basis === 'per_head' ? 'Fixed amount per person' : r.fixed_basis === 'per_unit' ? 'Fixed amount per unit' : 'Fixed amount each';
  return 'Bill from the supplier';
}
function splitText(r) {
  if (r.split_rule === 'whole_unit') return 'Your whole unit';
  if (r.split_rule === 'by_head') return `Shared by number of people (${n(r.sharing)} tenancies)`;
  if (r.charge_method === 'fixed') return 'Fixed share';
  return `Shared equally (${n(r.sharing)} tenancies)`;
}

function billView(r) {
  const hasFile = Boolean(r.doc_key || r.meter_photo);
  return {
    public_id: r.public_id, period_ym: r.period_ym, utility_type: r.utility_type, label: r.account_label || null, biller_name: r.biller_name || null,
    bill_total_paise: n(r.bill_paise), my_share_paise: n(r.my_paise), units: r.units != null ? n(r.units) : null, due_date: r.due_date || null,
    method: methodText(r), split: splitText(r), added_at: r.distributed_at ? iso(r.distributed_at) : null,
    reading: r.curr_reading != null ? { prev: n(r.prev_reading), curr: n(r.curr_reading), rate_paise: n(r.reading_rate) } : null,
    paid_paise: n(r.paid), outstanding_paise: Math.max(0, n(r.charge_paise) - n(r.paid)),
    has_file: hasFile, pay_url: r.pay_url || null,
  };
}

// GET /me/bills/:billId/file: the bill picture or document, only when the bill was charged to this tenancy.
async function openBillFile(req) {
  const id = pathId(req.params.billId, 'bill');
  const [[r]] = await pool.query(
    `SELECT b.doc_key FROM \`utility_bill\` b JOIN \`utility_charge_link\` l ON l.utility_bill_id = b.id AND l.owner_account_id = b.owner_account_id
       JOIN \`tenancy\` t ON t.id = l.tenancy_id AND t.owner_account_id = l.owner_account_id
      WHERE b.public_id = ? AND b.owner_account_id = ? AND t.tenant_id = ? AND b.status = 'distributed' LIMIT 1`,
    [id, req.tenant.accountId, req.tenant.id]
  );
  if (!r) throw notFound('bill');
  const [[m]] = await pool.query('SELECT m.photo_key FROM `utility_bill` b JOIN `meter_reading` m ON m.id = b.meter_reading_id WHERE b.public_id = ? AND b.owner_account_id = ? LIMIT 1', [id, req.tenant.accountId]);
  const key = r.doc_key || (m && m.photo_key) || null;
  if (!key) throw notFound('bill');
  const stream = await getStorage().openReadStream(key);
  if (!stream) throw notFound('bill');
  return { stream, contentType: CONTENT_TYPE[key.split('.').pop()] || 'application/octet-stream' };
}

// GET /me/notices: what happened that concerns this tenant, written fresh from the records (never the host's activity log text).
async function notices(req) {
  const { row } = await selectedTenancy(req);
  const a = req.tenant.accountId;
  const items = [];
  const [pays] = await pool.query("SELECT `public_id`, `receipt_no`, `kind`, `amount_paise`, `created_at` FROM `payment` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` = 'recorded' ORDER BY `id` DESC LIMIT 20", [row.id, a]);
  for (const p of pays) items.push({ at: iso(p.created_at), kind: 'payment', text: `Payment of Rs ${(n(p.amount_paise) / 100).toFixed(2)} recorded. Receipt ${n(p.receipt_no)}.` });
  const [subs] = await pool.query("SELECT `status`, `amount_paise`, `decided_at`, `reject_reason` FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` <> 'pending_verification' AND `decided_at` IS NOT NULL ORDER BY `id` DESC LIMIT 20", [row.id, a]);
  for (const s of subs) items.push({ at: iso(s.decided_at), kind: 'claim', text: s.status === 'verified' ? `Your payment claim of Rs ${(n(s.amount_paise) / 100).toFixed(2)} was confirmed.` : `Your payment claim of Rs ${(n(s.amount_paise) / 100).toFixed(2)} was not accepted${s.reject_reason ? `: ${s.reject_reason}` : '.'}` });
  const [chg] = await pool.query('SELECT `effective_from`, `new_rent_paise`, `applied_at` FROM `tenancy_rent_change` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `applied_at` IS NOT NULL ORDER BY `id` DESC LIMIT 10', [row.id, a]);
  for (const c of chg) items.push({ at: iso(c.applied_at), kind: 'rent', text: `Your rent changed to Rs ${(n(c.new_rent_paise) / 100).toFixed(2)} from ${c.effective_from}.` });
  const [bills] = await pool.query(
    `SELECT b.distributed_at, b.period_ym, ua.utility_type, l.amount_paise FROM \`utility_charge_link\` l JOIN \`utility_bill\` b ON b.id = l.utility_bill_id AND b.owner_account_id = l.owner_account_id
       JOIN \`utility_account\` ua ON ua.id = b.utility_account_id AND ua.owner_account_id = b.owner_account_id
      WHERE l.tenancy_id = ? AND l.owner_account_id = ? AND b.distributed_at IS NOT NULL AND b.status = 'distributed' ORDER BY b.id DESC LIMIT 10`,
    [row.id, a]
  );
  for (const b of bills) items.push({ at: iso(b.distributed_at), kind: 'bill', text: `A ${b.utility_type} bill for ${b.period_ym} was added: your share is Rs ${(n(b.amount_paise) / 100).toFixed(2)}.` });
  const [rem] = await pool.query("SELECT `reminded_on`, `created_at` FROM `rent_reminder_log` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` = 'sent' ORDER BY `id` DESC LIMIT 10", [row.id, a]);
  for (const r of rem) items.push({ at: iso(r.created_at), kind: 'reminder', text: 'A rent reminder was sent to you.' });
  const [msgs] = await pool.query(
    `SELECT m.created_at, m.kind, m.body FROM \`tenant_request_message\` m JOIN \`tenant_request\` q ON q.id = m.request_id AND q.owner_account_id = m.owner_account_id
      WHERE q.tenancy_id = ? AND q.owner_account_id = ? AND m.author_role <> 'tenant' ORDER BY m.id DESC LIMIT 10`,
    [row.id, a]
  );
  for (const m of msgs) items.push({ at: iso(m.created_at), kind: 'request', text: m.kind === 'status' ? `Your request: ${m.body}` : 'Your host replied to one of your requests.' });
  items.sort((x, y) => (x.at < y.at ? 1 : -1));
  return { tenancy_id: row.public_id, items: items.slice(0, 50) };
}

// What a tenant may edit about themselves, only while the owner allows it (account switch AND this tenant's choice). Never the phone (it is the
// login), the id number, the GSTIN, the notes or the owner's reference.
const SELF_FIELDS = ['name', 'email', 'business_name'];

async function selfEditState(t, db = pool) {
  const [[r]] = await db.query(
    'SELECT te.`email`, te.`business_name`, te.`self_edit_allowed`, te.`app_password_shared`, te.`gender`, te.`date_of_birth`, te.`emergency_contact_name`, te.`emergency_contact_phone`, te.`occupation`, te.`company_or_college`, te.`work_shift`, te.`vehicle_number`, te.`home_address`, a.`allow_tenant_edit` FROM `tenant` te JOIN `owner_account` a ON a.`id` = te.`owner_account_id` WHERE te.`id` = ? AND te.`owner_account_id` = ? LIMIT 1',
    [t.id, t.accountId]
  );
  return { row: r, allowed: Boolean(r && r.allow_tenant_edit && r.self_edit_allowed) };
}

// GET /me/profile
async function profile(req) {
  const t = req.tenant;
  const { row, allowed } = await selfEditState(t);
  return {
    profile: {
      name: t.name,
      email: row.email || null,
      business_name: row.business_name || null,
      // What the host (or the onboarding form) keeps about the person. Read only here; the host edits it on /tenants.
      details: {
        gender: row.gender || null, date_of_birth: row.date_of_birth || null, emergency_contact_name: row.emergency_contact_name || null,
        emergency_contact_phone: row.emergency_contact_phone ? maskPhone(row.emergency_contact_phone) : null, occupation: row.occupation || null,
        company_or_college: row.company_or_college || null, work_shift: row.work_shift || null, vehicle_number: row.vehicle_number || null, home_address: row.home_address || null,
      },
      phone: maskPhone(t.phone),
      id_on_file: t.idLast4 ? { type: t.idProofType || 'id', masked: `XXXX ${t.idLast4}` } : null,
      can_edit: allowed,
      editable_fields: allowed ? SELF_FIELDS : [],
      password_is_shared: Boolean(row.app_password_shared),
    },
    owner: await ownerContact(t.accountId),
  };
}

// PATCH /me/profile. Only name, email, business_name, only when allowed. Writes an activity entry the owner sees (who, what; the email value itself is not written).
async function updateProfile(req, ctx) {
  const t = req.tenant;
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  for (const k of Object.keys(body)) if (!SELF_FIELDS.includes(k)) throw propError(400, `field not allowed: ${String(k).slice(0, 60)}`);
  const { allowed } = await selfEditState(t);
  if (!allowed) throw propError(403, 'your host has not allowed you to edit your details');
  const { parseBody } = require('../tenancy/validate');
  const data = parseBody('tenant', 'update', body);
  const columns = Object.keys(data);
  const { withTransaction } = require('../../db/tx');
  const { ACTIONS } = require('../audit/actions');
  const audit = require('../audit/audit.service');
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT * FROM `tenant` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [t.id, t.accountId]);
    if (!before) throw notFound('tenant');
    if (columns.length === 0) return;
    await conn.query(`UPDATE \`tenant\` SET ${columns.map((c) => `\`${c}\` = ?`).join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...columns.map((c) => data[c]), t.id, t.accountId]);
    const changes = {};
    for (const c of columns) {
      const a = before[c] === undefined ? null : before[c];
      const b = data[c] === undefined ? null : data[c];
      if (a === b) continue;
      changes[c] = c === 'email' ? { from: '[redacted]', to: '[redacted]' } : { from: a, to: b };
    }
    if (!audit.hasChanges(changes)) return;
    if (changes.name && before.user_id) await conn.query("UPDATE `user` SET `name` = ? WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant'", [data.name, before.user_id, t.accountId]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANT_SELF_UPDATE, entityType: 'tenant', entityPublicId: before.public_id,
      summary: `The tenant ${audit.quote(before.name)} edited their own details: ${Object.keys(changes).join(', ')}`, changes,
    }, conn);
  });
  req.tenant.name = data.name || req.tenant.name;
  return profile(req);
}

// POST /me/password { current_password, password }. The tenant swaps the shared password for their own (optional, never forced).
async function setOwnPassword(req, ctx) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const result = await require('../auth/auth.service').setPassword(req.context, { password: b.password, currentPassword: b.current_password }, ctx);
  await pool.query('UPDATE `tenant` SET `app_password_shared` = 0 WHERE `id` = ? AND `owner_account_id` = ?', [req.tenant.id, req.tenant.accountId]);
  return { updated: true, token: result.token };
}

module.exports = { home, dues, rentHistory, payInfo, submitPayment, listSubmissions, scanPayment, listPayments, getPayment, listBills, openBillFile, notices, profile, updateProfile, setOwnPassword };
