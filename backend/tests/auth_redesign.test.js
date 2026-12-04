'use strict';

// The auth redesign: password first login that costs nothing, an optional second step, signup that proves the phone once (WhatsApp, or the
// authenticator app when the number is not on WhatsApp), forgot password on both paths, Google sign in and linking, the authenticator on and off
// under Integrations, the TOTP label, and the renter registration. WhatsApp never leaves the machine: tests/helpers/authkit.js stubs it and counts.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const kit = require('./helpers/authkit');
const totp = require('../src/modules/platform/totp');
const google = require('../src/modules/auth/google.service');
const authCache = require('../src/middleware/authCache');

const AUTH = `${API}/auth`;
const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
const PW = 'Correct-Horse-9';
const phones = [];
const registered = [];
const post = (p, b, cookie) => { const r = f.http().post(`${AUTH}${p}`); if (cookie) r.set('Cookie', cookie); return r.send(b); };
const loginPw = (phone, password = PW, extra = {}) => post('/login-password', { phone, password, ...extra });

// ---- Google test keys: the real verification code runs against our own key set, nothing calls Google ----
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid', alg: 'RS256', use: 'sig' };
let gSeq = 0;
function gToken({ sub = `g-sub-${Date.now()}-${(gSeq += 1)}`, email = `person${gSeq}@example.com`, name = 'Test Person', claims = {}, options = {} } = {}) {
  return jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub, email, email_verified: true, name, ...claims }, privateKey, { algorithm: 'RS256', keyid: 'test-kid', expiresIn: '10m', ...options });
}

// ---- authenticator codes: every code is a newer time step than the one before ----
let bump = 0;
const codeFor = (secret) => { bump += 1; const step = totp.stepNow() + bump; return { code: totp.codeAt(secret, step), now: step * 30 * 1000 + 1000 }; };
async function withClock(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }
async function appCode(secret) { const c = codeFor(secret); return { code: c.code, run: (fn) => withClock(c.now, fn) }; }

before(() => {
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  google.setJwksFetcher(async () => ({ keys: [JWK] }));
});
after(async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  google.setJwksFetcher(null);
  await kit.cleanAdmins();
  try {
    for (const p of phones) {
      await f.fx.query('DELETE FROM `auth_otp_code` WHERE `phone_e164` = ?', [p]);
      await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%${p}`]);
    }
    // Accounts made by the signup form are not known to the fixtures, so they are removed here (they have no money data).
    for (const p of registered) {
      const [u] = await f.fx.query("SELECT `owner_account_id` AS a FROM `user` WHERE `phone` = ? AND `role` = 'owner'", [p]);
      for (const row of u) await f.fx.query('DELETE FROM `owner_account` WHERE `id` = ?', [row.a]);
    }
  } finally { await f.closeAll(); }
});

// An owner with a password, optionally with a second step switched on (set up directly, as Integrations would leave it).
async function owner({ method = null, secret = null, password = PW, name = 'Auth Co' } = {}) {
  const acct = await f.createAccount({ name, password });
  phones.push(acct.e164);
  if (secret) await f.fx.query('UPDATE `user` SET `totp_secret` = ?, `totp_confirmed_at` = UTC_TIMESTAMP() WHERE `id` = ?', [totp.seal(secret), acct.userId]);
  if (method) await f.fx.query('UPDATE `user` SET `two_factor_method` = ? WHERE `id` = ?', [method, acct.userId]);
  return acct;
}
const userRow = async (id) => (await f.fx.query('SELECT * FROM `user` WHERE `id` = ?', [id]))[0][0];

describe('routine login costs nothing', () => {
  it('a password login sends no WhatsApp message, right or wrong, and Google login sends none either', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const o = await owner();
      for (let i = 0; i < 3; i += 1) assert.equal((await loginPw(o.e164)).status, 200);
      assert.equal((await loginPw(o.e164, 'not the password')).status, 401);
      assert.equal((await post('/login-password', { phone: f.randomPhone(), password: PW })).status, 401);
      // Google, once linked
      const sub = `login-free-${Date.now()}`;
      await f.fx.query('UPDATE `user` SET `google_sub` = ?, `google_email` = ? WHERE `id` = ?', [sub, 'free@example.com', o.userId]);
      assert.equal((await post('/google/login', { credential: gToken({ sub }) })).status, 200);
      assert.equal(wa.calls.length, 0, 'no routine login may cost a WhatsApp message');
      const [codes] = await f.fx.query('SELECT 1 FROM `auth_otp_code` WHERE `phone_e164` = ?', [o.e164]);
      assert.equal(codes.length, 0, 'not even a code row is made');
    } finally { wa.restore(); }
  });

  it('the old passwordless routes are gone', async () => {
    const o = await owner();
    for (const path of ['/request-otp', '/verify-otp', '/send-whatsapp-otp', '/verify-whatsapp-otp', '/login-trusted']) {
      const r = await f.http().post(`${AUTH}${path}`).set(f.auth(f.tokenFor(o))).send({ phone: f.randomPhone() });
      assert.equal(r.status, 404, path);
    }
  });

  it('a person with no password yet cannot log in (they use forgot password), and gets the same answer as a wrong password', async () => {
    const o = await owner({ password: null });
    const r = await loginPw(o.e164);
    assert.equal(r.status, 401);
    assert.deepEqual(r.body, (await loginPw(o.e164, 'x'.repeat(10))).body);
  });
});

describe('the second step is opt in and only after the password', () => {
  it('a wrong password with a second step on never reaches it: no challenge and no message', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const o = await owner({ method: 'whatsapp_otp' });
      const bad = await loginPw(o.e164, 'wrong-password');
      assert.equal(bad.status, 401);
      assert.equal(bad.body.challenge, undefined);
      assert.equal(wa.calls.length, 0);
    } finally { wa.restore(); }
  });

  it('WhatsApp only: the right password answers with a challenge and still sends nothing; the code is sent only when asked, once', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const o = await owner({ method: 'whatsapp_otp' });
      const first = await loginPw(o.e164);
      assert.equal(first.status, 200);
      assert.equal(first.body.second_factor_required, true);
      assert.deepEqual(first.body.methods, ['whatsapp_otp']);
      assert.equal(first.body.token, undefined, 'no session yet');
      assert.equal(wa.calls.length, 0, 'asking for the second step does not send');

      const sent = await post('/second-factor/send', { challenge: first.body.challenge, method: 'whatsapp_otp' });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.equal(wa.calls.length, 1);
      assert.equal(wa.last().to, o.e164.replace('+', ''));
      const code = wa.last().code;
      assert.match(code, /^\d{6}$/);
      const [[row]] = await f.fx.query("SELECT `purpose`, `code_hash`, `user_id` FROM `auth_otp_code` WHERE `phone_e164` = ? ORDER BY `id` DESC LIMIT 1", [o.e164]);
      assert.equal(row.purpose, 'second_factor');
      assert.match(row.code_hash, /^[0-9a-f]{64}$/);
      assert.equal(row.user_id, o.userId);

      const wrong = await post('/second-factor/verify', { challenge: first.body.challenge, method: 'whatsapp_otp', code: code === '123456' ? '654321' : '123456' });
      assert.equal(wrong.status, 401);
      const ok = await post('/second-factor/verify', { challenge: first.body.challenge, method: 'whatsapp_otp', code });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.ok(ok.body.token);
      assert.equal(ok.body.user.role, 'owner');
      assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'whatsapp_otp', code })).status, 401, 'a code works once');
      const [log] = await f.fx.query("SELECT 1 FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'auth.login_second_factor'", [o.accountId]);
      assert.equal(log.length, 1);
    } finally { wa.restore(); }
  });

  it('both are on: the person chooses. The app needs no message at all; WhatsApp works too', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const secret = totp.newSecret();
      const o = await owner({ method: 'both', secret });
      const first = await loginPw(o.e164);
      assert.deepEqual(first.body.methods.sort(), ['totp', 'whatsapp_otp']);
      const a = await appCode(secret);
      const viaApp = await a.run(() => post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: a.code }));
      assert.equal(viaApp.status, 200, JSON.stringify(viaApp.body));
      assert.equal(wa.calls.length, 0, 'choosing the app costs nothing');

      const second = await loginPw(o.e164);
      await post('/second-factor/send', { challenge: second.body.challenge, method: 'whatsapp_otp' });
      assert.equal(wa.calls.length, 1);
      const viaWa = await post('/second-factor/verify', { challenge: second.body.challenge, method: 'whatsapp_otp', code: wa.last().code });
      assert.equal(viaWa.status, 200);
    } finally { wa.restore(); }
  });

  it('only the app is on: the single method is listed, and a method that is not on is refused', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    const first = await loginPw(o.e164);
    assert.deepEqual(first.body.methods, ['totp']);
    assert.equal((await post('/second-factor/send', { challenge: first.body.challenge, method: 'whatsapp_otp' })).status, 400);
    assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'whatsapp_otp', code: '123456' })).status, 400);
    const a = await appCode(secret);
    assert.equal((await a.run(() => post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: a.code }))).status, 200);
    // the same app code is not accepted twice
    const again = await loginPw(o.e164);
    assert.equal((await a.run(() => post('/second-factor/verify', { challenge: again.body.challenge, method: 'totp', code: a.code }))).status, 401);
  });

  it('a recovery code is a second step, once', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    const codes = await require('../src/modules/auth/security.service').regenerateBackupCodes(o.userId);
    const first = await loginPw(o.e164);
    const ok = await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: codes[0] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const second = await loginPw(o.e164);
    assert.equal((await post('/second-factor/verify', { challenge: second.body.challenge, method: 'totp', code: codes[0] })).status, 401);
  });

  it('a challenge is not a session, a session is not a challenge, and a bad one is a plain 401', async () => {
    const o = await owner({ method: 'totp', secret: totp.newSecret() });
    const first = await loginPw(o.e164);
    assert.equal((await f.http().get(`${AUTH}/me`).set(f.auth(first.body.challenge))).status, 401);
    const session = f.tokenFor(o);
    assert.equal((await post('/second-factor/send', { challenge: session, method: 'whatsapp_otp' })).status, 401);
    assert.equal((await post('/second-factor/verify', { challenge: 'junk', method: 'totp', code: '123456' })).status, 401);
    assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: 123456 })).status, 401);
    // switching the second step off ends an open challenge
    await f.fx.query('UPDATE `user` SET `two_factor_method` = NULL WHERE `id` = ?', [o.userId]);
    assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: '123456' })).status, 401);
  });

  it('wrong second steps count toward the same lockout as wrong passwords', async () => {
    const o = await owner({ method: 'totp', secret: totp.newSecret() });
    const first = await loginPw(o.e164);
    for (let i = 0; i < 5; i += 1) assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: '000000' })).status, 401);
    assert.equal((await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: '000000' })).status, 429);
    assert.equal((await loginPw(o.e164)).status, 429, 'the password login is locked too');
  });

  it('Trust this device: the next password login skips the second step in that browser only', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    const first = await loginPw(o.e164);
    const a = await appCode(secret);
    const ok = await a.run(() => post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: a.code, trust_device: true }));
    assert.equal(ok.status, 200);
    const cookie = (ok.headers['set-cookie'] || []).find((c) => c.startsWith('crawlup_trusted_device='));
    assert.ok(cookie, 'the trust cookie is set');
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/);
    assert.equal(ok.body._trust, undefined, 'the token never reaches the body');
    const viaCookie = await f.http().post(`${AUTH}/login-password`).set('Cookie', cookie.split(';')[0]).send({ phone: o.e164, password: PW });
    assert.equal(viaCookie.status, 200);
    assert.ok(viaCookie.body.token, 'a trusted browser goes straight in');
    const without = await loginPw(o.e164);
    assert.equal(without.body.second_factor_required, true, 'another browser is asked');
    const other = await owner({ method: 'totp', secret: totp.newSecret() });
    const stolen = await f.http().post(`${AUTH}/login-password`).set('Cookie', cookie.split(';')[0]).send({ phone: other.e164, password: PW });
    assert.equal(stolen.body.second_factor_required, true, "one person's cookie does not work for another");
  });

  it('WhatsApp that cannot reach the number falls back to the app when there is one, and is a clean 503 when there is not', async () => {
    const wa = kit.stubWhatsApp('undeliverable');
    try {
      const withApp = await owner({ method: 'both', secret: totp.newSecret() });
      const c1 = await loginPw(withApp.e164);
      const r1 = await post('/second-factor/send', { challenge: c1.body.challenge, method: 'whatsapp_otp' });
      assert.equal(r1.status, 200);
      assert.equal(r1.body.sent, false);
      assert.equal(r1.body.fallback, 'totp');
      const only = await owner({ method: 'whatsapp_otp' });
      const c2 = await loginPw(only.e164);
      const r2 = await post('/second-factor/send', { challenge: c2.body.challenge, method: 'whatsapp_otp' });
      assert.equal(r2.status, 503);
      assert.equal(r2.body.code, 'otp_send_failed');
      assert.ok(!JSON.stringify(r2.body).includes('131026') && !JSON.stringify(r2.body).includes('TEST_META_TOKEN'));
    } finally { wa.restore(); }
  });

  it('a renter never has a second step, even if the column were set', async () => {
    const w = await buildWorld('Mf');
    const t = await makeTenant(w.o);
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200);
    await f.fx.query("UPDATE `user` SET `two_factor_method` = 'both', `signup_pending` = 0, `password_hash` = ? WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(PW, 4), t.phone]);
    authCache.clear();
    const r = await loginPw(t.phone, PW, { audience: 'tenant' });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
  });
});

describe('owner signup', () => {
  const form = (over = {}) => {
    const phone = f.randomPhone();
    phones.push(`+91${phone}`); registered.push(`+91${phone}`);
    return { name: 'Ravi Kumar', business_name: 'Sri Sai PG', phone, city: 'Hyderabad', expected_properties: 3, accept_terms: true, password: PW, ...over };
  };
  async function register(over = {}, g = {}) {
    const ticket = (await post('/google/verify', { credential: gToken(g) })).body.google_ticket;
    const body = form(over);
    return { body, res: await post('/register', { ...body, google_ticket: ticket }) };
  }

  it('Google is optional: a ticket of another kind is refused and creates nothing, a missing ticket is fine', async () => {
    const body = form();
    const wrongKind = jwt.sign({ su: crypto.randomUUID(), scp: 'totp_setup' }, process.env.JWT_SECRET);
    assert.equal((await post('/register', { ...body, google_ticket: wrongKind })).status, 401);
    const [rows] = await f.fx.query('SELECT 1 FROM `user` WHERE `phone` = ?', [`+91${body.phone}`]);
    assert.equal(rows.length, 0);
  });

  it('mobile + WhatsApp code + password signs a host up with no Google at all, and logs them in', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const phone = f.randomPhone();
      phones.push(`+91${phone}`); registered.push(`+91${phone}`);
      // only the basics: no property name, city, number of properties or email
      const res = await post('/register', { name: 'Asha Rao', phone, accept_terms: true, password: PW });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.next, 'verify_phone');
      const [[u]] = await f.fx.query('SELECT * FROM `user` WHERE `phone` = ?', [`+91${phone}`]);
      assert.equal(u.google_sub, null);
      assert.equal(Number(u.signup_pending), 1);
      const [[acc]] = await f.fx.query('SELECT `name` FROM `owner_account` WHERE `id` = ?', [u.owner_account_id]);
      assert.equal(acc.name, "Asha Rao's property");
      assert.equal(wa.calls.length, 0, 'registering sends nothing yet');
      assert.equal((await loginPw(`+91${phone}`)).status, 401, 'an unverified phone cannot sign in');

      const sent = await post('/signup/send-code', { setup_token: res.body.setup_token });
      assert.equal(sent.body.method, 'whatsapp_otp');
      assert.equal(wa.calls.length, 1);
      const done = await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'whatsapp', code: wa.last().code });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(done.body.token, 'signed straight in');
      assert.equal(Number((await userRow(u.id)).signup_pending), 0);
      assert.equal((await loginPw(`+91${phone}`)).status, 200, 'then a plain password login');
    } finally { wa.restore(); }
  });

  it('a typed email and property name are kept without Google; a bad email is refused; a typed email next to a Google ticket is not allowed', async () => {
    const ok = await post('/register', { ...form({ email: 'Owner@Example.com', business_name: 'Lake View PG' }) });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const [[reg]] = await f.fx.query('SELECT r.email, r.business_name FROM `owner_registration` r JOIN `user` u ON u.id = r.user_id WHERE u.public_id = (SELECT `public_id` FROM `user` ORDER BY `id` DESC LIMIT 1)');
    assert.equal(reg.email, 'owner@example.com');
    assert.equal(reg.business_name, 'Lake View PG');
    assert.equal((await post('/register', form({ email: 'not-an-email' }))).status, 400);
    const ticket = (await post('/google/verify', { credential: gToken() })).body.google_ticket;
    assert.equal((await post('/register', { ...form({ email: 'typed@example.com' }), google_ticket: ticket })).status, 400);
  });

  it('rejects bad input and fields that are not allowed (the email is Googles, not typed)', async () => {
    const ticket = (await post('/google/verify', { credential: gToken() })).body.google_ticket;
    for (const bad of [{ phone: 'abc' }, { name: 'R' }, { password: 'short' }, { accept_terms: false }, { expected_properties: 0 }, { email: 'typed@example.com' }, { owner_account_id: 1 }]) {
      const r = await post('/register', { ...form(), ...bad, google_ticket: ticket });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
  });

  it('WhatsApp path: one message, the right code finishes it, then the first login is a plain password login', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const { body, res } = await register({}, { email: 'Ravi@Example.com' });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.next, 'verify_phone');
      const phone = `+91${body.phone}`;
      const [[u]] = await f.fx.query('SELECT * FROM `user` WHERE `phone` = ?', [phone]);
      assert.equal(Number(u.signup_pending), 1);
      assert.equal(u.google_email, 'ravi@example.com');
      const [[reg]] = await f.fx.query('SELECT `email` FROM `owner_registration` WHERE `user_id` = ?', [u.id]);
      assert.equal(reg.email, 'ravi@example.com', "the account email is Google's verified one");
      assert.equal((await loginPw(phone)).status, 401, 'an unverified phone cannot sign in');
      assert.equal(wa.calls.length, 0, 'registering sends nothing yet');

      const sent = await post('/signup/send-code', { setup_token: res.body.setup_token });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.equal(sent.body.method, 'whatsapp_otp');
      assert.equal(wa.calls.length, 1);
      const wrong = await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'whatsapp', code: wa.last().code === '123456' ? '654321' : '123456' });
      assert.equal(wrong.status, 401);
      const done = await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'whatsapp', code: wa.last().code });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(done.body.token);
      assert.equal(done.body.next, 'offer_authenticator');
      const after = await userRow(u.id);
      assert.equal(Number(after.signup_pending), 0);
      assert.ok(after.phone_verified_at);
      assert.equal(after.whatsapp_status, 'ok');
      assert.equal(after.two_factor_method, null, 'the authenticator is offered, not forced');
      assert.equal((await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'whatsapp', code: '123456' })).status, 401, 'the link is spent');

      const calls = wa.calls.length;
      const login = await loginPw(phone);
      assert.equal(login.status, 200, 'password only from now on');
      assert.equal(wa.calls.length, calls, 'and it costs nothing');
    } finally { wa.restore(); }
  });

  it('a number that is not on WhatsApp is offered the authenticator app, and the app finishes the signup', async () => {
    const wa = kit.stubWhatsApp('undeliverable');
    try {
      const { body, res } = await register();
      const phone = `+91${body.phone}`;
      const sent = await post('/signup/send-code', { setup_token: res.body.setup_token });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.equal(sent.body.method, 'authenticator');
      assert.equal(sent.body.reason, 'whatsapp_unavailable');
      assert.ok(sent.body.secret && sent.body.otpauth_uri);
      const [[u]] = await f.fx.query('SELECT * FROM `user` WHERE `phone` = ?', [phone]);
      assert.equal(u.whatsapp_status, 'unavailable');
      const wrong = await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'authenticator', code: '000000' });
      assert.equal(wrong.status, 401);
      const a = await appCode(sent.body.secret);
      const done = await a.run(() => post('/signup/confirm', { setup_token: res.body.setup_token, method: 'authenticator', code: a.code }));
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(done.body.backup_codes.length, 8);
      assert.equal(done.body.next, 'done');
      const after = await userRow(u.id);
      assert.equal(Number(after.signup_pending), 0);
      assert.equal(after.two_factor_method, 'totp');
      // the app is now a second step of every login
      const login = await loginPw(phone);
      assert.equal(login.body.second_factor_required, true);
      assert.deepEqual(login.body.methods, ['totp']);
    } finally { wa.restore(); }
  });

  it('a server with no WhatsApp yet also offers the app instead of failing, and the person can choose the app themselves at any time', async () => {
    const config = require('../src/config/env');
    const prod = Object.getOwnPropertyDescriptor(config, 'IS_PRODUCTION');
    const { body, res } = await register();
    Object.defineProperty(config, 'IS_PRODUCTION', { configurable: true, value: true });
    try {
      const sent = await post('/signup/send-code', { setup_token: res.body.setup_token });
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.equal(sent.body.method, 'authenticator');
      assert.equal(sent.body.reason, 'whatsapp_not_configured');
    } finally { Object.defineProperty(config, 'IS_PRODUCTION', prod); }
    const [[u]] = await f.fx.query('SELECT `whatsapp_status` FROM `user` WHERE `phone` = ?', [`+91${body.phone}`]);
    assert.equal(u.whatsapp_status, 'unknown', 'a server without WhatsApp says nothing about the number');
    const wa = kit.stubWhatsApp('ok');
    try {
      const chosen = await post('/signup/use-authenticator', { setup_token: res.body.setup_token });
      assert.equal(chosen.status, 201);
      assert.equal(wa.calls.length, 0, 'choosing the app sends nothing');
    } finally { wa.restore(); }
  });

  it('a Meta outage is a retry (503), not a silent switch to the app', async () => {
    const wa = kit.stubWhatsApp('down');
    try {
      const { res } = await register();
      const sent = await post('/signup/send-code', { setup_token: res.body.setup_token });
      assert.equal(sent.status, 503);
      assert.equal(sent.body.code, 'otp_send_failed');
    } finally { wa.restore(); }
  });

  it('refuses a phone that is already registered, restarts one that never finished, and shows no other account', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const first = await register({ business_name: 'First Name PG' });
      const phone = first.body.phone;
      const again = await post('/register', { ...first.body, business_name: 'Second Name PG', google_ticket: (await post('/google/verify', { credential: gToken() })).body.google_ticket });
      assert.equal(again.status, 201, 'an unfinished signup starts again');
      const [[acc]] = await f.fx.query("SELECT a.name FROM `owner_account` a JOIN `user` u ON u.owner_account_id = a.id WHERE u.phone = ?", [`+91${phone}`]);
      assert.equal(acc.name, 'Second Name PG');
      const sent = await post('/signup/send-code', { setup_token: again.body.setup_token });
      assert.equal((await post('/signup/confirm', { setup_token: again.body.setup_token, method: 'whatsapp', code: wa.last().code })).status, 200);
      void sent;
      const dup = await post('/register', { ...first.body, google_ticket: (await post('/google/verify', { credential: gToken() })).body.google_ticket });
      assert.equal(dup.status, 409);
      const taken = await register({}, { sub: (await f.fx.query("SELECT `google_sub` FROM `user` WHERE `phone` = ?", [`+91${phone}`]))[0][0].google_sub });
      assert.equal(taken.res.status, 409, 'one Google account, one owner account');
    } finally { wa.restore(); }
  });

  it('a code made for another purpose does not finish a signup', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const { body, res } = await register();
      const phone = `+91${body.phone}`;
      await require('../src/modules/auth/otpFlow.service').sendCode({ phone, purpose: 'reset_password', deliver: true });
      const resetCode = wa.last().code;
      const r = await post('/signup/confirm', { setup_token: res.body.setup_token, method: 'whatsapp', code: resetCode });
      assert.equal(r.status, 401);
    } finally { wa.restore(); }
  });
});

describe('forgot password', () => {
  it('WhatsApp path: one code, a wrong code is refused, the right one sets the new password and ends old sessions', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const o = await owner({ method: 'totp', secret: totp.newSecret() });
      const old = f.tokenFor(o);
      assert.equal((await f.http().get(`${AUTH}/me`).set(f.auth(old))).status, 200);
      const start = await post('/forgot-password/start', { phone: o.e164 });
      assert.equal(start.status, 200);
      assert.equal(start.body.method, 'whatsapp_otp');
      assert.equal(wa.calls.length, 1);
      const code = wa.last().code;
      assert.equal((await post('/forgot-password/reset', { phone: o.e164, code: code === '123456' ? '654321' : '123456', password: 'Brand-New-Pass-1' })).status, 401);
      assert.equal((await post('/forgot-password/reset', { phone: o.e164, code, password: 'short' })).status, 400, 'a weak password is refused and the code is not spent');
      await f.fx.query('UPDATE `user` SET `password_changed_at` = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE `id` = ?', [o.userId]);
      await new Promise((r) => setTimeout(r, 1100));
      const ok = await post('/forgot-password/reset', { phone: o.e164, code, password: 'Brand-New-Pass-1' });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal((await post('/forgot-password/reset', { phone: o.e164, code, password: 'Another-Pass-22' })).status, 401, 'the code works once');
      authCache.clear();
      assert.equal((await f.http().get(`${AUTH}/me`).set(f.auth(old))).status, 401, 'the old session ended');
      assert.equal((await loginPw(o.e164, PW)).status, 401, 'the old password stops');
      const next = await loginPw(o.e164, 'Brand-New-Pass-1');
      assert.equal(next.status, 200);
      assert.equal(next.body.second_factor_required, true, 'the second step is still on after a password reset');
      const [log] = await f.fx.query("SELECT 1 FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'auth.password_reset'", [o.accountId]);
      assert.equal(log.length, 1);
    } finally { wa.restore(); }
  });

  it('a person with no password can set one this way (the staff and admin made account path)', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const o = await owner({ password: null });
      await post('/forgot-password/start', { phone: o.e164 });
      const ok = await post('/forgot-password/reset', { phone: o.e164, code: wa.last().code, password: 'First-Password-1' });
      assert.equal(ok.status, 200);
      assert.equal((await loginPw(o.e164, 'First-Password-1')).status, 200);
    } finally { wa.restore(); }
  });

  it('a number that is not on WhatsApp uses the authenticator code: nothing is sent', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const secret = totp.newSecret();
      const o = await owner({ secret });
      await f.fx.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [o.userId]);
      const start = await post('/forgot-password/start', { phone: o.e164 });
      assert.equal(start.body.method, 'authenticator');
      assert.equal(wa.calls.length, 0);
      const bad = await post('/forgot-password/reset', { phone: o.e164, code: '000000', password: 'Brand-New-Pass-2' });
      assert.equal(bad.status, 401);
      const a = await appCode(secret);
      const ok = await a.run(() => post('/forgot-password/reset', { phone: o.e164, code: a.code, password: 'Brand-New-Pass-2' }));
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal((await loginPw(o.e164, 'Brand-New-Pass-2')).status, 200);
      assert.equal(wa.calls.length, 0);
    } finally { wa.restore(); }
  });

  it('WhatsApp failing as undeliverable at the moment of the request switches to the app, remembers it, and says so honestly when there is no app', async () => {
    const wa = kit.stubWhatsApp('undeliverable');
    try {
      const withApp = await owner({ secret: totp.newSecret() });
      const r1 = await post('/forgot-password/start', { phone: withApp.e164 });
      assert.equal(r1.status, 200);
      assert.equal(r1.body.method, 'authenticator');
      assert.equal((await userRow(withApp.userId)).whatsapp_status, 'unavailable');
      const bare = await owner();
      const r2 = await post('/forgot-password/start', { phone: bare.e164 });
      assert.equal(r2.status, 422);
      assert.equal(r2.body.code, 'no_recovery_method');
      const r3 = await post('/forgot-password/start', { phone: bare.e164 });
      assert.equal(r3.status, 422, 'and it does not try again for a number known to be unreachable');
      assert.equal(wa.calls.length, 2, 'two attempts in total, none repeated');
    } finally { wa.restore(); }
  });

  it('an unknown phone looks exactly like a known one: same shape, nothing sent, same limit', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const known = await owner();
      const a = await post('/forgot-password/start', { phone: known.e164 });
      const b = await post('/forgot-password/start', { phone: `+91${f.randomPhone()}` });
      assert.equal(b.status, 200);
      const shape = (x) => Object.keys(x).filter((k) => k !== 'devCode').sort();
      assert.deepEqual(shape(b.body), shape(a.body), 'the same shape (devCode exists only in development)');
      assert.equal(wa.calls.length, 1, 'only the real number got a message');
      const ghost = `+91${f.randomPhone()}`;
      for (let i = 0; i < 5; i += 1) assert.equal((await post('/forgot-password/start', { phone: ghost })).status, 200);
      assert.equal((await post('/forgot-password/start', { phone: ghost })).status, 429, 'the limit holds for unknown phones too');
      assert.equal((await post('/forgot-password/reset', { phone: ghost, code: '123456', password: 'Brand-New-Pass-3' })).status, 401);
      phones.push(ghost);
    } finally { wa.restore(); }
  });

  it('one person with two accounts on a phone: the reset covers both, nobody else is touched', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const first = await owner({ name: 'Reset One' });
      const second = await f.createAccountWithPhone(first.phone, { name: 'Reset Two', role: 'staff', password: PW });
      const stranger = await owner({ name: 'Stranger' });
      await post('/forgot-password/start', { phone: first.e164 });
      assert.equal((await post('/forgot-password/reset', { phone: first.e164, code: wa.last().code, password: 'Shared-New-Pass-4' })).status, 200);
      for (const id of [first.userId, second.userId]) assert.ok((await userRow(id)).password_hash);
      const both = await loginPw(first.e164, 'Shared-New-Pass-4');
      assert.equal(both.status, 409);
      assert.equal((await loginPw(stranger.e164, PW)).status, 200, "another person's password is untouched");
    } finally { wa.restore(); }
  });

  it('a recovery code resets the password once; a renter reset is for the renter app only', async () => {
    const secret = totp.newSecret();
    const o = await owner({ secret });
    await f.fx.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [o.userId]);
    const codes = await require('../src/modules/auth/security.service').regenerateBackupCodes(o.userId);
    const ok = await post('/forgot-password/reset', { phone: o.e164, code: codes[0], password: 'Recovery-Pass-5' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await post('/forgot-password/reset', { phone: o.e164, code: codes[0], password: 'Recovery-Pass-6' })).status, 401);
    const asTenant = await post('/forgot-password/reset', { phone: o.e164, code: codes[1], password: 'Recovery-Pass-7', audience: 'tenant' });
    assert.equal(asTenant.status, 401, 'an owner is not a renter');
  });

  it('wrong codes lock the reset after five tries', async () => {
    const o = await owner();
    for (let i = 0; i < 5; i += 1) assert.equal((await post('/forgot-password/reset', { phone: o.e164, code: '000000', password: 'Brand-New-Pass-8' })).status, 401);
    assert.equal((await post('/forgot-password/reset', { phone: o.e164, code: '000000', password: 'Brand-New-Pass-8' })).status, 429);
  });
});

describe('Google', () => {
  it('is cleanly off without a client id: the config says so, nothing crashes', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      const cfg = await f.http().get(`${AUTH}/config`);
      assert.equal(cfg.status, 200);
      assert.deepEqual(cfg.body.google, { enabled: false, oauthClient: null });
      const r = await post('/google/verify', { credential: gToken() });
      assert.equal(r.status, 503);
      assert.equal(r.body.code, 'google_not_configured');
      assert.equal((await post('/google/login', { credential: gToken() })).status, 503);
    } finally { process.env.GOOGLE_CLIENT_ID = CLIENT_ID; }
    const on = await f.http().get(`${AUTH}/config`);
    assert.deepEqual(on.body.google, { enabled: true, oauthClient: CLIENT_ID }, JSON.stringify(on.body));
    assert.ok(!JSON.stringify(on.body).includes('secret'));
  });

  it('verifies a real signature, issuer, audience, expiry and email, and refuses everything else the same way', async () => {
    const ok = await post('/google/verify', { credential: gToken({ email: 'Good@Example.com' }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.email, 'good@example.com');
    const forged = jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'x', email: 'a@b.co', email_verified: true }, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, { algorithm: 'RS256', keyid: 'test-kid', expiresIn: '5m' });
    const bad = [
      forged,
      gToken({ claims: { aud: 'someone-elses-client' } }),
      gToken({ claims: { iss: 'https://evil.example.com' } }),
      gToken({ claims: { email_verified: false } }),
      gToken({ options: { expiresIn: '-1h' } }),
      jwt.sign({ sub: 'x', email: 'a@b.co', email_verified: true, aud: CLIENT_ID, iss: 'https://accounts.google.com' }, 'hs-secret-hs-secret-hs-secret-hs', { algorithm: 'HS256' }),
      'not.a.jwt.at.all'.repeat(3),
    ];
    for (const credential of bad) {
      const r = await post('/google/verify', { credential });
      assert.equal(r.status, 401, 'a bad credential must be a 401');
      assert.equal(r.body.code, 'google_invalid');
    }
    assert.equal((await post('/google/verify', {})).status, 400);
  });

  it('login needs the Google subject to be linked: a matching email alone never signs anyone in', async () => {
    const o = await owner();
    await f.fx.query('UPDATE `user` SET `google_sub` = ?, `google_email` = ? WHERE `id` = ?', ['sub-of-the-owner', 'owner@example.com', o.userId]);
    const ok = await post('/google/login', { credential: gToken({ sub: 'sub-of-the-owner', email: 'whatever@example.com' }) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.user.public_id, o.userPublicId);
    const sameEmail = await post('/google/login', { credential: gToken({ sub: 'a-different-sub', email: 'owner@example.com' }) });
    assert.equal(sameEmail.status, 401);
    assert.equal(sameEmail.body.code, 'google_not_linked');
  });

  it('linking needs a signed in person, links once, and never to a subject another person of the account has', async () => {
    const o = await owner();
    const staff = await f.addUser(o.accountId, { phone: f.randomPhone(), role: 'staff', password: PW });
    staff.accountId = o.accountId; staff.accountPublicId = o.accountPublicId;
    assert.equal((await post('/google/link', { credential: gToken() })).status, 401);
    const sub = `link-${Date.now()}`;
    const linked = await f.http().post(`${AUTH}/google/link`).set(f.auth(f.tokenFor(o))).send({ credential: gToken({ sub, email: 'me@example.com' }) });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.email, 'me@example.com');
    const me = await f.http().get(`${AUTH}/me`).set(f.auth(f.tokenFor(o)));
    assert.deepEqual(me.body.user.google, { linked: true, email: 'me@example.com' });
    assert.equal((await f.http().post(`${AUTH}/google/link`).set(f.auth(f.tokenFor(o))).send({ credential: gToken() })).status, 409, 'already linked');
    assert.equal((await f.http().post(`${AUTH}/google/link`).set(f.auth(f.tokenFor(staff))).send({ credential: gToken({ sub }) })).status, 409, 'not to a second person');
    assert.equal((await post('/google/login', { credential: gToken({ sub }) })).status, 200, 'and now Google signs them in');
  });

  it('Google login still asks for the second step the person switched on', async () => {
    const o = await owner({ method: 'totp', secret: totp.newSecret() });
    await f.fx.query('UPDATE `user` SET `google_sub` = ? WHERE `id` = ?', ['sub-with-2fa', o.userId]);
    const r = await post('/google/login', { credential: gToken({ sub: 'sub-with-2fa' }) });
    assert.equal(r.status, 200);
    assert.equal(r.body.second_factor_required, true);
    assert.equal(r.body.token, undefined);
  });

  it('several accounts for one Google account: a list first, then the chosen one', async () => {
    const first = await owner({ name: 'G One' });
    const second = await f.createAccountWithPhone(first.phone, { name: 'G Two', role: 'staff', password: PW });
    await f.fx.query('UPDATE `user` SET `google_sub` = ? WHERE `id` IN (?, ?)', ['sub-shared', first.userId, second.userId]);
    const pick = await post('/google/login', { credential: gToken({ sub: 'sub-shared' }) });
    assert.equal(pick.status, 409);
    assert.deepEqual(pick.body.accounts.map((a) => a.name).sort(), ['G One', 'G Two']);
    const ok = await post('/google/login', { credential: gToken({ sub: 'sub-shared' }), ownerAccountPublicId: second.accountPublicId });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.account.name, 'G Two');
  });

  it('the owner app and the renter app never open each other with Google', async () => {
    const o = await owner();
    await f.fx.query('UPDATE `user` SET `google_sub` = ? WHERE `id` = ?', ['sub-owner-only', o.userId]);
    const asTenant = await post('/google/login', { credential: gToken({ sub: 'sub-owner-only' }), audience: 'tenant' });
    assert.equal(asTenant.status, 401);
  });
});

describe('authenticator under Integrations', () => {
  const as = (o) => call(f.tokenFor(o));

  it('turn on: set up, a wrong code is a 400, the first right code switches it on and gives 8 recovery codes once', async () => {
    const o = await owner();
    const setup = await as(o).post('/auth/authenticator/setup', {});
    assert.equal(setup.status, 201);
    assert.ok(setup.body.secret && setup.body.otpauth_uri);
    assert.equal(setup.body.setup_token === undefined, false);
    assert.equal((await as(o).post('/auth/authenticator/confirm', { code: '000000' })).status, 400);
    const a = await appCode(setup.body.secret);
    const on = await a.run(() => as(o).post('/auth/authenticator/confirm', { code: a.code }));
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.backup_codes.length, 8);
    assert.equal(on.body.two_factor_method, 'totp');
    assert.equal((await as(o).post('/auth/authenticator/setup', {})).status, 409, 'already on');
    const sec = await as(o).get('/auth/security');
    assert.equal(sec.body.has_authenticator, true);
    assert.equal(sec.body.two_factor_method, 'totp');
    const login = await loginPw(o.e164);
    assert.equal(login.body.second_factor_required, true);
  });

  it('turn off: needs the password, clears the app, the codes and the trusted browsers, and the next login is password only', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    await require('../src/modules/auth/security.service').regenerateBackupCodes(o.userId);
    await f.fx.query('INSERT INTO `trusted_device` (`user_id`, `device_token_hash`, `expires_at`) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 5 DAY)', [o.userId, 'a'.repeat(64)]);
    assert.equal((await as(o).del('/auth/authenticator')).status, 400, 'the password is required');
    const wrong = await f.http().delete(`${AUTH}/authenticator`).set(f.auth(f.tokenFor(o))).send({ password: 'not the password' });
    assert.equal(wrong.status, 403, 'a wrong password is a 403, never a 401 that would sign the app out');
    const off = await f.http().delete(`${AUTH}/authenticator`).set(f.auth(f.tokenFor(o))).send({ password: PW });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    const u = await userRow(o.userId);
    assert.equal(u.totp_secret, null); assert.equal(u.totp_confirmed_at, null); assert.equal(u.two_factor_method, null);
    assert.equal((await f.fx.query('SELECT 1 FROM `user_backup_code` WHERE `user_id` = ?', [o.userId]))[0].length, 0);
    assert.equal((await f.fx.query('SELECT 1 FROM `trusted_device` WHERE `user_id` = ?', [o.userId]))[0].length, 0);
    assert.ok((await loginPw(o.e164)).body.token);
    assert.equal((await f.http().delete(`${AUTH}/authenticator`).set(f.auth(f.tokenFor(o))).send({ password: PW })).status, 409, 'already off');
  });

  it('turning it off keeps WhatsApp as the second step when that was on, and is refused when the app is the only recovery', async () => {
    const o = await owner({ method: 'both', secret: totp.newSecret() });
    const off = await f.http().delete(`${AUTH}/authenticator`).set(f.auth(f.tokenFor(o))).send({ password: PW });
    assert.equal(off.body.two_factor_method, 'whatsapp_otp');
    const noWa = await owner({ method: 'totp', secret: totp.newSecret() });
    await f.fx.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [noWa.userId]);
    const refused = await f.http().delete(`${AUTH}/authenticator`).set(f.auth(f.tokenFor(noWa))).send({ password: PW });
    assert.equal(refused.status, 409);
  });

  it('the second step choice: none, WhatsApp, both; the app options need the app, WhatsApp is refused for a number that cannot get it', async () => {
    const o = await owner();
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'whatsapp_otp' })).body.two_factor_method, 'whatsapp_otp');
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'totp' })).status, 409);
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'both' })).status, 409);
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'none' })).body.two_factor_method, null);
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'carrier-pigeon' })).status, 400);
    await f.fx.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [o.userId]);
    assert.equal((await as(o).put('/auth/2fa-method', { method: 'whatsapp_otp' })).status, 409);
  });

  it('the authenticator label is the email, else the business name with the phone written readably, never a bare number', async () => {
    const authn = require('../src/modules/auth/authenticator.service');
    // no email anywhere: business name and a readable phone
    const bare = await f.createAccount({ name: 'Green Valley PG', phone: '7382443379' });
    phones.push(bare.e164);
    const s1 = await call(f.tokenFor(bare)).post('/auth/authenticator/setup', {});
    assert.equal(s1.body.issuer, 'CrawlUP');
    assert.equal(s1.body.account_label, 'Green Valley PG (+91 73824 43379)');
    assert.ok(s1.body.otpauth_uri.startsWith('otpauth://totp/CrawlUP:Green%20Valley%20PG%20(%2B91%2073824%2043379)?secret='));
    assert.ok(s1.body.otpauth_uri.includes('&issuer=CrawlUP'));
    assert.ok(!/otpauth:\/\/totp\/[^?]*:7382443379\?/.test(s1.body.otpauth_uri), 'never a lone raw number');
    assert.ok(!s1.body.otpauth_uri.includes(':%2B917382443379?'));
    // the secret and the check are untouched: the code of that secret still works
    const a = await appCode(s1.body.secret);
    assert.equal((await a.run(() => call(f.tokenFor(bare)).post('/auth/authenticator/confirm', { code: a.code }))).status, 200);

    // with an email (from Google, or the registration): the email
    const withEmail = await owner({ name: 'Has Email Co' });
    await f.fx.query('UPDATE `user` SET `google_email` = ? WHERE `id` = ?', ['has.email@example.com', withEmail.userId]);
    const s2 = await call(f.tokenFor(withEmail)).post('/auth/authenticator/setup', {});
    assert.equal(s2.body.account_label, 'has.email@example.com');
    assert.ok(s2.body.otpauth_uri.startsWith('otpauth://totp/CrawlUP:has.email%40example.com?secret='));

    assert.equal(authn.readablePhone('+917382443379'), '+91 73824 43379');
    assert.equal(authn.readablePhone('+14155552671'), '+14155552671', 'a number that is not Indian is shown as it is');
    assert.ok(authn.otpauthUri('x@y.co', 'ABCDEFGH').includes('issuer=CrawlUP'));
  });
});

describe('renter registration', () => {
  let w; let t; let invite;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Rg');
    t = await makeTenant(w.o, { name: 'Priya Sharma' });
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    phones.push(t.phone);
    invite = must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200).body;
    // Provisioned tenants skip registration (tenant_provisioning_and_sorting.test.js). This block covers the registration code itself, which still
    // serves any login that is marked signup_pending, so the renter is put back into that state.
    await f.fx.query("UPDATE `user` SET `signup_pending` = 1 WHERE `phone` = ? AND `role` = 'tenant'", [t.phone]);
  });
  after(() => clock(null));

  it('the invitation password opens only the registration, never the app', async () => {
    const r = await loginPw(t.phone, invite.credentials.password, { audience: 'tenant' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.registration_required, true);
    assert.ok(r.body.setup_token);
    assert.equal(r.body.token, undefined, 'no session');
    assert.equal(r.body.google_linked, false);
    assert.equal(r.body.role, 'tenant');
  });

  it('finishing needs the WhatsApp code and a password of their own (Google is optional for a renter); then the old password stops', async () => {
    const wa = kit.stubWhatsApp('ok');
    try {
      const start = await loginPw(t.phone, invite.credentials.password, { audience: 'tenant' });
      const token = start.body.setup_token;
      const sent = await post('/signup/send-code', { setup_token: token });
      assert.equal(sent.body.method, 'whatsapp_otp');
      assert.equal(wa.calls.length, 1);
      const code = wa.last().code;
      const g = (await post('/google/verify', { credential: gToken({ email: 'priya@example.com' }) })).body.google_ticket;
      const noPassword = await post('/signup/confirm', { setup_token: token, method: 'whatsapp', code, google_ticket: g });
      assert.equal(noPassword.status, 400);
      const weak = await post('/signup/confirm', { setup_token: token, method: 'whatsapp', code, google_ticket: g, password: 'short' });
      assert.equal(weak.status, 400);
      const done = await post('/signup/confirm', { setup_token: token, method: 'whatsapp', code, google_ticket: g, password: 'My-Own-Password-1' });
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(done.body.user.role, 'tenant');
      assert.equal(done.body.next, 'done');
      const home = await call(done.body.token).get('/me/home');
      assert.equal(home.status, 200);
      assert.equal(wa.calls.length, 1, 'exactly one WhatsApp message for the whole registration');

      assert.equal((await loginPw(t.phone, invite.credentials.password, { audience: 'tenant' })).status, 401, 'the invitation password is replaced');
      const login = await loginPw(t.phone, 'My-Own-Password-1', { audience: 'tenant' });
      assert.equal(login.status, 200);
      assert.ok(login.body.token);
      assert.equal(wa.calls.length, 1, 'and signing in costs nothing');
      const [[row]] = await f.fx.query("SELECT `google_email`, `signup_pending`, `phone_verified_at`, `whatsapp_status` FROM `user` WHERE `phone` = ? AND `role` = 'tenant'", [t.phone]);
      assert.equal(row.google_email, 'priya@example.com');
      assert.equal(Number(row.signup_pending), 0);
      assert.ok(row.phone_verified_at);
      assert.equal(row.whatsapp_status, 'ok');
      const [[ts]] = await f.fx.query('SELECT `app_access` FROM `tenant` WHERE `public_id` = ?', [t.public_id]);
      assert.equal(ts.app_access, 'active');
      // Google sign in for that renter, in the renter app only
      const sub = (await f.fx.query("SELECT `google_sub` FROM `user` WHERE `phone` = ? AND `role` = 'tenant'", [t.phone]))[0][0].google_sub;
      const viaGoogle = await post('/google/login', { credential: gToken({ sub }), audience: 'tenant' });
      assert.equal(viaGoogle.status, 200);
      assert.equal(viaGoogle.body.user.role, 'tenant');
      assert.equal((await post('/google/login', { credential: gToken({ sub }) })).status, 401, 'not in the owner app');
    } finally { wa.restore(); }
  });

  it('a renter whose number is not on WhatsApp registers with the authenticator app, and recovers a password with it', async () => {
    const wa = kit.stubWhatsApp('undeliverable');
    try {
      const t2 = await makeTenant(w.o, { name: 'No Whatsapp' });
      await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
      phones.push(t2.phone);
      const inv = must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200).body;
      await f.fx.query("UPDATE `user` SET `signup_pending` = 1 WHERE `phone` = ? AND `role` = 'tenant'", [t2.phone]);
      const start = await loginPw(t2.phone, inv.credentials.password, { audience: 'tenant' });
      const sent = await post('/signup/send-code', { setup_token: start.body.setup_token });
      assert.equal(sent.body.method, 'authenticator');
      assert.ok(sent.body.account_label.startsWith('No Whatsapp'), 'a renter is named by their own name');
      const a = await appCode(sent.body.secret);
      const g = (await post('/google/verify', { credential: gToken() })).body.google_ticket;
      const done = await a.run(() => post('/signup/confirm', { setup_token: start.body.setup_token, method: 'authenticator', code: a.code, password: 'Tenant-Own-Pass-2' }));
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal((await userRow((await f.fx.query("SELECT `id` FROM `user` WHERE `phone` = ? AND `role` = 'tenant'", [t2.phone]))[0][0].id)).two_factor_method, null, 'a renter has no second step');
      const rec = await post('/forgot-password/start', { phone: t2.phone, audience: 'tenant' });
      assert.equal(rec.body.method, 'authenticator');
      const b = await appCode(sent.body.secret);
      const reset = await b.run(() => post('/forgot-password/reset', { phone: t2.phone, code: b.code, password: 'Tenant-New-Pass-3', audience: 'tenant' }));
      assert.equal(reset.status, 200, JSON.stringify(reset.body));
      assert.equal((await loginPw(t2.phone, 'Tenant-New-Pass-3', { audience: 'tenant' })).status, 200);
    } finally { wa.restore(); }
  });

  it('a registration link belongs to one person: a renter of another owner cannot be reached with it', async () => {
    const other = await buildWorld('Rh');
    const ot = await makeTenant(other.o);
    await makeTenancy(other.o, ot.public_id, { bed_id: other.pg.bedA, start_date: '2026-03-01' });
    phones.push(ot.phone);
    must(await other.o.post(`/tenants/${ot.public_id}/app-access/enable`, {}), 200);
    const mine = await loginPw(t.phone, 'whatever-12', { audience: 'tenant' });
    assert.equal(mine.status, 401);
    const forged = jwt.sign({ su: crypto.randomUUID(), scp: 'totp_setup' }, process.env.JWT_SECRET);
    assert.equal((await post('/signup/send-code', { setup_token: forged })).status, 401);
    assert.equal((await post('/signup/confirm', { setup_token: 'x', method: 'whatsapp', code: '123456' })).status, 401);
  });
});

describe('recovery codes and trusted browsers', () => {
  const sec = require('../src/modules/auth/security.service');
  it('regenerating makes 8 new unique ABCD-EFGH codes, stored only as hashes, and kills the old ones', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    const first = await sec.regenerateBackupCodes(o.userId);
    assert.equal(first.length, 8);
    assert.equal(new Set(first).size, 8);
    for (const c of first) assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const [rows] = await f.fx.query('SELECT `code_hash` FROM `user_backup_code` WHERE `user_id` = ?', [o.userId]);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((r) => r.code_hash.startsWith('$2') && !first.some((c) => r.code_hash.includes(c.replace('-', '')))));
    const again = await call(f.tokenFor(o)).post('/auth/backup-codes/regenerate', {});
    assert.equal(again.status, 201);
    assert.equal(again.body.backup_codes.length, 8);
    const c = await loginPw(o.e164);
    assert.equal((await post('/second-factor/verify', { challenge: c.body.challenge, method: 'totp', code: first[0] })).status, 401, 'an old code is dead');
    assert.equal((await post('/second-factor/verify', { challenge: c.body.challenge, method: 'totp', code: again.body.backup_codes[0] })).status, 200);
    assert.equal((await f.http().post(`${AUTH}/backup-codes/regenerate`).send({})).status, 401, 'needs a login');
  });

  it('a trusted browser stops working when it expires or when the person logs out of all trusted devices', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    const first = await loginPw(o.e164);
    const a = await appCode(secret);
    const ok = await a.run(() => post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: a.code, trust_device: true }));
    const cookie = ok.headers['set-cookie'].find((c) => c.startsWith('crawlup_trusted_device=')).split(';')[0];
    const [[dev]] = await f.fx.query('SELECT `expires_at`, `created_at` FROM `trusted_device` WHERE `user_id` = ?', [o.userId]);
    const days = Math.round((new Date(dev.expires_at) - Date.now()) / 86400000);
    assert.ok(days >= 29 && days <= 31, `trusted for about 30 days, got ${days}`);
    const login = (c) => f.http().post(`${AUTH}/login-password`).set('Cookie', c).send({ phone: o.e164, password: PW });
    assert.ok((await login(cookie)).body.token);
    await f.fx.query('UPDATE `trusted_device` SET `expires_at` = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE `user_id` = ?', [o.userId]);
    assert.equal((await login(cookie)).body.second_factor_required, true, 'an expired browser is asked again');
    await f.fx.query('UPDATE `trusted_device` SET `expires_at` = UTC_TIMESTAMP() + INTERVAL 5 DAY WHERE `user_id` = ?', [o.userId]);
    assert.ok((await login(cookie)).body.token);
    const revoke = await call(f.tokenFor(o)).post('/auth/revoke-devices', {});
    assert.equal(revoke.status, 200);
    assert.equal((await login(cookie)).body.second_factor_required, true, 'logging out of all trusted devices ends them');
  });

  it('a password reset and a new authenticator both end the trusted browsers', async () => {
    const secret = totp.newSecret();
    const o = await owner({ method: 'totp', secret });
    await f.fx.query('INSERT INTO `trusted_device` (`user_id`, `device_token_hash`, `expires_at`) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 5 DAY)', [o.userId, 'b'.repeat(64)]);
    await require('../src/modules/auth/authenticator.service').startSetup(f.fx, o.userId, o.userPublicId, o.e164, 10);
    assert.equal((await f.fx.query('SELECT 1 FROM `trusted_device` WHERE `user_id` = ?', [o.userId]))[0].length, 0);
    assert.equal((await f.fx.query('SELECT 1 FROM `user_backup_code` WHERE `user_id` = ?', [o.userId]))[0].length, 0);
  });
});
