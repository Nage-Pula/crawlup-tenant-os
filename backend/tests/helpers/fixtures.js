'use strict';

require('./env');

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');
const request = require('supertest');
const app = require('../../src/app');
const appPool = require('../../src/db/pool');
const { jsonTypeCast } = require('../../src/db/typeCast');
const { signToken } = require('../../src/modules/auth/token.service');

// A second pool for fixtures and assertions, separate from the pool the app uses.
const fx = mysql.createPool({
  host:     process.env.DB_HOST || 'localhost',
  port:     Number(process.env.DB_PORT) || 3306,
  user:     process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  timezone: 'Z',
  dateStrings: ['DATE'],
  typeCast: jsonTypeCast,
  connectionLimit: 4,
});

const created = { accounts: [], phones: new Set() };

const http = () => request(app);

async function assertTestDatabase() {
  const [[row]] = await fx.query('SELECT DATABASE() AS name');
  if (!row.name || !/_test$/.test(row.name)) {
    throw new Error(`refusing to run tests against database "${row.name}"`);
  }
}

function randomPhone() {
  const first = String(6 + Math.floor(Math.random() * 4));
  let rest = '';
  for (let i = 0; i < 9; i += 1) rest += Math.floor(Math.random() * 10);
  return first + rest;
}

function hash(password) {
  return bcrypt.hashSync(password, 4);
}

// Inserts an owner account and one user directly with SQL. Never uses the seed files.
async function createAccount({
  name = 'Test Account', phone = randomPhone(), role = 'owner', password = null,
  accountStatus = 'active', userStatus = 'active', userName = 'Test User',
} = {}) {
  await assertTestDatabase();
  const e164 = `+91${phone}`;
  const [acc] = await fx.query(
    "INSERT INTO `owner_account` (`public_id`, `name`, `plan`, `status`) VALUES (UUID(), ?, 'trial', ?)",
    [name, accountStatus]
  );
  created.accounts.push(acc.insertId);
  const user = await addUser(acc.insertId, { phone, role, password, userStatus, userName });
  const [[a]] = await fx.query('SELECT `public_id` FROM `owner_account` WHERE `id` = ?', [acc.insertId]);
  return { accountId: acc.insertId, accountPublicId: a.public_id, name, phone, e164, ...user };
}

async function addUser(accountId, { phone, role = 'owner', password = null, userStatus = 'active', userName = 'Test User' }) {
  const e164 = `+91${phone}`;
  created.phones.add(e164);
  const [u] = await fx.query(
    'INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `password_hash`, `status`) VALUES (UUID(), ?, ?, ?, ?, ?, ?)',
    [accountId, role, userName, e164, password ? hash(password) : null, userStatus]
  );
  const [[row]] = await fx.query('SELECT `public_id` FROM `user` WHERE `id` = ?', [u.insertId]);
  return { userId: u.insertId, userPublicId: row.public_id, role, phone, e164 };
}

// Adds a second account that uses an existing phone, for the multi account flows.
async function createAccountWithPhone(phone, { name, role = 'owner', password = null } = {}) {
  return createAccount({ name, phone, role, password });
}

function tokenFor(acct) {
  return signToken(
    { id: acct.userId, public_id: acct.userPublicId, role: acct.role },
    { id: acct.accountId, public_id: acct.accountPublicId }
  );
}

// A token signed with the test secret and an explicit issue time (seconds since 1970), for the password change checks.
function tokenWithIat(acct, iat) {
  return jwt.sign(
    { sub: acct.userPublicId, apub: acct.accountPublicId, role: acct.role, iat },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

const auth = (token) => ({ Authorization: `Bearer ${token}` });

// The money tables point at each other and at the structure with RESTRICT keys (history is never cascaded away), so closing an
// account means emptying them first, child to parent. This is the only place that does it, and only for test accounts.
const MONEY_TABLES = [
  'import_mapping_pref', 'import_batch', 'opening_entry', 'utility_charge_link', 'utility_bill', 'meter_reading', 'payment_submission', 'pay_link', 'payment_allocation', 'payment_reversal', 'payment', 'tenancy_deposit_deduction', 'unit_monthly_charge_item', 'rent_charge', 'tenancy_rent_change',
  'tenancy_extra', 'tenancy_occupant', 'tenancy', 'tenant', 'receipt_counter',
  'building_expense', 'building_recurring_bill', 'building_expense_category', 'property_charge_head',
];

async function purgeMoney(accountIds) {
  if (accountIds.length === 0) return;
  const marks = accountIds.map(() => '?').join(',');
  for (const table of MONEY_TABLES) {
    await fx.query(`DELETE FROM \`${table}\` WHERE \`owner_account_id\` IN (${marks})`, accountIds);
  }
}

async function cleanup() {
  const accountIds = created.accounts.splice(0);
  const phones = [...created.phones];
  created.phones.clear();
  await purgeMoney(accountIds);
  if (accountIds.length > 0) {
    await fx.query(`DELETE FROM \`owner_account\` WHERE \`id\` IN (${accountIds.map(() => '?').join(',')})`, accountIds);
  }
  if (phones.length > 0) {
    const marks = phones.map(() => '?').join(',');
    await fx.query(`DELETE FROM \`otp_code\` WHERE \`phone\` IN (${marks})`, phones);
    await fx.query(`DELETE FROM \`login_throttle\` WHERE \`phone\` IN (${marks})`, phones);
  }
}

async function closeAll() {
  await cleanup();
  await fx.end();
  await appPool.end();
}

// Builds property, default building, floor, meter group, room and two beds for an account, through the API.
async function buildStructure(acct, label = 'A') {
  const token = tokenFor(acct);
  const h = auth(token);
  const prop = await http().post('/api/v1/properties').set(h).send({ name: `${label} House`, type: 'pg' });
  if (prop.status !== 201) throw new Error(`property create failed ${prop.status}`);
  const propertyId = prop.body.property.public_id;
  const buildingId = prop.body.default_building.public_id;

  const floor = await http().post(`/api/v1/buildings/${buildingId}/floors`).set(h).send({ label: 'Ground', sort_order: 0 });
  const meter = await http().post(`/api/v1/properties/${propertyId}/meter-groups`).set(h).send({ name: `${label} Meter` });
  const floorId = floor.body.floor.public_id;
  const meterGroupId = meter.body.meter_group.public_id;
  const room = await http().post(`/api/v1/floors/${floorId}/rooms`).set(h)
    .send({ name: '101', sharing_type: 'double', capacity: 2, base_rent_paise: 500000, meter_group_id: meterGroupId });
  if (room.status !== 201) throw new Error(`room create failed ${room.status}`);
  return {
    token, propertyId, buildingId, floorId, meterGroupId,
    roomId: room.body.room.public_id,
    bedId: room.body.beds[0].public_id,
  };
}

async function snapshot(table, publicId) {
  const [[row]] = await fx.query(`SELECT * FROM \`${table}\` WHERE \`public_id\` = ?`, [publicId]);
  return JSON.stringify(row || null);
}

async function count(sql, params = []) {
  const [[row]] = await fx.query(sql, params);
  return Number(Object.values(row)[0]);
}

async function otpRow(e164) {
  const [[row]] = await fx.query('SELECT `attempts`, `consumed_at` FROM `otp_code` WHERE `phone` = ? ORDER BY `id` DESC LIMIT 1', [e164]);
  return row || null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  fx, http, appPool, randomPhone, createAccount, addUser, createAccountWithPhone,
  tokenFor, tokenWithIat, auth, cleanup, closeAll, buildStructure, snapshot, count, otpRow, sleep, assertTestDatabase, purgeMoney, MONEY_TABLES,
};
