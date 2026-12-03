'use strict';

// Brick P1: pay links, the public pay page, payment submissions and their approval. Real clock (no freezing): the tenancies start
// two months back so there are overdue charges, and paid_on of an approved claim is the IST date of when it was submitted.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const supertest = require('supertest');
const { f, API, must, buildWorld, makeTenant, makeTenancy, ist } = require('./helpers/world');
const { createPublicRouter } = require('../src/modules/payments_p1/public.routes');
const { getStorage } = require('../src/storage');
const cleanup = require('../src/jobs/screenshot_cleanup');
const { paiseToRupeesText, buildUpiUri } = require('../src/modules/payments_p1/upi');

after(async () => { await f.closeAll(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(64, 7)]);

let utrSeq = 0;
const utr = () => { utrSeq += 1; return String(300000000000 + Math.floor(Math.random() * 1e8) * 100 + (utrSeq % 100)).padStart(12, '0'); };

let unitSeq = 0;
// A tenancy that started two months ago on a new flat: three charges (two overdue), rent 10000.00.
async function lease(w, rent = 1000000) {
  unitSeq += 1;
  const room = must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: `S${unitSeq}`, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: rent, capacity: 2 })).body.room.public_id;
  const tenant = await makeTenant(w.o);
  const start = ist.monthStart(ist.addMonths(ist.todayIST(), -2));
  return makeTenancy(w.o, tenant.public_id, { room_id: room }, { start_date: start });
}

const tokenOf = (url) => url.split('/pay/')[1];
async function makeLink(w, tenancyId, api = w.o) {
  const res = must(await api.post(`/tenancies/${tenancyId}/pay-links`, {}));
  return { token: tokenOf(res.body.pay_link.url), body: res.body };
}

const view = (token) => f.http().get(`${API}/public/pay/${token}`);
function send(token, { utrNumber, amount = 100000, file, name = 'proof.png', type = 'image/png', extra = {} } = {}) {
  const req = f.http().post(`${API}/public/pay/${token}/submissions`);
  if (utrNumber !== null) req.field('utr', utrNumber === undefined ? utr() : utrNumber);
  if (amount !== null) req.field('amount_paise', String(amount));
  for (const [k, v] of Object.entries(extra)) req.field(k, v);
  if (file) req.attach('screenshot', file, { filename: name, contentType: type });
  return req;
}

const dbRow = async (sql, params) => (await f.fx.query(sql, params))[0][0];
const submissionRow = (publicId) => dbRow('SELECT * FROM `payment_submission` WHERE `public_id` = ?', [publicId]);
async function listPending(w, query = '') {
  return (await w.o.get(`/payment-submissions${query}`)).body.submissions;
}
async function findByUtr(w, number, status = 'pending_verification') {
  const list = (await w.o.get(`/payment-submissions?status=${status}&limit=100`)).body.submissions;
  return list.find((s) => s.utr_number === number);
}

describe('pay links', () => {
  let w;
  before(async () => { w = await buildWorld('Pl'); });
  after(f.cleanup);

  it('makes a link on APP_BASE_URL, stores only its SHA-256, and a new link replaces the old one', async () => {
    const tn = await lease(w);
    const first = await makeLink(w, tn.public_id);
    assert.match(first.body.pay_link.url, /^https:\/\/app\.test\.example\/owner\/pay\/[A-Za-z0-9_-]{43}$/);
    assert.equal(first.body.pay_link.expired, false);
    const days = (new Date(first.body.pay_link.expires_at) - Date.now()) / 86400000;
    assert.ok(days > 89 && days < 91, `expires in ${days} days`);
    const stored = await dbRow('SELECT * FROM `pay_link` WHERE `public_id` = ?', [first.body.pay_link.public_id]);
    assert.equal(stored.token_hash.length, 64);
    assert.notEqual(stored.token_hash, first.token);
    assert.equal(require('crypto').createHash('sha256').update(first.token).digest('hex'), stored.token_hash);
    assert.equal((await view(first.token)).status, 200);

    const second = await makeLink(w, tn.public_id);
    assert.notEqual(second.token, first.token);
    assert.equal((await view(first.token)).status, 404, 'the old link is dead');
    assert.equal((await view(second.token)).status, 200);
    const [active] = await f.fx.query('SELECT COUNT(*) AS c FROM `pay_link` WHERE `tenancy_id` = ? AND `revoked_at` IS NULL', [stored.tenancy_id]);
    assert.equal(Number(active[0].c), 1, 'one active link per tenancy');
    // and the database itself refuses a second active one
    await assert.rejects(() => f.fx.query('INSERT INTO `pay_link` (`public_id`, `owner_account_id`, `tenancy_id`, `token_hash`, `expires_at`) VALUES (UUID(), ?, ?, ?, NOW())', [stored.owner_account_id, stored.tenancy_id, 'a'.repeat(64)]), /Duplicate/);
  });

  it('GET shows whether a link is active without the token, DELETE revokes it, staff may do both', async () => {
    const tn = await lease(w);
    assert.deepEqual((await w.o.get(`/tenancies/${tn.public_id}/pay-links`)).body, { pay_link: null });
    const { token } = await makeLink(w, tn.public_id, w.s);
    const status = await w.o.get(`/tenancies/${tn.public_id}/pay-links`);
    assert.equal(status.body.pay_link.expired, false);
    assert.ok(!JSON.stringify(status.body).includes(token));
    assert.ok(!('url' in status.body.pay_link));
    assert.deepEqual((await w.s.del(`/tenancies/${tn.public_id}/pay-links`)).body, { revoked: true });
    assert.deepEqual((await w.o.del(`/tenancies/${tn.public_id}/pay-links`)).body, { revoked: false });
    assert.equal((await view(token)).status, 404);
  });

  it('every dead link looks the same: unknown, malformed, revoked, expired, tenancy ended', async () => {
    const tn = await lease(w);
    const live = await makeLink(w, tn.public_id);
    const revoked = await makeLink(w, tn.public_id);   // replaces the first
    const expiredTn = await lease(w);
    const expired = await makeLink(w, expiredTn.public_id);
    await f.fx.query('UPDATE `pay_link` SET `expires_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [expiredTn.public_id]);
    const endedTn = await lease(w);
    const ended = await makeLink(w, endedTn.public_id);
    await f.fx.query("UPDATE `tenancy` SET `status` = 'ended', `end_date` = CURDATE() WHERE `public_id` = ?", [endedTn.public_id]);

    const dead = [live.token, 'x'.repeat(43), 'short', 'a'.repeat(44), 'a'.repeat(200), `${revoked.token.slice(0, 42)}!`, '%00', expired.token, ended.token, 'nope%20nope'];
    const answers = [];
    for (const t of dead) {
      const g = await view(t);
      const p = await send(t, { file: PNG });
      assert.equal(g.status, 404, `GET ${t}`);
      assert.equal(p.status, 404, `POST ${t}`);
      answers.push(JSON.stringify(g.body), JSON.stringify(p.body));
    }
    assert.deepEqual([...new Set(answers)], ['{"error":"not found"}'], 'one identical answer');
    assert.equal((await view(revoked.token)).status, 200, 'the replacement still works');
    const [left] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.equal(Number(left[0].c), 0, 'no dead link stored anything');
  });

  it('an ended tenancy can not get a new link, a second owner can not touch the link', async () => {
    const tn = await lease(w);
    await f.fx.query("UPDATE `tenancy` SET `status` = 'ended', `end_date` = CURDATE() WHERE `public_id` = ?", [tn.public_id]);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/pay-links`, {})).status, 409);
    const other = await f.createAccount({ name: 'Other Owner Co' });
    const api = require('./helpers/world').call(f.tokenFor(other));
    const live = await lease(w);
    await makeLink(w, live.public_id);
    for (const res of [await api.post(`/tenancies/${live.public_id}/pay-links`, {}), await api.get(`/tenancies/${live.public_id}/pay-links`), await api.del(`/tenancies/${live.public_id}/pay-links`), await api.get(`/tenancies/${live.public_id}/upi-link`)]) {
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, { error: 'tenancy not found' });
    }
    assert.equal((await w.o.get(`/tenancies/${live.public_id}/pay-links`)).body.pay_link.expired, false, 'still active');
  });

  it('audits create and revoke with no token in the text', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    const second = await makeLink(w, tn.public_id);
    await w.o.del(`/tenancies/${tn.public_id}/pay-links`);
    const [rows] = await f.fx.query("SELECT `action`, `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` LIKE 'pay_link.%'", [w.owner.accountId]);
    assert.ok(rows.some((r) => r.action === 'pay_link.create'));
    assert.ok(rows.some((r) => r.action === 'pay_link.revoke'));
    const text = JSON.stringify(rows);
    assert.ok(!text.includes(token) && !text.includes(second.token), 'no token in the trail');
    assert.ok(!/token_hash|[0-9a-f]{64}/.test(text), 'no hash in the trail');
  });
});

describe('UPI link', () => {
  let w;
  before(async () => { w = await buildWorld('Up'); });
  after(f.cleanup);

  it('builds the amount from integer paise, with no floats', () => {
    assert.equal(paiseToRupeesText(1), '0.01');
    assert.equal(paiseToRupeesText(99), '0.99');
    assert.equal(paiseToRupeesText(9999), '99.99');
    assert.equal(paiseToRupeesText(10000000), '100000.00');
    assert.equal(paiseToRupeesText(123456789012), '1234567890.12');
    assert.throws(() => paiseToRupeesText(1.5));
    assert.throws(() => paiseToRupeesText(-1));
    const uri = buildUpiUri({ vpa: 'host@okbank', payee: 'A & B Homes', amountPaise: 9999, note: 'Rent Dec 2026' });
    assert.equal(uri, 'upi://pay?pa=host@okbank&pn=A%20%26%20B%20Homes&am=99.99&cu=INR&tn=Rent%20Dec%202026');
    assert.ok(!buildUpiUri({ vpa: 'h@b', payee: 'P', amountPaise: 0, note: '' }).includes('am='), 'no amount, no am');
  });

  it('409 "upi not configured" with no VPA, then the account default, then the property one wins', async () => {
    const tn = await lease(w);
    const none = await w.o.get(`/tenancies/${tn.public_id}/upi-link?amount_paise=100`);
    assert.equal(none.status, 409);
    assert.deepEqual(none.body, { error: 'upi not configured' });
    assert.equal((await view((await makeLink(w, tn.public_id)).token)).body.upi_uri, null, 'the pay page shows no QR without a VPA');

    await f.fx.query("UPDATE `owner_account` SET `default_upi_vpa` = 'account@okbank', `payee_name` = 'Account Payee' WHERE `id` = ?", [w.owner.accountId]);
    const acct = (await w.o.get(`/tenancies/${tn.public_id}/upi-link?amount_paise=10000000`)).body;
    assert.equal(acct.vpa_source, 'account');
    assert.equal(acct.payee_name, 'Account Payee');
    assert.match(acct.upi_uri, /^upi:\/\/pay\?pa=account@okbank&pn=Account%20Payee&am=100000\.00&cu=INR&tn=Rent%20/);

    must(await w.o.patch(`/properties/${w.apt.propertyId}/config`, { upi_vpa: 'property@okbank', upi_payee_name: 'Property Payee' }), 200);
    const prop = (await w.s.get(`/tenancies/${tn.public_id}/upi-link?amount_paise=1`)).body;
    assert.equal(prop.vpa_source, 'property');
    assert.match(prop.upi_uri, /pa=property@okbank&pn=Property%20Payee&am=0\.01&cu=INR/);
    assert.match(prop.upi_uri, /tn=Rent%20[A-Z][a-z]{2}%20\d{4}$/);
    for (const bad of ['0', '-5', '1.5', 'abc', '1e3']) assert.equal((await w.o.get(`/tenancies/${tn.public_id}/upi-link?amount_paise=${bad}`)).status, 400, bad);
    assert.equal((await w.o.get(`/tenancies/${tn.public_id}/upi-link`)).status, 200, 'no amount is fine, the tenant types it');
  });
});

describe('the public pay page', () => {
  let w;
  let tn;
  let token;
  before(async () => {
    w = await buildWorld('Pp');
    await f.fx.query("UPDATE `owner_account` SET `default_upi_vpa` = 'host@okbank', `payee_name` = 'Host Payee' WHERE `id` = ?", [w.owner.accountId]);
    tn = await lease(w, 1000000);
    token = (await makeLink(w, tn.public_id)).token;
  });
  after(f.cleanup);

  it('shows only what the tenant needs: no ids, no phone, nothing about anyone else', async () => {
    const res = await view(token);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['amount_is_custom', 'amount_paise', 'has_pending_submission', 'max_amount_paise', 'next_due_date', 'outstanding_paise', 'overdue_paise', 'payee_name', 'property_name', 'tenant_first_name', 'unit', 'unit_label', 'upi_uri', 'upi_vpa'].sort());
    assert.equal(res.body.property_name, `Pp Apartments`);
    assert.match(res.body.unit, /^S\d+/);
    assert.equal(res.body.outstanding_paise, 3000000);
    // Rent is due on the 1st and is overdue only once that date is before today: the two earlier months always are, this month's is not on the 1st itself.
    const overdueMonths = Number(ist.todayIST().slice(8, 10)) > 1 ? 3 : 2;
    assert.equal(res.body.overdue_paise, overdueMonths * 1000000, 'the two earlier months are past due, and this month once the 1st has passed');
    assert.equal(res.body.payee_name, 'Host Payee');
    assert.match(res.body.upi_uri, /^upi:\/\/pay\?pa=host@okbank&pn=Host%20Payee&am=30000\.00&cu=INR&tn=Rent%20/);
    assert.equal(res.body.has_pending_submission, false);
    assert.equal(res.body.max_amount_paise, 12000000);
    const text = JSON.stringify(res.body);
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(text), 'no uuid');
    assert.ok(!text.includes('+91') && !/\b\d{10}\b/.test(text), 'no phone');
    assert.ok(!/Tenant \d+ /.test(text) && res.body.tenant_first_name === 'Tenant', 'first name only');
    assert.ok(!res.headers['set-cookie'], 'no cookies');
    assert.match(res.headers['cache-control'], /no-store/);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.match(res.headers['x-robots-tag'], /noindex/);
  });

  it('opening the page marks the link as used', async () => {
    const row = await dbRow('SELECT `last_used_at` FROM `pay_link` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?) AND `revoked_at` IS NULL', [tn.public_id]);
    assert.ok(row.last_used_at);
  });
});

describe('a tenant submits a payment', () => {
  let w;
  before(async () => {
    w = await buildWorld('Su');
    await f.fx.query("UPDATE `owner_account` SET `default_upi_vpa` = 'host@okbank' WHERE `id` = ?", [w.owner.accountId]);
  });
  after(f.cleanup);

  it('is pending, with or without a screenshot, and the page then says so', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    const n1 = utr();
    const n2 = utr();
    const a = await send(token, { utrNumber: n1, amount: 250000 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.deepEqual(Object.keys(a.body).sort(), ['amount_paise', 'received', 'status', 'utr_number']);
    assert.equal(a.body.status, 'pending_verification');
    assert.ok(a.body.utr_number.endsWith(n1.slice(-4)) && !a.body.utr_number.includes(n1), 'the answer shows the UTR masked');
    const b = await send(token, { utrNumber: n2, amount: 100, file: JPG, name: 'x.jpg', type: 'image/jpeg' });
    assert.equal(b.status, 201);
    assert.equal((await view(token)).body.has_pending_submission, true);
    const s1 = await findByUtr(w, n1);
    const s2 = await findByUtr(w, n2);
    assert.equal(s1.has_screenshot, false);
    assert.equal(s2.has_screenshot, true);
    assert.equal(s1.amount_paise, 250000);
    assert.equal(s1.channel, 'web_link');
    assert.equal(s1.status, 'pending_verification');
    const [pay] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tn.public_id]);
    assert.equal(Number(pay[0].c), 0, 'nothing is recorded until the owner approves');
  });

  it('checks the UTR and the amount', async () => {
    const tn = await lease(w, 1000000);
    const { token } = await makeLink(w, tn.public_id);
    for (const bad of ['', '12345678901', '1234567890123', '12345678901a', ' 12345678901', '1234 5678 901', '١٢٣٤٥٦٧٨٩٠١٢', '12345678901.', 'UTR123456789']) {
      const res = await send(token, { utrNumber: bad });
      assert.equal(res.status, 400, `utr ${JSON.stringify(bad)} gave ${res.status}`);
    }
    assert.equal((await send(token, { utrNumber: null })).status, 400, 'utr missing');
    for (const bad of ['0', '-1', '1.5', 'abc', '1e3', '', '99999999999999999999']) {
      assert.equal((await send(token, { amount: bad })).status, 400, `amount ${bad}`);
    }
    assert.equal((await send(token, { amount: null })).status, 400, 'amount missing');
    assert.equal((await send(token, { amount: 12000001 })).status, 400, 'above 12 times the rent');
    assert.equal((await send(token, { amount: 12000000 })).status, 201, 'exactly 12 times the rent');
    const extra = await send(token, { extra: { owner_account_id: '1' } });
    assert.equal(extra.status, 400);
    const none = await dbRow("SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ? AND `status` = 'pending_verification' AND `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)", [w.owner.accountId, tn.public_id]);
    assert.equal(Number(none.c), 1, 'only the good one was stored');
  });

  it('accepts jpeg, png and webp by their first bytes and refuses anything else, whatever the name says', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    for (const [file, name, type] of [[PNG, 'a.png', 'image/png'], [JPG, 'a.jpeg', 'image/jpeg'], [WEBP, 'a.webp', 'image/webp']]) {
      const res = await send(token, { file, name, type });
      assert.equal(res.status, 201, `${name}: ${JSON.stringify(res.body)}`);
    }
    // the cap of 3 pending is reached, so use a new tenancy for the refusals
    const tn2 = await lease(w);
    const t2 = (await makeLink(w, tn2.public_id)).token;
    const before = await dbRow('SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    for (const [file, name, type] of [
      [Buffer.from('this is just text, renamed to look like a picture'), 'fake.png', 'image/png'],
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'evil.svg', 'image/svg+xml'],
      [Buffer.from('%PDF-1.4 not a picture at all, padded to be longer'), 'doc.pdf', 'application/pdf'],
      [Buffer.from('GIF89a plus some more padding bytes here'), 'a.gif', 'image/gif'],
      [Buffer.from('RIFF\u0001\u0002\u0003\u0004WAVEfmt  padding padding'), 'a.webp', 'image/webp'],
      [Buffer.from([0xff, 0xd8]), 'tiny.jpg', 'image/jpeg'],
    ]) {
      const res = await send(t2, { file, name, type });
      assert.equal(res.status, 400, `${name} gave ${res.status}`);
    }
    const after2 = await dbRow('SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.equal(Number(after2.c), Number(before.c), 'nothing stored');
  });

  it('refuses a screenshot above 5 MB and leaves no file behind', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024, 1)]);
    const res = await send(token, { file: big });
    assert.equal(res.status, 413);
    const ok = await send(token, { file: Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024, 1)]) });
    assert.equal(ok.status, 201, 'under the limit is fine');
  });

  it('refuses a UTR already used: pending, verified, or the reference of a recorded payment, but a rejected or reversed one is free', async () => {
    const tn = await lease(w);
    const other = await lease(w);
    const t1 = (await makeLink(w, tn.public_id)).token;
    const t2 = (await makeLink(w, other.public_id)).token;
    const n = utr();
    assert.equal((await send(t1, { utrNumber: n })).status, 201);
    const again = await send(t1, { utrNumber: n });
    assert.equal(again.status, 409);
    assert.deepEqual(again.body, { error: 'utr already used' });
    assert.equal((await send(t2, { utrNumber: n })).status, 409, 'the same UTR on another tenancy of the same account');

    const sub = await findByUtr(w, n);
    const rej = await w.o.post(`/payment-submissions/${sub.public_id}/reject`, { reason: 'amount not received' });
    assert.equal(rej.status, 200);
    assert.equal((await send(t2, { utrNumber: n })).status, 201, 'a rejected UTR can be sent again');

    // a payment typed in by the owner with the same reference
    const typed = utr();
    const rec = must(await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'rent', amount_paise: 1000, method: 'upi', reference: typed }));
    const clash = await send(t1, { utrNumber: typed });
    assert.equal(clash.status, 409);
    assert.deepEqual(clash.body, { error: 'utr already used' });
    must(await w.o.post(`/payments/${rec.body.payment.public_id}/reverse`, { reason: 'wrong entry' }), 200);
    assert.equal((await send(t1, { utrNumber: typed })).status, 201, 'a reversed payment frees its reference');
  });

  it('another account may use the same UTR (they are different banks accounts)', async () => {
    const w2 = await buildWorld('Su2');
    const tn = await lease(w);
    const tn2 = await lease(w2);
    const t1 = (await makeLink(w, tn.public_id)).token;
    const t2 = (await makeLink(w2, tn2.public_id, w2.o)).token;
    const n = utr();
    assert.equal((await send(t1, { utrNumber: n })).status, 201);
    assert.equal((await send(t2, { utrNumber: n })).status, 201);
  });

  it('with the same UTR sent at once, exactly one wins', async () => {
    const a = await lease(w);
    const b = await lease(w);
    const ta = (await makeLink(w, a.public_id)).token;
    const tb = (await makeLink(w, b.public_id)).token;
    const n = utr();
    const results = await Promise.all([ta, tb, ta, tb, ta, tb].map((t) => send(t, { utrNumber: n })));
    const codes = results.map((r) => r.status).sort();
    assert.deepEqual(codes, [201, 409, 409, 409, 409, 409]);
    const row = await dbRow("SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ? AND `utr_number` = ?", [w.owner.accountId, n]);
    assert.equal(Number(row.c), 1);
  });

  it('allows 3 waiting claims per tenancy, the 4th is 429 until one is decided', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    const used = [];
    for (let i = 0; i < 3; i += 1) { used.push(utr()); assert.equal((await send(token, { utrNumber: used[i] })).status, 201); }
    const fourth = await send(token, { utrNumber: utr() });
    assert.equal(fourth.status, 429);
    assert.match(fourth.body.error, /waiting/);
    const sub = await findByUtr(w, used[0]);
    must(await w.o.post(`/payment-submissions/${sub.public_id}/reject`, { reason: 'not in my bank' }), 200);
    assert.equal((await send(token, { utrNumber: utr() })).status, 201);
  });

  it('files a payment_submission.create audit row with no actor and no secrets', async () => {
    const tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    const n = utr();
    await send(token, { utrNumber: n, file: PNG });
    const sub = await findByUtr(w, n);
    const row = await submissionRow(sub.public_id);
    const [logs] = await f.fx.query("SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'payment_submission.create' AND `entity_public_id` = ?", [w.owner.accountId, sub.public_id]);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].actor_user_id, null);
    const text = JSON.stringify(logs[0]);
    assert.match(logs[0].summary, /web_link|payment link/);
    assert.ok(!text.includes(token) && !text.includes(row.screenshot_key) && !text.includes(n), 'no token, no file key, no full UTR');
    assert.ok(text.includes(n.slice(-4)));
  });
});

describe('the verification queue and the screenshot', () => {
  let w;
  let other;
  let tn;
  let subs;
  before(async () => {
    w = await buildWorld('Vq');
    other = await buildWorld('Vo');
    tn = await lease(w);
    const { token } = await makeLink(w, tn.public_id);
    subs = [];
    for (let i = 0; i < 3; i += 1) {
      const n = utr();
      assert.equal((await send(token, { utrNumber: n, amount: 1000 * (i + 1), file: i === 0 ? PNG : undefined })).status, 201);
      subs.push(n);
    }
  });
  after(f.cleanup);

  it('lists the waiting claims newest first with the tenant, unit and amounts, and pages with a cursor', async () => {
    const res = await w.o.get('/payment-submissions');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.submissions.map((s) => s.utr_number), [...subs].reverse());
    const first = res.body.submissions[2];
    assert.equal(first.status, 'pending_verification');
    assert.equal(first.tenant.name.startsWith('Tenant'), true);
    assert.match(first.unit_label, /^S\d+/);
    assert.equal(first.property.name, 'Vq Apartments');
    assert.equal(first.tenancy.outstanding_paise, 3000000);
    assert.equal(first.has_screenshot, true);
    const page1 = await w.o.get('/payment-submissions?limit=2');
    assert.equal(page1.body.submissions.length, 2);
    assert.ok(page1.body.next_cursor);
    const page2 = await w.o.get(`/payment-submissions?limit=2&before=${page1.body.next_cursor}`);
    assert.equal(page2.body.submissions.length, 1);
    assert.equal(page2.body.next_cursor, null);
    assert.equal((await w.o.get('/payment-submissions?before=nope')).status, 400);
    assert.equal((await w.o.get(`/payment-submissions?before=${page1.body.submissions[0].public_id.replace(/.$/, (ch) => (ch === 'f' ? '0' : 'f'))}`)).status, 400, 'an unknown cursor');
    assert.equal((await w.o.get('/payment-submissions?status=whatever')).status, 400);
    assert.equal((await w.o.get('/payment-submissions?status=verified')).body.submissions.length, 0);
  });

  it('counts, scoped by property, and shows nothing of another account', async () => {
    assert.deepEqual((await w.o.get('/payment-submissions/count')).body, { count: 3 });
    assert.deepEqual((await w.s.get(`/payment-submissions/count?property_id=${w.apt.propertyId}`)).body, { count: 3 });
    assert.deepEqual((await w.o.get(`/payment-submissions/count?property_id=${w.pg.propertyId}`)).body, { count: 0 });
    assert.deepEqual((await w.o.get('/payment-submissions/count?property_id=all')).body, { count: 3 });
    assert.deepEqual((await other.o.get('/payment-submissions/count')).body, { count: 0 });
    assert.deepEqual((await other.o.get('/payment-submissions')).body.submissions, []);
    assert.equal((await other.o.get(`/payment-submissions/count?property_id=${w.apt.propertyId}`)).status, 404);
    assert.equal((await w.o.get(`/payment-submissions?property_id=${w.pg.propertyId}`)).body.submissions.length, 0);
    assert.equal((await w.o.get(`/payment-submissions?property_id=${w.apt.propertyId}`)).body.submissions.length, 3);
  });

  it('the dashboard counts them too, in total and per property', async () => {
    const all = (await w.o.get('/dashboard')).body;
    assert.equal(all.pending_verifications, 3);
    assert.equal(all.by_property.find((p) => p.name === 'Vq Apartments').pending_verifications, 3);
    assert.equal(all.by_property.find((p) => p.name === 'Vq PG').pending_verifications, 0);
    assert.equal((await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body.pending_verifications, 3);
    assert.equal((await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`)).body.pending_verifications, 0);
    assert.equal((await other.o.get('/dashboard')).body.pending_verifications, 0);
  });

  it('streams the screenshot through the login, as an image that can not be sniffed, to the owning account only', async () => {
    const withShot = await findByUtr(w, subs[0]);
    const res = await w.o.get(`/payment-submissions/${withShot.public_id}/screenshot`).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['cache-control'], /private/);
    assert.ok(Buffer.isBuffer(res.body) && res.body.equals(PNG));
    assert.equal((await w.s.get(`/payment-submissions/${withShot.public_id}/screenshot`)).status, 200, 'staff too');

    const foreign = await other.o.get(`/payment-submissions/${withShot.public_id}/screenshot`);
    assert.equal(foreign.status, 404);
    assert.deepEqual(foreign.body, { error: 'submission not found' });
    assert.equal((await f.http().get(`${API}/payment-submissions/${withShot.public_id}/screenshot`)).status, 401);
    assert.equal((await other.o.get(`/payment-submissions/${withShot.public_id}`)).status, 404);

    const noShot = await findByUtr(w, subs[1]);
    const missing = await w.o.get(`/payment-submissions/${noShot.public_id}/screenshot`);
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body, foreign.body, 'a submission with no picture reads like one that is not yours');
    const detail = await w.o.get(`/payment-submissions/${withShot.public_id}`);
    assert.equal(detail.status, 200);
    assert.ok(!JSON.stringify(detail.body).includes((await submissionRow(withShot.public_id)).screenshot_key), 'the storage key never leaves the server');
  });

  it('the storage folder is private: mode 0700, files 0600, random names', async () => {
    const fs = require('node:fs');
    const dir = process.env.STORAGE_DIR;
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    const row = await dbRow('SELECT `screenshot_key` FROM `payment_submission` WHERE `owner_account_id` = ? AND `screenshot_key` IS NOT NULL LIMIT 1', [w.owner.accountId]);
    assert.match(row.screenshot_key, /^[0-9a-f]{32}\.png$/);
    assert.equal(fs.statSync(`${dir}/${row.screenshot_key}`).mode & 0o777, 0o600);
    for (const bad of ['../../etc/passwd', `${row.screenshot_key}/../x.png`, '/etc/passwd', 'a.png']) await assert.rejects(() => getStorage().openReadStream(bad), /invalid storage key/, `no path tricks: ${bad}`);
  });
});

describe('approving and rejecting', () => {
  let w;
  before(async () => {
    w = await buildWorld('Ap');
    await f.fx.query("UPDATE `owner_account` SET `default_upi_vpa` = 'host@okbank' WHERE `id` = ?", [w.owner.accountId]);
  });
  after(f.cleanup);

  async function claim(tn, amount, extra = {}) {
    const { token } = await makeLink(w, tn.public_id);
    const n = utr();
    assert.equal((await send(token, { utrNumber: n, amount, ...extra })).status, 201);
    return { utr: n, sub: await findByUtr(w, n), token };
  }

  it('approving makes one upi payment (reference = UTR, paid on the IST day of the claim), oldest charge first, with a receipt', async () => {
    const tn = await lease(w, 1000000);
    const c = await claim(tn, 1500000);
    const res = await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, { note: 'checked in the app' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.submission.status, 'verified');
    assert.equal(res.body.allocated_paise, 1500000);
    assert.equal(res.body.credit_added_paise, 0);
    const p = res.body.payment;
    assert.equal(p.kind, 'rent');
    assert.equal(p.method, 'upi');
    assert.equal(p.reference, c.utr);
    assert.equal(p.amount_paise, 1500000);
    assert.equal(p.note, 'checked in the app');
    assert.ok(p.receipt_no >= 1);
    const stored = await submissionRow(c.sub.public_id);
    assert.equal(p.paid_on, ist.istDateOf(new Date(`${new Date(stored.submitted_at).toISOString()}`)), 'IST date of submitted_at');
    assert.equal(stored.status, 'verified');
    assert.equal(stored.decided_via, 'web');
    assert.ok(stored.decided_at && stored.decided_by_user_id && stored.payment_id);
    assert.equal(res.body.submission.payment.receipt_no, p.receipt_no);

    const d = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    const paid = d.ledger.charges.slice().reverse().map((x) => x.paid_paise);
    assert.deepEqual(paid, [1000000, 500000, 0], 'the oldest month in full, the next half');
    assert.equal((await w.o.get('/payment-submissions?status=verified')).body.submissions.some((s) => s.utr_number === c.utr), true);
    assert.equal((await findByUtr(w, c.utr)), undefined, 'gone from the waiting list');
    assert.equal((await f.http().get(`${API}/public/pay/${c.token}`)).body.outstanding_paise, 1500000, 'the pay page shows what is left');
  });

  it('an amount above what is owed keeps the rest as advance credit', async () => {
    const tn = await lease(w, 1000000);
    const c = await claim(tn, 3500000);
    const res = await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.allocated_paise, 3000000);
    assert.equal(res.body.credit_added_paise, 500000);
    assert.equal(res.body.credit_balance_paise, 500000);
  });

  it('the owner can approve a different amount than the tenant claimed', async () => {
    const tn = await lease(w, 1000000);
    const c = await claim(tn, 400000);
    const res = await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, { amount_paise: 250000 });
    assert.equal(res.status, 200);
    assert.equal(res.body.payment.amount_paise, 250000);
    assert.equal(res.body.submission.amount_paise, 400000, 'the claim itself is kept as it was sent');
    assert.equal(res.body.payment.amount_paise, 250000);
  });

  it('the typo guard says "amount looks too high" and leaves the claim waiting; confirm_large goes through', async () => {
    const tn = await lease(w, 1000000);
    const c = await claim(tn, 1000000);
    const big = await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, { amount_paise: 12000001 });
    assert.equal(big.status, 400);
    assert.deepEqual(big.body, { error: 'amount looks too high' });
    assert.equal((await submissionRow(c.sub.public_id)).status, 'pending_verification', 'nothing changed');
    const [pay] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tn.public_id]);
    assert.equal(Number(pay[0].c), 0);
    const ok = await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, { amount_paise: 12000001, confirm_large: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    for (const bad of [{ amount_paise: 0 }, { amount_paise: 1.5 }, { amount_paise: '100' }, { confirm_large: 'yes' }, { note: 5 }, { nope: 1 }, { status: 'verified' }]) {
      const fresh = await claim(await lease(w), 1000);
      assert.equal((await w.o.post(`/payment-submissions/${fresh.sub.public_id}/approve`, bad)).status, 400, JSON.stringify(bad));
    }
  });

  it('a second approve is 409 and records nothing more', async () => {
    const tn = await lease(w);
    const c = await claim(tn, 1000);
    assert.equal((await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, {})).status, 200);
    const again = await w.s.post(`/payment-submissions/${c.sub.public_id}/approve`, {});
    assert.equal(again.status, 409);
    const [pay] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tn.public_id]);
    assert.equal(Number(pay[0].c), 1);
    assert.equal((await w.o.post(`/payment-submissions/${c.sub.public_id}/reject`, { reason: 'too late' })).status, 409, 'a decided claim can not be rejected');
  });

  it('two approvals at once make exactly one payment and one receipt number', async () => {
    const tn = await lease(w);
    const c = await claim(tn, 5000);
    const results = await Promise.all([w.o, w.s, w.o, w.s].map((api) => api.post(`/payment-submissions/${c.sub.public_id}/approve`, {})));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409]);
    const [rows] = await f.fx.query('SELECT `receipt_no` FROM `payment` WHERE `owner_account_id` = ? AND `reference` = ?', [w.owner.accountId, c.utr]);
    assert.equal(rows.length, 1);
    const [dupes] = await f.fx.query('SELECT `receipt_no`, COUNT(*) AS c FROM `payment` WHERE `owner_account_id` = ? GROUP BY `receipt_no` HAVING c > 1', [w.owner.accountId]);
    assert.equal(dupes.length, 0, 'receipt numbers stay unique');
  });

  it('rejecting needs a reason of 3 to 200 characters, frees the UTR and keeps the money untouched', async () => {
    const tn = await lease(w);
    const c = await claim(tn, 5000);
    for (const bad of [{}, { reason: '' }, { reason: 'ab' }, { reason: '   a  ' }, { reason: 'x'.repeat(201) }, { reason: 5 }, { reason: 'fine', extra: 1 }]) {
      assert.equal((await w.o.post(`/payment-submissions/${c.sub.public_id}/reject`, bad)).status, 400, JSON.stringify(bad).slice(0, 40));
    }
    assert.equal((await submissionRow(c.sub.public_id)).status, 'pending_verification');
    const res = await w.s.post(`/payment-submissions/${c.sub.public_id}/reject`, { reason: '  Not received in the bank  ' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.submission.status, 'rejected');
    assert.equal(res.body.submission.reject_reason, 'Not received in the bank');
    assert.equal((await w.o.post(`/payment-submissions/${c.sub.public_id}/approve`, {})).status, 409, 'a rejected claim can not be approved');
    assert.equal((await w.o.post(`/payment-submissions/${c.sub.public_id}/reject`, { reason: 'again' })).status, 409);
    const [pay] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tn.public_id]);
    assert.equal(Number(pay[0].c), 0);
    assert.equal((await send(c.token, { utrNumber: c.utr, amount: 5000 })).status, 201, 'the same UTR can be sent again');
    assert.equal((await w.o.get('/payment-submissions?status=rejected')).body.submissions.some((s) => s.utr_number === c.utr && s.reject_reason), true);
  });

  it('audits approve and reject without tokens, hashes or file keys', async () => {
    const tn = await lease(w);
    const a = await claim(tn, 1000, { file: PNG });
    const r = await claim(await lease(w), 1000, { file: PNG });
    must(await w.o.post(`/payment-submissions/${a.sub.public_id}/approve`, {}), 200);
    must(await w.o.post(`/payment-submissions/${r.sub.public_id}/reject`, { reason: 'not mine' }), 200);
    const [rows] = await f.fx.query("SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` IN ('payment_submission.approve', 'payment_submission.reject') AND `entity_public_id` IN (?, ?)", [w.owner.accountId, a.sub.public_id, r.sub.public_id]);
    assert.equal(rows.length, 2);
    const text = JSON.stringify(rows);
    for (const secret of [a.token, r.token, a.utr, r.utr, (await submissionRow(a.sub.public_id)).screenshot_key, (await submissionRow(r.sub.public_id)).screenshot_key]) {
      assert.ok(!text.includes(secret), 'no secret in the trail');
    }
    assert.ok(rows.every((x) => x.actor_user_id), 'the deciding user is on the row');
  });
});

describe('the limits on the public routes', () => {
  let w;
  let tn;
  let token;
  before(async () => {
    w = await buildWorld('Rl');
    tn = await lease(w);
    token = (await makeLink(w, tn.public_id)).token;
  });
  after(f.cleanup);

  const mini = (limits) => {
    const a = express();
    a.use('/api/v1/public', createPublicRouter({ windowMs: 60000, ipMax: 1000, tokenMax: 1000, submitIpMax: 1000, submitTokenMax: 1000, ...limits }));
    return supertest(a);
  };

  it('limits the page per IP and per token with a 429, bad tokens included', async () => {
    const byIp = mini({ ipMax: 3 });
    for (let i = 0; i < 3; i += 1) assert.equal((await byIp.get(`/api/v1/public/pay/${'a'.repeat(43)}`)).status, 404);
    const blocked = await byIp.get(`/api/v1/public/pay/${token}`);
    assert.equal(blocked.status, 429);
    assert.deepEqual(blocked.body, { error: 'too many requests, please try again later' });

    const byToken = mini({ tokenMax: 2 });
    assert.equal((await byToken.get(`/api/v1/public/pay/${token}`)).status, 200);
    assert.equal((await byToken.get(`/api/v1/public/pay/${token}`)).status, 200);
    assert.equal((await byToken.get(`/api/v1/public/pay/${token}`)).status, 429);
    assert.equal((await byToken.get(`/api/v1/public/pay/${'b'.repeat(43)}`)).status, 404, 'another token has its own count');
  });

  it('limits submitting more strictly, per IP and per token', async () => {
    const byToken = mini({ submitTokenMax: 2 });
    const post = (api) => api.post(`/api/v1/public/pay/${token}/submissions`).field('utr', utr()).field('amount_paise', '100');
    assert.equal((await post(byToken)).status, 201);
    assert.equal((await post(byToken)).status, 201);
    assert.equal((await post(byToken)).status, 429);
    const byIp = mini({ submitIpMax: 1 });
    assert.equal((await post(byIp)).status, 201);
    assert.equal((await post(byIp)).status, 429);
  });

  it('the shipped defaults are stricter than the login limit', () => {
    const { RATE_LIMIT } = jestFreeEnv();
    assert.ok(RATE_LIMIT.publicSubmitIpMax < RATE_LIMIT.authMax);
    assert.ok(RATE_LIMIT.publicSubmitTokenMax < RATE_LIMIT.authMax);
    assert.ok(RATE_LIMIT.publicTokenMax <= RATE_LIMIT.authMax);
  });
});

// The defaults, read on a copy of the environment without the test overrides.
function jestFreeEnv() {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('RATE_LIMIT_')) delete env[k];
  const res = spawnSync(process.execPath, ['-e', "const {RATE_LIMIT}=require('./src/config/env');console.log(JSON.stringify({RATE_LIMIT}))"], { cwd: require('node:path').join(__dirname, '..'), env, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

describe('the screenshot_cleanup job', () => {
  let w;
  before(async () => {
    w = await buildWorld('Cl');
    await f.fx.query("UPDATE `owner_account` SET `default_upi_vpa` = 'host@okbank' WHERE `id` = ?", [w.owner.accountId]);
  });
  after(f.cleanup);

  it('deletes the file and the key 90 days after approval, 30 after rejection, never earlier, and is safe twice', async () => {
    const storage = getStorage();
    const make = async () => {
      const tn = await lease(w);
      const { token } = await makeLink(w, tn.public_id);
      const n = utr();
      assert.equal((await send(token, { utrNumber: n, file: PNG })).status, 201);
      const sub = await findByUtr(w, n);
      return { id: sub.public_id, key: (await submissionRow(sub.public_id)).screenshot_key };
    };
    const old = await make();       // approved 91 days ago
    const young = await make();     // approved 89 days ago
    const rejOld = await make();    // rejected 31 days ago
    const rejYoung = await make();  // rejected 29 days ago
    const waiting = await make();   // never decided
    must(await w.o.post(`/payment-submissions/${old.id}/approve`, {}), 200);
    must(await w.o.post(`/payment-submissions/${young.id}/approve`, {}), 200);
    must(await w.o.post(`/payment-submissions/${rejOld.id}/reject`, { reason: 'not received' }), 200);
    must(await w.o.post(`/payment-submissions/${rejYoung.id}/reject`, { reason: 'not received' }), 200);
    const age = (id, days) => f.fx.query('UPDATE `payment_submission` SET `decided_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) WHERE `public_id` = ?', [days, id]);
    await age(old.id, 91); await age(young.id, 89); await age(rejOld.id, 31); await age(rejYoung.id, 29);
    for (const s of [old, young, rejOld, rejYoung, waiting]) assert.equal(await storage.exists(s.key), true);

    const first = await cleanup.run({ ownerAccountId: w.owner.accountId });
    assert.equal(first.rows, 2);
    assert.equal(await storage.exists(old.key), false);
    assert.equal(await storage.exists(rejOld.key), false);
    for (const s of [young, rejYoung, waiting]) assert.equal(await storage.exists(s.key), true, 'too young to delete');
    assert.equal((await submissionRow(old.id)).screenshot_key, null);
    assert.equal((await submissionRow(old.id)).status, 'verified', 'the claim itself stays');
    assert.ok((await submissionRow(old.id)).utr_number);
    assert.equal((await w.o.get(`/payment-submissions/${old.id}/screenshot`)).status, 404);
    assert.equal((await w.o.get(`/payment-submissions/${old.id}`)).body.submission.has_screenshot, false);

    const second = await cleanup.run({ ownerAccountId: w.owner.accountId });
    assert.equal(second.rows, 0, 'a second run finds nothing');

    // a file that is already gone does not stop the job
    await storage.delete(young.key);
    await age(young.id, 100);
    assert.equal((await cleanup.run({ ownerAccountId: w.owner.accountId })).rows, 1);
    assert.equal((await submissionRow(young.id)).screenshot_key, null);
  });

  it('runs from the command line as a registered job', async () => {
    const { spawnSync } = require('node:child_process');
    const res = spawnSync(process.execPath, [require('node:path').join(__dirname, '..', 'src', 'jobs', 'run.js'), 'screenshot_cleanup'], {
      env: { ...process.env, JOB_MAX_ROWS: '1' }, encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^job=screenshot_cleanup status=ok rows=\d+ truncated=[01] /);
  });
});
