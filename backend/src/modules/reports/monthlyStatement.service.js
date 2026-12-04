'use strict';

// Phase 4 monthly statement: one month, one property or all, in whole paise. Cash basis for money in, as the owner's books are kept:
//   rent_collected       payments of kind rent recorded in the month (paid_on), less rent refunds, less the part that went to utility charges
//   utility_recovered    the part of those payments that paid utility charges (electricity and so on passed on to tenants)
//   pending_dues         what tenants still owe on charges due on or before the end of the month, as of now (overdue and not yet due kept apart)
//   utility_expenses     bills the owner paid for the month (utility_bill of that period, rejected ones left out, the fixed monthly charges left out:
//                        a fixed charge is something the owner bills tenants, not a cost)
//   maintenance_expenses building expenses the owner logged for the month (Expenses screen: salaries, cleaning, WiFi, meters ...). Also listed by category.
//   net_property_profit  (rent_collected + utility_recovered) - building expenses: the same Collected minus Expenses figure as the Expenses screen
//   deposits_held        deposits paid in up to the end of the month, less refunds and deductions up to then, plus deposits held from before the app
//   net_operating_income rent_collected + utility_recovered - utility_expenses - maintenance_expenses
// Nothing here writes anything except the send log.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const ist = require('../../utils/ist');
const { n, notFound, rupees } = require('../tenancy/common');
const { single, queryUuid, queryEnum } = require('../tenancy/validate');
const sender = require('../auth/whatsapp.sender');
const expenses = require('../ledger_sheet/expenses.service');

const FORMATS = ['json', 'csv', 'pdf'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const NOTES = [
  'Rent collected is cash received in the month (payment date), excluding amounts that paid utility charges.',
  'Pending dues are charges due on or before the month end that are still unpaid as of the time this statement was made.',
  'Utility expenses are the bills for the month; fixed monthly utility charges are not an expense.',
  'Maintenance expenses are the building expenses logged on the Expenses screen for the month. Net property profit is total collected minus those expenses; net operating income also takes off the utility bills.',
  'Security deposits held are as at the month end.',
];

const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const rs = (paise) => (n(paise) / 100).toFixed(2);
const rsGroup = (paise) => {
  const neg = n(paise) < 0;
  const [whole, dec] = (Math.abs(n(paise)) / 100).toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${rest ? `${rest},` : ''}${last3}.${dec}`;
};

function parseQuery(query) {
  const raw = single(query.month, 'month');
  const month = raw === undefined || raw === '' ? ist.addMonths(ist.monthStart(ist.todayIST()), -1).slice(0, 7) : raw;
  if (!MONTH.test(month)) throw propError(400, 'month must look like 2026-04');
  if (month > ist.todayIST().slice(0, 7)) throw propError(400, 'month can not be in the future');
  return { month, propertyPublicId: queryUuid(query.propertyId !== undefined ? query.propertyId : query.property_id, 'propertyId'), format: queryEnum(query.format, 'format', FORMATS) || 'json' };
}

async function loadProperties(owner, propertyPublicId) {
  const [rows] = await pool.query(
    `SELECT \`id\`, \`public_id\`, \`name\` FROM \`property\` WHERE \`owner_account_id\` = ?${propertyPublicId ? ' AND `public_id` = ?' : ''} ORDER BY \`name\`, \`id\``,
    propertyPublicId ? [owner, propertyPublicId] : [owner]
  );
  if (propertyPublicId && rows.length === 0) throw notFound('property');
  return rows;
}

const byProperty = (rows, key = 'v') => new Map(rows.map((r) => [r.property_id, n(r[key])]));

async function build(owner, month, propertyPublicId) {
  const properties = await loadProperties(owner, propertyPublicId);
  const monthStart = `${month}-01`;
  const monthEnd = ist.monthEnd(monthStart);
  const endOfMonthTs = `${monthEnd} 23:59:59`;
  const today = ist.todayIST();
  const ids = properties.map((p) => p.id);
  const inList = ids.length ? ids.map(() => '?').join(',') : 'NULL';

  const [[acct]] = await pool.query('SELECT `name` FROM `owner_account` WHERE `id` = ?', [owner]);

  const [receipts] = await pool.query(
    `SELECT property_id,
            CAST(COALESCE(SUM(CASE WHEN kind = 'rent' THEN amount_paise WHEN kind = 'rent_refund' THEN -amount_paise ELSE 0 END), 0) AS SIGNED) AS v
       FROM payment WHERE owner_account_id = ? AND status = 'recorded' AND paid_on BETWEEN ? AND ? AND property_id IN (${inList}) GROUP BY property_id`,
    [owner, monthStart, monthEnd, ...ids]
  );
  const [utilRecovered] = await pool.query(
    `SELECT p.property_id, CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS v
       FROM payment_allocation a JOIN payment p ON p.id = a.payment_id AND p.owner_account_id = a.owner_account_id
       JOIN rent_charge c ON c.id = a.charge_id AND c.owner_account_id = a.owner_account_id
      WHERE a.owner_account_id = ? AND p.status = 'recorded' AND p.kind = 'rent' AND c.kind = 'utility' AND p.paid_on BETWEEN ? AND ? AND p.property_id IN (${inList})
      GROUP BY p.property_id`,
    [owner, monthStart, monthEnd, ...ids]
  );
  const [dues] = await pool.query(
    `SELECT x.property_id,
            CAST(COALESCE(SUM(CASE WHEN x.due_date < ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS overdue,
            CAST(COALESCE(SUM(CASE WHEN x.due_date >= ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS pending
       FROM (SELECT t.property_id, c.due_date, CAST(c.amount_paise AS SIGNED) - CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS owed
               FROM rent_charge c JOIN tenancy t ON t.id = c.tenancy_id AND t.owner_account_id = c.owner_account_id
               LEFT JOIN payment_allocation a ON a.charge_id = c.id
              WHERE c.owner_account_id = ? AND c.due_date <= ? AND t.property_id IN (${inList}) GROUP BY c.id) x
      WHERE x.owed > 0 GROUP BY x.property_id`,
    [today, today, owner, monthEnd, ...ids]
  );
  const [utilExp] = await pool.query(
    `SELECT property_id, CAST(COALESCE(SUM(amount_paise), 0) AS SIGNED) AS v FROM utility_bill
      WHERE owner_account_id = ? AND period_ym = ? AND status <> 'rejected' AND source <> 'fixed' AND property_id IN (${inList}) GROUP BY property_id`,
    [owner, month, ...ids]
  );
  const [buildingExp] = await pool.query(
    `SELECT property_id, CAST(COALESCE(SUM(amount_paise), 0) AS SIGNED) AS v FROM building_expense
      WHERE owner_account_id = ? AND month_key = ? AND property_id IN (${inList}) GROUP BY property_id`,
    [owner, month, ...ids]
  );
  const [depPaid] = await pool.query(
    `SELECT property_id,
            CAST(COALESCE(SUM(CASE WHEN kind = 'deposit' THEN amount_paise WHEN kind = 'deposit_refund' THEN -amount_paise ELSE 0 END), 0) AS SIGNED) AS v
       FROM payment WHERE owner_account_id = ? AND status = 'recorded' AND paid_on <= ? AND kind IN ('deposit', 'deposit_refund') AND property_id IN (${inList}) GROUP BY property_id`,
    [owner, monthEnd, ...ids]
  );
  const [depDeduct] = await pool.query(
    `SELECT t.property_id, CAST(COALESCE(SUM(d.amount_paise), 0) AS SIGNED) AS v
       FROM tenancy_deposit_deduction d JOIN tenancy t ON t.id = d.tenancy_id AND t.owner_account_id = d.owner_account_id
      WHERE d.owner_account_id = ? AND d.created_at <= ? AND t.property_id IN (${inList}) GROUP BY t.property_id`,
    [owner, endOfMonthTs, ...ids]
  );
  const [depOpening] = await pool.query(
    `SELECT t.property_id, CAST(COALESCE(SUM(o.amount_paise), 0) AS SIGNED) AS v
       FROM opening_entry o JOIN tenancy t ON t.id = o.tenancy_id AND t.owner_account_id = o.owner_account_id
      WHERE o.owner_account_id = ? AND o.kind = 'deposit_held' AND o.created_at <= ? AND t.property_id IN (${inList}) GROUP BY t.property_id`,
    [owner, endOfMonthTs, ...ids]
  );

  const receiptsBy = byProperty(receipts);
  const utilBy = byProperty(utilRecovered);
  const expBy = byProperty(utilExp);
  const buildBy = byProperty(buildingExp);
  const paidBy = byProperty(depPaid);
  const dedBy = byProperty(depDeduct);
  const openBy = byProperty(depOpening);
  const overdueBy = new Map(dues.map((r) => [r.property_id, n(r.overdue)]));
  const pendingBy = new Map(dues.map((r) => [r.property_id, n(r.pending)]));
  const get = (m, id) => m.get(id) || 0;

  const rows = properties.map((p) => {
    const utilityRecovered = get(utilBy, p.id);
    const rentCollected = get(receiptsBy, p.id) - utilityRecovered;
    const utilityExpenses = get(expBy, p.id);
    const maintenance = get(buildBy, p.id);
    const overdue = get(overdueBy, p.id);
    const pending = get(pendingBy, p.id);
    return {
      property_id: p.public_id,
      property_name: p.name,
      rent_collected_paise: rentCollected,
      utility_recovered_paise: utilityRecovered,
      overdue_dues_paise: overdue,
      not_yet_due_paise: pending,
      pending_dues_paise: overdue + pending,
      utility_expenses_paise: utilityExpenses,
      maintenance_expenses_paise: maintenance,
      deposits_held_paise: get(paidBy, p.id) + get(openBy, p.id) - get(dedBy, p.id),
      net_property_profit_paise: rentCollected + utilityRecovered - maintenance,
      net_operating_income_paise: rentCollected + utilityRecovered - utilityExpenses - maintenance,
    };
  });
  const KEYS = ['rent_collected_paise', 'utility_recovered_paise', 'overdue_dues_paise', 'not_yet_due_paise', 'pending_dues_paise', 'utility_expenses_paise', 'maintenance_expenses_paise', 'deposits_held_paise', 'net_property_profit_paise', 'net_operating_income_paise'];
  const totals = Object.fromEntries(KEYS.map((k) => [k, rows.reduce((s, r) => s + r[k], 0)]));
  // Category breakdown of the month and the average over the last 6 months (Collected, Expenses, Net property profit), for the CA PDF.
  const firstTrend = ist.addMonths(`${month}-01`, -5).slice(0, 7);
  const trendTotals = await expenses.monthlyTotals(owner, propertyPublicId && properties[0] ? properties[0].id : null, firstTrend, month);
  const counted = [...trendTotals.values()].filter((v) => v.collected > 0 || v.expenses > 0);
  const mean = (f) => (counted.length ? Math.round(counted.reduce((sum, v) => sum + f(v), 0) / counted.length) : 0);
  return {
    month,
    month_label: monthLabel(month),
    expense_breakdown: await expenses.expenseBreakdown(owner, ids, month),
    monthly_average: { collected_paise: mean((v) => v.collected), expenses_paise: mean((v) => v.expenses), net_property_profit_paise: mean((v) => v.collected - v.expenses), months_counted: counted.length },
    period: { from: monthStart, to: monthEnd },
    generated_on: today,
    account_name: acct ? acct.name : '',
    scope: propertyPublicId ? 'property' : 'all',
    properties: rows,
    totals,
    notes: NOTES,
  };
}

// CSV

function csvCell(v) {
  let s = String(v === null || v === undefined ? '' : v);
  // A cell that starts like a formula is made plain text (spreadsheet formula injection), a property name is the owner's own input.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(st) {
  const head = ['Property', 'Rent collected (INR)', 'Utility recovered (INR)', 'Pending dues (INR)', 'of which overdue (INR)', 'Utility expenses (INR)', 'Maintenance expenses (INR)', 'Security deposits held (INR)', 'Net operating income (INR)'];
  const line = (name, r) => [name, rs(r.rent_collected_paise), rs(r.utility_recovered_paise), rs(r.pending_dues_paise), rs(r.overdue_dues_paise), rs(r.utility_expenses_paise), rs(r.maintenance_expenses_paise), rs(r.deposits_held_paise), rs(r.net_operating_income_paise)];
  const out = [
    ['Monthly statement', st.month_label],
    ['Account', st.account_name],
    ['Period', `${st.period.from} to ${st.period.to}`],
    [],
    head,
    ...st.properties.map((p) => line(p.property_name, p)),
    line('TOTAL', st.totals),
    [],
    ['Net property profit (collected minus building expenses)', rs(st.totals.net_property_profit_paise || 0)],
    ...(st.expense_breakdown || []).map((b) => [`Building expense: ${b.category}`, rs(b.amount_paise)]),
    ['Average of last months: collected / expenses / net profit', rs((st.monthly_average || {}).collected_paise || 0), rs((st.monthly_average || {}).expenses_paise || 0), rs((st.monthly_average || {}).net_property_profit_paise || 0)],
    [],
    ...st.notes.map((x) => ['Note', x]),
  ];
  return `﻿${out.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// PDF (pdfkit, the built in Helvetica; the rupee sign is not in that font, so the amounts say INR)

function toPdf(st) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Monthly statement ${st.month}`, Author: 'CrawlUP' } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const L = 40; const W = 515;
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111').text('Monthly Statement', L, 40);
  doc.font('Helvetica').fontSize(11).fillColor('#444444').text(`${st.month_label}  |  ${st.account_name}`, L, 64);
  doc.text(`Period ${st.period.from} to ${st.period.to}  |  Prepared ${st.generated_on}  |  Amounts in INR`, L, 80);
  doc.moveTo(L, 100).lineTo(L + W, 100).strokeColor('#cccccc').stroke();

  // Summary block
  const t = st.totals;
  const kpis = [
    ['Rent collected', t.rent_collected_paise], ['Utility recovered', t.utility_recovered_paise], ['Pending dues', t.pending_dues_paise],
    ['Utility expenses', t.utility_expenses_paise], ['Maintenance expenses', t.maintenance_expenses_paise], ['Security deposits held', t.deposits_held_paise],
  ];
  let y = 112;
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111').text('Summary', L, y); y += 20;
  doc.font('Helvetica').fontSize(10.5);
  for (const [label, v] of kpis) {
    doc.fillColor('#333333').text(label, L, y); doc.text(rsGroup(v), L + 300, y, { width: 215, align: 'right' }); y += 16;
  }
  doc.moveTo(L, y + 2).lineTo(L + W, y + 2).strokeColor('#999999').stroke();
  y += 8;
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111').text('Net operating income', L, y); doc.text(rsGroup(t.net_operating_income_paise), L + 300, y, { width: 215, align: 'right' });
  y += 26;

  // Collected, building expenses and net property profit, with the category breakdown and the average of the last months
  const collected = t.rent_collected_paise + t.utility_recovered_paise;
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111').text('Building expenses and net property profit', L, y); y += 20;
  doc.font('Helvetica').fontSize(10.5);
  for (const [label, v] of [['Total collected', collected], ['Building expenses', t.maintenance_expenses_paise]]) {
    doc.fillColor('#333333').text(label, L, y); doc.text(rsGroup(v), L + 300, y, { width: 215, align: 'right' }); y += 16;
  }
  doc.font('Helvetica-Bold').fillColor('#111111').text('Net property profit', L, y); doc.text(rsGroup(t.net_property_profit_paise), L + 300, y, { width: 215, align: 'right' }); y += 18;
  doc.font('Helvetica').fontSize(9.5).fillColor('#555555');
  for (const b of st.expense_breakdown) {
    if (y > 740) { doc.addPage(); y = 40; }
    doc.text(`   ${b.category}`, L, y, { width: 280, lineBreak: false, ellipsis: true }); doc.text(rsGroup(b.amount_paise), L + 300, y, { width: 215, align: 'right' }); y += 14;
  }
  if (st.monthly_average.months_counted > 0) {
    const avg = st.monthly_average;
    doc.fillColor('#333333').text(`Average of the last ${avg.months_counted} month${avg.months_counted === 1 ? '' : 's'}: collected ${rsGroup(avg.collected_paise)}, expenses ${rsGroup(avg.expenses_paise)}, net profit ${rsGroup(avg.net_property_profit_paise)}`, L, y + 2, { width: W }); y = doc.y + 4;
  }
  y += 22;

  // Property table
  const cols = [['Property', 130, 'left'], ['Rent', 62, 'right'], ['Utility rec.', 62, 'right'], ['Pending', 62, 'right'], ['Expenses', 62, 'right'], ['Deposits', 62, 'right'], ['NOI', 75, 'right']];
  const drawRow = (cells, bold) => {
    if (y > 760) { doc.addPage(); y = 40; }
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#111111');
    let x = L;
    cols.forEach(([, w, align], i) => { doc.text(String(cells[i]), x + 2, y, { width: w - 4, align, lineBreak: false, ellipsis: true }); x += w; });
    y += 15;
  };
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111').text('By property', L, y); y += 20;
  drawRow(cols.map((c) => c[0]), true);
  doc.moveTo(L, y - 2).lineTo(L + W, y - 2).strokeColor('#999999').stroke();
  const cells = (name, r) => [name, rsGroup(r.rent_collected_paise), rsGroup(r.utility_recovered_paise), rsGroup(r.pending_dues_paise), rsGroup(r.utility_expenses_paise + r.maintenance_expenses_paise), rsGroup(r.deposits_held_paise), rsGroup(r.net_operating_income_paise)];
  for (const p of st.properties) drawRow(cells(p.property_name, p), false);
  doc.moveTo(L, y - 1).lineTo(L + W, y - 1).strokeColor('#999999').stroke();
  drawRow(cells('Total', st.totals), true);

  y += 14;
  if (y > 700) { doc.addPage(); y = 40; }
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#111111').text('Notes', L, y); y += 14;
  doc.font('Helvetica').fontSize(8.5).fillColor('#555555');
  for (const note of st.notes) { doc.text(`- ${note}`, L, y, { width: W }); y = doc.y + 3; }
  doc.fontSize(8).fillColor('#888888').text('Generated by CrawlUP. Figures are from the owner\'s own records in the app and are not audited.', L, y + 10, { width: W });
  doc.end();
  return done;
}

// Public entry points

// GET /reports/monthly-statement. Returns { format, json } or { format, filename, contentType, body }.
async function statement(owner, query) {
  const { month, propertyPublicId, format } = parseQuery(query || {});
  const st = await build(owner, month, propertyPublicId);
  if (format === 'csv') return { format, filename: `statement-${month}.csv`, contentType: 'text/csv; charset=utf-8', body: toCsv(st) };
  if (format === 'pdf') return { format, filename: `statement-${month}.pdf`, contentType: 'application/pdf', body: await toPdf(st) };
  return { format: 'json', json: st };
}

function summaryText(st) {
  const t = st.totals;
  return [
    `Monthly statement for ${st.month_label}${st.scope === 'property' ? ` (${st.properties[0].property_name})` : ''}`,
    `Rent collected: ${rupees(t.rent_collected_paise)}`,
    `Utility recovered: ${rupees(t.utility_recovered_paise)}`,
    `Pending dues: ${rupees(t.pending_dues_paise)}`,
    `Expenses: ${rupees(t.utility_expenses_paise + t.maintenance_expenses_paise)}`,
    `Net operating income: ${rupees(t.net_operating_income_paise)}`,
    `Security deposits held: ${rupees(t.deposits_held_paise)}`,
    'Open the app, Reports, for the CA PDF and CSV.',
  ].join('\n');
}

async function ownerPhone(owner) {
  const [[u]] = await pool.query("SELECT `phone` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' AND `status` = 'active' ORDER BY `id` LIMIT 1", [owner]);
  return u ? u.phone : null;
}

const isConfigured = () => sender.whatsappConfigured();

// Sends the summary to the owner's own WhatsApp number and writes the log row. Returns { sent, reason? } (reason: not_configured | no_phone | send_failed).
// trigger 'monthly_job' is skipped when that month was already sent (the job is safe to run twice); 'manual' always sends.
async function sendToOwner(owner, { month, propertyPublicId = undefined, trigger, requestId = null } = {}) {
  if (!isConfigured()) return { sent: false, reason: 'not_configured' };
  const phone = await ownerPhone(owner);
  if (!phone) return { sent: false, reason: 'no_phone' };
  if (trigger === 'monthly_job') {
    const [[already]] = await pool.query("SELECT 1 AS x FROM `statement_send_log` WHERE `owner_account_id` = ? AND `statement_ym` = ? AND `trigger_kind` = 'monthly_job' AND `status` = 'sent' LIMIT 1", [owner, month]);
    if (already) return { sent: false, reason: 'already_sent' };
  }
  const st = await build(owner, month, propertyPublicId);
  const t = st.totals;
  const r = await sender.sendMonthlyStatement(phone, {
    month: st.month_label, rentCollected: rupees(t.rent_collected_paise), pendingDues: rupees(t.pending_dues_paise),
    expenses: rupees(t.utility_expenses_paise + t.maintenance_expenses_paise), noi: rupees(t.net_operating_income_paise), depositsHeld: rupees(t.deposits_held_paise),
    text: summaryText(st),
  }, { ownerAccountId: owner, requestId });
  const status = r.sent ? 'sent' : 'failed';
  await pool.query(
    'INSERT INTO `statement_send_log` (`owner_account_id`, `statement_ym`, `trigger_kind`, `status`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `status` = VALUES(`status`)',
    [owner, month, trigger, status]
  );
  return r.sent ? { sent: true } : { sent: false, reason: 'send_failed' };
}

// POST /reports/monthly-statement/send-whatsapp { month?, propertyId? }
async function sendNow(owner, body, ctx) {
  body = body || {};
  for (const k of Object.keys(body)) if (!['month', 'propertyId'].includes(k)) throw propError(400, `field not allowed: ${k}`);
  const { month, propertyPublicId } = parseQuery({ month: body.month, propertyId: body.propertyId });
  if (propertyPublicId) await loadProperties(owner, propertyPublicId);
  const r = await sendToOwner(owner, { month, propertyPublicId, trigger: 'manual', requestId: ctx && ctx.requestId });
  return { month, ...r };
}

module.exports = { statement, sendNow, sendToOwner, build, toCsv, isConfigured, parseQuery };
