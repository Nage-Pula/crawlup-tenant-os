'use strict';

// Shared pieces for the auth tests: a WhatsApp stub that counts every message and shows the code that was really sent, a platform admin
// with an authenticator secret, and the platform login (email, password, authenticator code).

const bcrypt = require('bcryptjs');
const totp = require('../../src/modules/platform/totp');
const f = require('./fixtures');

const API = '/api/v1';
const PASSWORD = 'Correct-Horse-9';

// Replaces the WhatsApp configuration and the network for the length of one test.
//   mode 'ok'            Meta accepts every message
//   mode 'undeliverable' Meta says the number is not on WhatsApp (error 131026)
//   mode 'down'          Meta answers 500
// calls is every message that "left": { to, template, code }. Nothing ever reaches the real Graph API.
function stubWhatsApp(mode = 'ok') {
  const config = require('../../src/config/env');
  const realFetch = global.fetch;
  const savedToken = Object.getOwnPropertyDescriptor(config.WHATSAPP, 'accessToken');
  const savedId = Object.getOwnPropertyDescriptor(config.WHATSAPP, 'phoneNumberId');
  const calls = [];
  Object.defineProperty(config.WHATSAPP, 'accessToken', { configurable: true, get: () => 'TEST_META_TOKEN' });
  Object.defineProperty(config.WHATSAPP, 'phoneNumberId', { configurable: true, get: () => '123456789' });
  global.fetch = async (url, init) => {
    if (!String(url).includes('graph.facebook.com')) return realFetch(url, init);
    const body = JSON.parse(init.body);
    calls.push({ to: body.to, template: body.template.name, code: body.template.components[0].parameters[0].text });
    if (mode === 'undeliverable') return { ok: false, status: 400, json: async () => ({ error: { code: 131026, message: 'Message undeliverable' } }) };
    if (mode === 'down') return { ok: false, status: 500, json: async () => ({ error: { code: 1, message: 'boom' } }) };
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.test' }] }) };
  };
  return {
    calls,
    last: () => calls[calls.length - 1],
    restore() {
      global.fetch = realFetch;
      Object.defineProperty(config.WHATSAPP, 'accessToken', savedToken);
      Object.defineProperty(config.WHATSAPP, 'phoneNumberId', savedId);
    },
  };
}

const adminIds = [];

async function makeAdmin(label = 'ak') {
  const email = `${label}-admin-${Date.now()}-${Math.floor(Math.random() * 1e6)}@crawlup.test`;
  const secret = totp.newSecret();
  const [res] = await f.fx.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`, `totp_confirmed_at`) VALUES (UUID(), ?, ?, ?, ?, UTC_TIMESTAMP())', [email, 'Test Admin', bcrypt.hashSync(PASSWORD, 4), totp.seal(secret)]);
  adminIds.push(res.insertId);
  return { id: res.insertId, email, secret, password: PASSWORD, lastStep: null };
}

// The next valid authenticator code of an admin. A code is spent once, so each call uses a newer time step (three fit in one 30 second window).
function nextCode(admin) {
  const step = admin.lastStep === null ? totp.stepNow() - 1 : admin.lastStep + 1;
  admin.lastStep = step;
  return totp.codeAt(admin.secret, step);
}

// Email, password and the authenticator code in one call.
async function adminLogin(admin, over = {}) {
  return f.http().post(`${API}/platform/auth/login`).send({ email: over.email || admin.email, password: over.password || admin.password, code: over.code || nextCode(admin) });
}

async function adminToken(label) {
  const admin = await makeAdmin(label);
  const r = await adminLogin(admin);
  if (r.status !== 200) throw new Error(`admin login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { token: r.body.token, admin };
}

async function cleanAdmins() {
  if (adminIds.length === 0) return;
  const ids = adminIds.splice(0);
  await f.fx.query('DELETE FROM `platform_audit` WHERE `admin_id` IN (?)', [ids]);
  await f.fx.query('DELETE FROM `platform_impersonation` WHERE `admin_id` IN (?)', [ids]);
  await f.fx.query('DELETE FROM `platform_admin` WHERE `id` IN (?)', [ids]);
  await f.fx.query("DELETE FROM `login_throttle` WHERE `phone` LIKE 'adm:%'");
}

// A renter the owner enabled starts "pending" (the sign up is not finished). Tests that are about something else call this to get a
// renter who has finished registration, like every renter that existed before the migration.
async function finishRegistration(tenantOrUserId) {
  await f.fx.query('UPDATE `user` SET `signup_pending` = 0 WHERE `id` = ?', [tenantOrUserId]);
  require('../../src/middleware/authCache').clear();
}

// An owner account that looks like one made with the signup form (an owner_registration row). pending: the phone was never proved.
async function makeRegistration({ business = 'Reg Co', name = 'Ravi Kumar', email = 'ravi@example.com', city = 'Hyderabad', pending = false, app = false, password = PASSWORD } = {}) {
  const acct = await f.createAccount({ name: business, userName: name, password });
  await f.fx.query('INSERT INTO `owner_registration` (`public_id`, `owner_account_id`, `user_id`, `contact_name`, `business_name`, `email`, `city`, `expected_properties`, `terms_accepted_at`) VALUES (UUID(), ?, ?, ?, ?, ?, ?, 2, UTC_TIMESTAMP())', [acct.accountId, acct.userId, name, business, email, city]);
  await f.fx.query('UPDATE `user` SET `signup_pending` = ?, `phone_verified_at` = IF(?, NULL, UTC_TIMESTAMP()) WHERE `id` = ?', [pending ? 1 : 0, pending ? 1 : 0, acct.userId]);
  if (app) {
    const totp = require('../../src/modules/platform/totp');
    const secret = totp.newSecret();
    await f.fx.query('UPDATE `user` SET `totp_secret` = ?, `totp_confirmed_at` = UTC_TIMESTAMP(), `two_factor_method` = ? WHERE `id` = ?', [totp.seal(secret), 'totp', acct.userId]);
    acct.secret = secret;
  }
  return acct;
}

module.exports = { makeRegistration, API, PASSWORD, stubWhatsApp, makeAdmin, nextCode, adminLogin, adminToken, cleanAdmins, finishRegistration };
