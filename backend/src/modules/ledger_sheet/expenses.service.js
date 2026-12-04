'use strict';

// Building expenses and net property profit (owner only: the profit is the owner's own business).
//   Total Collected   rent payments recorded in the month (paid_on), less rent refunds. Cash basis, the same figure as the monthly statement.
//   Building Expenses what the owner logged in building_expense for the month (electricity meters, water, WiFi, salaries, cleaning ...).
//   Net Property Profit = Total Collected - Building Expenses.
// Government utility bills kept in the Utilities module are reported by the statement as utility expenses. Log a bill in one place only,
// otherwise the statement would count it twice.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const ist = require('../../utils/ist');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { UUID } = require('../../middleware/requestId');
const { n, notFound, pathId, rupees, today } = require('../tenancy/common');
const heads = require('./heads.service');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DEFAULT_CATEGORIES = ['Electricity', 'Water', 'Internet / WiFi', 'Staff salary', 'Cleaning', 'Maintenance and repairs', 'Property tax', 'Other'];
const MAX_CATEGORIES = 40;
const MAX_TREND = 12;

function text(value, name, max, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw propError(400, `${name} is required`);
    return null;
  }
  if (typeof value !== 'string') throw propError(400, `${name} must be text`);
  const s = value.trim().replace(/\s+/g, ' ');
  if (s.length === 0 && required) throw propError(400, `${name} is required`);
  if (s.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  if (/[<>]/.test(s)) throw propError(400, `${name} must not contain angle brackets`);
  return s || null;
}

function monthOf(value, { fallback = true } = {}) {
  const month = value === undefined || value === null || value === '' ? (fallback ? today().slice(0, 7) : null) : value;
  if (month === null) return null;
  if (typeof month !== 'string' || !MONTH.test(month)) throw propError(400, 'month must look like 2026-04');
  return month;
}

async function ensureCategories(db, owner) {
  const [[have]] = await db.query('SELECT COUNT(*) AS c FROM `building_expense_category` WHERE `owner_account_id` = ?', [owner]);
  if (n(have.c) > 0) return;
  for (let i = 0; i < DEFAULT_CATEGORIES.length; i += 1) {
    await db.query('INSERT INTO `building_expense_category` (`public_id`, `owner_account_id`, `name`, `sort_order`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `id` = `id`', [newPublicId(), owner, DEFAULT_CATEGORIES[i], i + 1]);
  }
}

const serCategory = (r) => ({ public_id: r.public_id, name: r.name, sort_order: n(r.sort_order), is_active: n(r.is_active) === 1 });

async function listCategories(owner) {
  await ensureCategories(pool, owner);
  const [rows] = await pool.query('SELECT * FROM `building_expense_category` WHERE `owner_account_id` = ? ORDER BY `sort_order`, `id`', [owner]);
  return { categories: rows.map(serCategory) };
}

async function createCategory(owner, body, ctx) {
  heads.onlyFields(body, ['name']);
  const name = text(body.name, 'name', 60, { required: true });
  return withTransaction(async (conn) => {
    await ensureCategories(conn, owner);
    const [[count]] = await conn.query('SELECT COUNT(*) AS c, COALESCE(MAX(`sort_order`), 0) AS m FROM `building_expense_category` WHERE `owner_account_id` = ?', [owner]);
    if (n(count.c) >= MAX_CATEGORIES) throw propError(409, `at most ${MAX_CATEGORIES} categories`);
    const publicId = newPublicId();
    try {
      await conn.query('INSERT INTO `building_expense_category` (`public_id`, `owner_account_id`, `name`, `sort_order`) VALUES (?, ?, ?, ?)', [publicId, owner, name, n(count.m) + 1]);
    } catch (err) {
      if (isDuplicate(err)) throw propError(409, 'a category with this name already exists');
      throw err;
    }
    await audit.record(ctx, { action: ACTIONS.EXPENSE_CATEGORY_CREATE, entityType: 'expense_category', entityPublicId: publicId, summary: `Added expense category ${audit.quote(name)}`, changes: { name: { from: null, to: name } } }, conn);
    const [[row]] = await conn.query('SELECT * FROM `building_expense_category` WHERE `public_id` = ?', [publicId]);
    return { category: serCategory(row) };
  });
}

async function updateCategory(owner, publicId, body, ctx) {
  heads.onlyFields(body, ['name', 'is_active']);
  if (Object.keys(body).length === 0) throw propError(400, 'nothing to change');
  const id = pathId(publicId, 'category');
  return withTransaction(async (conn) => {
    const [[c]] = await conn.query('SELECT * FROM `building_expense_category` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
    if (!c) throw notFound('category');
    const sets = []; const vals = []; const changes = {};
    if (body.name !== undefined) {
      const name = text(body.name, 'name', 60, { required: true });
      if (name !== c.name) { sets.push('`name` = ?'); vals.push(name); changes.name = { from: c.name, to: name }; }
    }
    if (body.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw propError(400, 'is_active must be true or false');
      if (body.is_active !== (n(c.is_active) === 1)) { sets.push('`is_active` = ?'); vals.push(body.is_active ? 1 : 0); changes.is_active = { from: n(c.is_active) === 1, to: body.is_active }; }
    }
    if (sets.length > 0) {
      try {
        await conn.query(`UPDATE \`building_expense_category\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, c.id, owner]);
      } catch (err) {
        if (isDuplicate(err)) throw propError(409, 'a category with this name already exists');
        throw err;
      }
      await audit.record(ctx, { action: ACTIONS.EXPENSE_CATEGORY_UPDATE, entityType: 'expense_category', entityPublicId: c.public_id, summary: `Changed expense category ${audit.quote(c.name)}: ${Object.keys(changes).join(', ')}`, changes }, conn);
    }
    const [[row]] = await conn.query('SELECT * FROM `building_expense_category` WHERE `id` = ?', [c.id]);
    return { category: serCategory(row) };
  });
}

async function findCategory(db, owner, publicId, { activeOnly = true } = {}) {
  if (typeof publicId !== 'string' || !UUID.test(publicId)) throw propError(400, 'category_id is invalid');
  const [[c]] = await db.query('SELECT * FROM `building_expense_category` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId.toLowerCase(), owner]);
  if (!c) throw notFound('category');
  if (activeOnly && n(c.is_active) !== 1) throw propError(409, 'this category is switched off');
  return c;
}

// Recurring bills

const BILL_SELECT = `SELECT b.*, c.public_id AS category_public_id, c.name AS category_name, p.public_id AS property_public_id, p.name AS property_name
  FROM \`building_recurring_bill\` b
  JOIN \`building_expense_category\` c ON c.id = b.category_id AND c.owner_account_id = b.owner_account_id
  JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id`;

const serBill = (r) => ({
  public_id: r.public_id, label: r.label, account_ref: r.account_ref || null, floor_label: r.floor_label || null, supplier: r.supplier || null,
  default_amount_paise: r.default_amount_paise === null ? null : n(r.default_amount_paise), is_active: n(r.is_active) === 1,
  category: { public_id: r.category_public_id, name: r.category_name }, property: { public_id: r.property_public_id, name: r.property_name },
});

async function listBills(owner, query) {
  const where = ['b.`owner_account_id` = ?']; const params = [owner];
  if (query.property_id !== undefined && query.property_id !== '' && query.property_id !== 'all') {
    const p = await heads.findProperty(pool, owner, query.property_id);
    where.push('b.`property_id` = ?'); params.push(p.id);
  }
  const [rows] = await pool.query(`${BILL_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.name, c.sort_order, b.label, b.id`, params);
  return { recurring_bills: rows.map(serBill) };
}

async function createBill(owner, body, ctx) {
  heads.onlyFields(body, ['property_id', 'category_id', 'label', 'account_ref', 'floor_label', 'supplier', 'default_amount_paise']);
  const label = text(body.label, 'label', 80, { required: true });
  const accountRef = text(body.account_ref, 'account_ref', 60);
  const floor = text(body.floor_label, 'floor_label', 40);
  const supplier = text(body.supplier, 'supplier', 80);
  const amount = body.default_amount_paise === undefined ? null : heads.cleanPaise(body.default_amount_paise, 'default_amount_paise');
  const prop = await heads.findProperty(pool, owner, body.property_id, { body: true });
  return withTransaction(async (conn) => {
    await ensureCategories(conn, owner);
    const cat = await findCategory(conn, owner, body.category_id);
    const publicId = newPublicId();
    await conn.query(
      'INSERT INTO `building_recurring_bill` (`public_id`, `owner_account_id`, `property_id`, `category_id`, `label`, `account_ref`, `floor_label`, `supplier`, `default_amount_paise`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [publicId, owner, prop.id, cat.id, label, accountRef, floor, supplier, amount]
    );
    await audit.record(ctx, {
      action: ACTIONS.RECURRING_BILL_CREATE, entityType: 'recurring_bill', entityPublicId: publicId, propertyPublicId: prop.public_id,
      summary: `Saved recurring bill ${audit.quote(label)} (${cat.name}) for ${audit.quote(prop.name)}`, changes: { label: { from: null, to: label } },
    }, conn);
    const [[row]] = await conn.query(`${BILL_SELECT} WHERE b.\`public_id\` = ?`, [publicId]);
    return { recurring_bill: serBill(row) };
  });
}

async function updateBill(owner, publicId, body, ctx) {
  heads.onlyFields(body, ['category_id', 'label', 'account_ref', 'floor_label', 'supplier', 'default_amount_paise', 'is_active']);
  if (Object.keys(body).length === 0) throw propError(400, 'nothing to change');
  const id = pathId(publicId, 'recurring bill');
  return withTransaction(async (conn) => {
    const [[b]] = await conn.query('SELECT * FROM `building_recurring_bill` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
    if (!b) throw notFound('recurring bill');
    const sets = []; const vals = []; const changed = [];
    const put = (col, v) => { sets.push(`\`${col}\` = ?`); vals.push(v); changed.push(col); };
    if (body.label !== undefined) put('label', text(body.label, 'label', 80, { required: true }));
    if (body.account_ref !== undefined) put('account_ref', text(body.account_ref, 'account_ref', 60));
    if (body.floor_label !== undefined) put('floor_label', text(body.floor_label, 'floor_label', 40));
    if (body.supplier !== undefined) put('supplier', text(body.supplier, 'supplier', 80));
    if (body.default_amount_paise !== undefined) put('default_amount_paise', heads.cleanPaise(body.default_amount_paise, 'default_amount_paise'));
    if (body.category_id !== undefined) put('category_id', (await findCategory(conn, owner, body.category_id)).id);
    if (body.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw propError(400, 'is_active must be true or false');
      put('is_active', body.is_active ? 1 : 0);
    }
    await conn.query(`UPDATE \`building_recurring_bill\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, b.id, owner]);
    await audit.record(ctx, {
      action: ACTIONS.RECURRING_BILL_UPDATE, entityType: 'recurring_bill', entityPublicId: b.public_id,
      summary: `Changed recurring bill ${audit.quote(b.label)}: ${changed.join(', ')}`, changes: Object.fromEntries(changed.map((k) => [k, { from: '[changed]', to: '[changed]' }])),
    }, conn);
    const [[row]] = await conn.query(`${BILL_SELECT} WHERE b.\`id\` = ?`, [b.id]);
    return { recurring_bill: serBill(row) };
  });
}

// Expenses

const EXPENSE_SELECT = `SELECT e.*, c.public_id AS category_public_id, c.name AS category_name, p.public_id AS property_public_id, p.name AS property_name,
         rb.public_id AS bill_public_id, rb.label AS bill_label
  FROM \`building_expense\` e
  JOIN \`building_expense_category\` c ON c.id = e.category_id AND c.owner_account_id = e.owner_account_id
  JOIN \`property\` p ON p.id = e.property_id AND p.owner_account_id = e.owner_account_id
  LEFT JOIN \`building_recurring_bill\` rb ON rb.id = e.recurring_bill_id`;

const serExpense = (r) => ({
  public_id: r.public_id, month: r.month_key, expense_date: r.expense_date, amount_paise: n(r.amount_paise), vendor: r.vendor || null, note: r.note || null,
  category: { public_id: r.category_public_id, name: r.category_name }, property: { public_id: r.property_public_id, name: r.property_name },
  recurring_bill: r.bill_public_id ? { public_id: r.bill_public_id, label: r.bill_label } : null,
});

async function listExpenses(owner, query) {
  const month = monthOf(query.month, { fallback: false });
  const where = ['e.`owner_account_id` = ?']; const params = [owner];
  if (query.property_id !== undefined && query.property_id !== '' && query.property_id !== 'all') {
    const p = await heads.findProperty(pool, owner, query.property_id);
    where.push('e.`property_id` = ?'); params.push(p.id);
  }
  if (month) { where.push('e.`month_key` = ?'); params.push(month); }
  const limit = query.limit === undefined || query.limit === '' ? 200 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw propError(400, 'limit must be a whole number from 1 to 500');
  const [rows] = await pool.query(`${EXPENSE_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.expense_date DESC, e.id DESC LIMIT ?`, [...params, limit]);
  return { expenses: rows.map(serExpense) };
}

function expenseDate(value, month) {
  if (value === undefined || value === null || value === '') return ist.maxDate(`${month}-01`, ist.minDate(today(), ist.monthEnd(`${month}-01`)));
  if (typeof value !== 'string' || !ist.isValidDate(value)) throw propError(400, 'expense_date must be a date like 2026-04-15');
  return value;
}

async function createExpense(owner, body, ctx) {
  heads.onlyFields(body, ['property_id', 'category_id', 'recurring_bill_id', 'month', 'expense_date', 'amount_paise', 'vendor', 'note']);
  const prop = await heads.findProperty(pool, owner, body.property_id, { body: true });
  return withTransaction(async (conn) => {
    await ensureCategories(conn, owner);
    let bill = null;
    if (body.recurring_bill_id !== undefined && body.recurring_bill_id !== null) {
      const id = heads.bodyId(body.recurring_bill_id, 'recurring_bill_id');
      [[bill]] = await conn.query('SELECT * FROM `building_recurring_bill` WHERE `public_id` = ? AND `owner_account_id` = ? AND `property_id` = ? LIMIT 1', [id, owner, prop.id]);
      if (!bill) throw notFound('recurring bill');
    }
    let cat;
    if (body.category_id !== undefined && body.category_id !== null) cat = await findCategory(conn, owner, body.category_id);
    else if (bill) [[cat]] = await conn.query('SELECT * FROM `building_expense_category` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [bill.category_id, owner]);
    else throw propError(400, 'category_id is required');
    const month = monthOf(body.month);
    if (month > ist.addMonths(ist.monthStart(today()), 1).slice(0, 7)) throw propError(400, 'month is too far in the future');
    const date = expenseDate(body.expense_date, month);
    if (date.slice(0, 7) !== month) throw propError(400, 'expense_date must fall in the month');
    let amount = body.amount_paise;
    if ((amount === undefined || amount === null) && bill && bill.default_amount_paise) amount = n(bill.default_amount_paise);
    if (!Number.isInteger(amount) || amount <= 0 || amount > heads.MAX_PAISE) throw propError(400, 'amount_paise must be a whole number of paise above 0');
    const vendor = text(body.vendor, 'vendor', 80) || (bill && bill.supplier) || null;
    const note = text(body.note, 'note', 255);
    const publicId = newPublicId();
    await conn.query(
      'INSERT INTO `building_expense` (`public_id`, `owner_account_id`, `property_id`, `category_id`, `recurring_bill_id`, `month_key`, `expense_date`, `amount_paise`, `vendor`, `note`, `created_by_user_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [publicId, owner, prop.id, cat.id, bill ? bill.id : null, month, date, amount, vendor, note, ctx.actorUserId || null]
    );
    await audit.record(ctx, {
      action: ACTIONS.EXPENSE_CREATE, entityType: 'expense', entityPublicId: publicId, propertyPublicId: prop.public_id,
      summary: `Logged building expense ${cat.name} ${month} of ${rupees(amount)} for ${audit.quote(prop.name)}`, changes: { amount_paise: { from: null, to: amount }, month: { from: null, to: month } },
    }, conn);
    const [[row]] = await conn.query(`${EXPENSE_SELECT} WHERE e.\`public_id\` = ?`, [publicId]);
    return { expense: serExpense(row) };
  });
}

async function updateExpense(owner, publicId, body, ctx) {
  heads.onlyFields(body, ['category_id', 'month', 'expense_date', 'amount_paise', 'vendor', 'note']);
  if (Object.keys(body).length === 0) throw propError(400, 'nothing to change');
  const id = pathId(publicId, 'expense');
  return withTransaction(async (conn) => {
    const [[e]] = await conn.query('SELECT * FROM `building_expense` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
    if (!e) throw notFound('expense');
    const sets = []; const vals = []; const changes = {};
    const put = (col, v, from) => { sets.push(`\`${col}\` = ?`); vals.push(v); changes[col] = { from, to: v }; };
    const month = body.month !== undefined ? monthOf(body.month) : e.month_key;
    if (body.month !== undefined && month !== e.month_key) put('month_key', month, e.month_key);
    if (body.expense_date !== undefined || body.month !== undefined) {
      const d = body.expense_date !== undefined ? expenseDate(body.expense_date, month) : expenseDate(null, month);
      if (d.slice(0, 7) !== month) throw propError(400, 'expense_date must fall in the month');
      if (d !== e.expense_date) put('expense_date', d, e.expense_date);
    }
    if (body.amount_paise !== undefined) {
      if (!Number.isInteger(body.amount_paise) || body.amount_paise <= 0 || body.amount_paise > heads.MAX_PAISE) throw propError(400, 'amount_paise must be a whole number of paise above 0');
      if (body.amount_paise !== n(e.amount_paise)) put('amount_paise', body.amount_paise, n(e.amount_paise));
    }
    if (body.category_id !== undefined) put('category_id', (await findCategory(conn, owner, body.category_id)).id, e.category_id);
    if (body.vendor !== undefined) put('vendor', text(body.vendor, 'vendor', 80), e.vendor);
    if (body.note !== undefined) put('note', text(body.note, 'note', 255), e.note);
    if (sets.length > 0) {
      await conn.query(`UPDATE \`building_expense\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, e.id, owner]);
      await audit.record(ctx, { action: ACTIONS.EXPENSE_UPDATE, entityType: 'expense', entityPublicId: e.public_id, summary: `Changed building expense of ${e.month_key}: ${Object.keys(changes).join(', ')}`, changes }, conn);
    }
    const [[row]] = await conn.query(`${EXPENSE_SELECT} WHERE e.\`id\` = ?`, [e.id]);
    return { expense: serExpense(row) };
  });
}

async function deleteExpense(owner, publicId, ctx) {
  const id = pathId(publicId, 'expense');
  return withTransaction(async (conn) => {
    const [[e]] = await conn.query('SELECT * FROM `building_expense` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
    if (!e) throw notFound('expense');
    await conn.query('DELETE FROM `building_expense` WHERE `id` = ? AND `owner_account_id` = ?', [e.id, owner]);
    await audit.record(ctx, { action: ACTIONS.EXPENSE_DELETE, entityType: 'expense', entityPublicId: e.public_id, summary: `Deleted building expense of ${rupees(n(e.amount_paise))} (${e.month_key})`, changes: { amount_paise: { from: n(e.amount_paise), to: null } } }, conn);
    return { deleted: true };
  });
}

// Net profit

// Collected (rent payments net of refunds) and expenses for the given months, one property or all. Returns Map month -> { collected, expenses }.
async function monthlyTotals(owner, propertyId, firstMonth, lastMonth) {
  const start = `${firstMonth}-01`; const end = ist.monthEnd(`${lastMonth}-01`);
  const pf = propertyId ? ' AND `property_id` = ?' : '';
  const pp = propertyId ? [propertyId] : [];
  const [pay] = await pool.query(
    `SELECT SUBSTRING(paid_on, 1, 7) AS m,
            CAST(COALESCE(SUM(CASE WHEN kind = 'rent' THEN amount_paise WHEN kind = 'rent_refund' THEN -amount_paise ELSE 0 END), 0) AS SIGNED) AS v
       FROM \`payment\` WHERE owner_account_id = ? AND status = 'recorded' AND paid_on BETWEEN ? AND ?${pf} GROUP BY SUBSTRING(paid_on, 1, 7)`,
    [owner, start, end, ...pp]
  );
  const [exp] = await pool.query(
    `SELECT \`month_key\` AS m, CAST(COALESCE(SUM(amount_paise), 0) AS SIGNED) AS v FROM \`building_expense\`
      WHERE owner_account_id = ? AND month_key BETWEEN ? AND ?${pf} GROUP BY \`month_key\``,
    [owner, firstMonth, lastMonth, ...pp]
  );
  const out = new Map();
  const slot = (m) => { if (!out.has(m)) out.set(m, { collected: 0, expenses: 0 }); return out.get(m); };
  for (const r of pay) slot(r.m).collected = n(r.v);
  for (const r of exp) slot(r.m).expenses = n(r.v);
  return out;
}

// The figures of one month for the statement: { collected_paise, expenses_paise, net_paise, by_category }, per property id (internal) or all.
async function expenseBreakdown(owner, propertyIds, month) {
  if (propertyIds.length === 0) return [];
  const [rows] = await pool.query(
    `SELECT c.name, CAST(SUM(e.amount_paise) AS SIGNED) AS v FROM \`building_expense\` e
       JOIN \`building_expense_category\` c ON c.id = e.category_id AND c.owner_account_id = e.owner_account_id
      WHERE e.owner_account_id = ? AND e.month_key = ? AND e.property_id IN (${propertyIds.map(() => '?').join(',')}) GROUP BY c.id, c.name ORDER BY v DESC`,
    [owner, month, ...propertyIds]
  );
  return rows.map((r) => ({ category: r.name, amount_paise: n(r.v) }));
}

// GET /expenses/summary?property_id=&month=&months=
async function summary(owner, query) {
  const month = monthOf(query.month);
  const count = query.months === undefined || query.months === '' ? 6 : Number(query.months);
  if (!Number.isInteger(count) || count < 1 || count > MAX_TREND) throw propError(400, `months must be a whole number from 1 to ${MAX_TREND}`);
  let prop = null;
  if (query.property_id !== undefined && query.property_id !== '' && query.property_id !== 'all') prop = await heads.findProperty(pool, owner, query.property_id);
  const first = ist.addMonths(`${month}-01`, -(count - 1)).slice(0, 7);
  const totals = await monthlyTotals(owner, prop ? prop.id : null, first, month);
  const trend = [];
  for (let i = 0; i < count; i += 1) {
    const key = ist.addMonths(`${first}-01`, i).slice(0, 7);
    const t = totals.get(key) || { collected: 0, expenses: 0 };
    trend.push({ month: key, collected_paise: t.collected, expenses_paise: t.expenses, net_profit_paise: t.collected - t.expenses });
  }
  const cur = trend[trend.length - 1];
  const active = trend.filter((m) => m.collected_paise > 0 || m.expenses_paise > 0);
  const avg = (k) => (active.length ? Math.round(active.reduce((s, m) => s + m[k], 0) / active.length) : 0);
  const ids = prop ? [prop.id] : (await pool.query('SELECT `id` FROM `property` WHERE `owner_account_id` = ?', [owner]))[0].map((r) => r.id);
  return {
    month,
    scope: prop ? { property_id: prop.public_id, name: prop.name } : 'all',
    total_collected_paise: cur.collected_paise,
    building_expenses_paise: cur.expenses_paise,
    net_property_profit_paise: cur.net_profit_paise,
    by_category: await expenseBreakdown(owner, ids, month),
    trend,
    monthly_average: { collected_paise: avg('collected_paise'), expenses_paise: avg('expenses_paise'), net_profit_paise: avg('net_profit_paise'), months_counted: active.length },
  };
}

module.exports = {
  ensureCategories, listCategories, createCategory, updateCategory,
  listBills, createBill, updateBill,
  listExpenses, createExpense, updateExpense, deleteExpense,
  summary, monthlyTotals, expenseBreakdown, DEFAULT_CATEGORIES,
};
