'use strict';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock, pay } = require('./helpers/world');
const client = require('../src/modules/ocr/ocrClient');
const { maskIds, last4 } = require('../src/modules/ocr/mask');

// The OCR client is mocked: no Python and no OCR engine are needed here. The service itself has its own tests (ocr-service/tests).
const realScan = client.scan;
const realHealth = client.health;
let reply = null;
const calls = [];
client.scan = async (route, file) => {
  calls.push({ route, size: file.buffer.length });
  return typeof reply === 'function' ? reply(route) : reply;
};
const answer = (data) => { reply = { available: true, data }; };
const offline = () => { reply = { available: false, reason: 'unreachable' }; };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 32)]);
const FULL_AADHAAR = '432187659012';

const logs = [];
const origLog = { log: console.log, warn: console.warn, error: console.error };

after(async () => {
  client.scan = realScan;
  client.health = realHealth;
  clock(null);
  await f.closeAll();
});

describe('OCR scan routes', () => {
  let a;
  let b;
  let ob;
  let tenancy;
  let accountId;
  const send = (token, route, { file = PNG, name = 'x.png', fields = {} } = {}) => {
    let req = f.http().post(`${API}/ocr/${route}`).set(f.auth(token));
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return file ? req.attach('file', file, name) : req;
  };

  before(async () => {
    clock('2026-03-15');
    a = await buildWorld('Oc');
    b = await f.createAccount({ name: 'Other Owner Co' });
    ob = f.tokenFor(b);
    const tenant = await makeTenant(a.o);
    tenancy = await makeTenancy(a.o, tenant.public_id, { room_id: a.apt.flatId, start_date: '2026-03-01' });
    const util = must(await a.o.patch(`/properties/${a.pg.propertyId}/utilities`, { accounts: [{ utility_type: 'water', charge_method: 'govt', arrival: 'upload', consumer_no: '1234567890', split_rule: 'equal' }] }), 200);
    accountId = util.body.utility_accounts.find((u) => u.utility_type === 'water').public_id;
    for (const k of ['log', 'warn', 'error']) console[k] = (...args) => { logs.push(args.join(' ')); };
  });
  beforeEach(() => { calls.length = 0; logs.length = 0; });
  after(async () => {
    Object.assign(console, origLog);
    await f.cleanup();
  });

  it('scan-payment prefills the UTR and amount, scores the amount, and creates nothing', async () => {
    const due = tenancy.rent_paise;
    answer({ utr_number: '432198765012', extracted_amount_paise: due, status_detected: 'success', confidence: { utr_number: 0.9, overall: 0.9 }, raw_lines: ['Paid 4321 8765 9012'] });
    const counts = async () => (await f.count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ?', [a.owner.accountId])) + (await f.count('SELECT COUNT(*) FROM `payment_submission` WHERE `owner_account_id` = ?', [a.owner.accountId]));
    const before = await counts();
    const ok = await send(a.ownerToken, 'scan-payment', { fields: { tenancy_id: tenancy.public_id } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual({ ...ok.body, confidence: undefined }, { ocr_available: true, utr_number: '432198765012', amount_paise: due, status_detected: 'success', confidence: undefined, duplicate: false, amount_match: 'match', expected_amount_paise: due });
    assert.ok(!JSON.stringify(ok.body).includes('raw_lines'), 'raw text is not forwarded');
    answer({ utr_number: '432198765012', extracted_amount_paise: due + 100, status_detected: 'success' });
    const off = await send(a.staffToken, 'scan-payment', { fields: { tenancy_id: tenancy.public_id } });
    assert.equal(off.status, 200);
    assert.equal(off.body.amount_match, 'mismatch');
    const none = await send(a.ownerToken, 'scan-payment');
    assert.equal(none.body.amount_match, 'unknown');
    assert.equal(await counts(), before, 'a scan never records a payment or a submission');
  });

  it('flags a UTR already used by a payment or a claim of this account only', async () => {
    must(await pay(a.o, tenancy.public_id, { amount_paise: 1000, method: 'upi', reference: '111122223333' }));
    answer({ utr_number: '111122223333', extracted_amount_paise: 1000, status_detected: 'success' });
    assert.equal((await send(a.ownerToken, 'scan-payment')).body.duplicate, true, 'a payment reference');
    const link = must(await a.o.post(`/tenancies/${tenancy.public_id}/pay-links`, {})).body.pay_link.url;
    assert.equal((await f.http().post(`${API}/public/pay/${link.split('/pay/')[1]}/submissions`).send({ utr: '999988887777', amount_paise: 5000 })).status, 201);
    answer({ utr_number: '999988887777', extracted_amount_paise: 5000, status_detected: 'success' });
    assert.equal((await send(a.ownerToken, 'scan-payment')).body.duplicate, true, 'a pending claim');
    answer({ utr_number: '555566667777', extracted_amount_paise: 5000, status_detected: 'success' });
    assert.equal((await send(a.ownerToken, 'scan-payment')).body.duplicate, false, 'a new UTR');
    answer({ utr_number: '999988887777', extracted_amount_paise: 5000, status_detected: 'success' });
    assert.equal((await send(ob, 'scan-payment')).body.duplicate, false, 'another account never sees it');
  });

  it('a service that is down gives ocr_available false and never a 500, on every route', async () => {
    offline();
    const cases = [['scan-payment', {}], ['scan-id', {}], ['scan-bill', {}], ['scan-document', { tenancy_id: tenancy.public_id }]];
    for (const [route, fields] of cases) {
      const res = await send(a.ownerToken, route, { fields });
      assert.equal(res.status, 200, `${route} ${JSON.stringify(res.body)}`);
      assert.deepEqual(res.body, { ocr_available: false }, route);
    }
    const [[row]] = await f.fx.query('SELECT `agreement_text` FROM `tenancy` WHERE `public_id` = ?', [tenancy.public_id]);
    assert.equal(row.agreement_text, null, 'nothing is saved when the service is down');
  });

  it('the real client never throws: not configured, and unreachable', async () => {
    const file = { buffer: PNG };
    assert.deepEqual(await realScan.call(client, 'payment', file), { available: false, reason: 'not_configured' });
    const keep = { url: process.env.OCR_SERVICE_URL, key: process.env.OCR_INTERNAL_KEY };
    process.env.OCR_SERVICE_URL = 'http://127.0.0.1:1';
    process.env.OCR_INTERNAL_KEY = 'k';
    for (const m of ['../src/config/env', '../src/modules/ocr/ocrClient']) delete require.cache[require.resolve(m)];
    const fresh = require('../src/modules/ocr/ocrClient');
    const r = await fresh.scan('payment', file);
    assert.deepEqual(r, { available: false, reason: 'unreachable' });
    assert.equal(await fresh.health(), false);
    if (keep.url === undefined) delete process.env.OCR_SERVICE_URL; else process.env.OCR_SERVICE_URL = keep.url;
    if (keep.key === undefined) delete process.env.OCR_INTERNAL_KEY; else process.env.OCR_INTERNAL_KEY = keep.key;
    for (const m of ['../src/config/env', '../src/modules/ocr/ocrClient']) delete require.cache[require.resolve(m)];
  });

  it('scan-id returns only the last 4 and the name, even when the service hands over a full number', async () => {
    answer({ id_type: 'aadhaar', id_last4: FULL_AADHAAR, full_name: 'Ravi Kumar 4321 8765 9012', dob: '1994-03-14', confidence: { overall: 0.8 } });
    const res = await send(a.staffToken, 'scan-id');
    assert.equal(res.status, 200);
    assert.equal(res.body.id_proof_type, 'aadhaar');
    assert.equal(res.body.id_proof_last4, '9012');
    const blob = JSON.stringify(res.body);
    assert.ok(!blob.includes(FULL_AADHAAR) && !blob.includes('4321 8765') && !blob.includes('1994'), blob);
    assert.ok(!logs.join('\n').includes(FULL_AADHAAR), 'never in a log');
    answer({ id_type: 'unknown', id_last4: null, full_name: null });
    assert.deepEqual((await send(a.ownerToken, 'scan-id')).body, { ocr_available: true, id_proof_type: null, id_proof_last4: null, full_name: null, confidence: {} });
    assert.equal((await f.count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ? AND `id_last4` IS NOT NULL', [a.owner.accountId])), 0, 'a scan stores nothing');
  });

  it('scan-bill prefills the E1 bill fields', async () => {
    answer({ amount_paise: 214500, due_date: '2026-11-18', units: 245, consumer_no: '1234567890', biller_guess: 'BESCOM', confidence: { overall: 0.85 } });
    const res = await send(a.ownerToken, 'scan-bill', { file: PDF, name: 'bill.pdf', fields: { utility_account_id: accountId } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual({ ...res.body, confidence: undefined }, { ocr_available: true, amount_paise: 214500, due_date: '2026-11-18', period_ym: '2026-11', units: 245, consumer_no: '1234567890', biller_guess: 'BESCOM', confidence: undefined });
    assert.equal((await send(ob, 'scan-bill', { fields: { utility_account_id: accountId } })).status, 404, 'someone else\'s account');
  });

  it('scan-document masks ID numbers before saving, and the audit trail holds no text', async () => {
    answer({ text: `Agreement between A and B.\n\nTenant Aadhaar 4321 8765 9012, PAN ABCDE1234F, number ${FULL_AADHAAR}.`, confidence: { overall: 0.8 } });
    const res = await send(a.ownerToken, 'scan-document', { file: PDF, name: 'a.pdf', fields: { tenancy_id: tenancy.public_id } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.saved, true);
    const blob = JSON.stringify(res.body);
    assert.ok(!blob.includes('4321 8765') && !blob.includes('ABCDE1234F') && !blob.includes(FULL_AADHAAR), blob);
    const [[row]] = await f.fx.query('SELECT `agreement_text` FROM `tenancy` WHERE `public_id` = ?', [tenancy.public_id]);
    assert.ok(row.agreement_text.includes('9012') && !row.agreement_text.includes('4321 8765') && !row.agreement_text.includes('ABCDE1234F') && !row.agreement_text.includes(FULL_AADHAAR));
    const [acts] = await f.fx.query('SELECT `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ?', [a.owner.accountId, 'tenancy.document_text']);
    assert.equal(acts.length, 1);
    assert.ok(!JSON.stringify(acts).includes('Agreement between') && !JSON.stringify(acts).includes('9012'));
    const got = await a.o.get(`/tenancies/${tenancy.public_id}/document-text`);
    assert.equal(got.status, 200);
    assert.ok(got.body.text.includes('Agreement between') && !got.body.text.includes(FULL_AADHAAR));
    assert.equal((await call(ob).get(`/tenancies/${tenancy.public_id}/document-text`)).status, 404);
  });

  it('every route is isolated: a second owner gets 404 for the first owner\'s ids and nothing is saved', async () => {
    answer({ text: 'secret text', utr_number: '123412341234' });
    for (const [route, field, id] of [['scan-payment', 'tenancy_id', tenancy.public_id], ['scan-document', 'tenancy_id', tenancy.public_id], ['scan-bill', 'utility_account_id', accountId]]) {
      const res = await send(ob, route, { fields: { [field]: id } });
      assert.equal(res.status, 404, `${route} gave ${res.status}`);
    }
    assert.equal(calls.length, 0, 'the file never reaches the OCR service for an id that is not yours');
  });

  it('checks the file and the ids before calling the service', async () => {
    answer({});
    assert.equal((await send(a.ownerToken, 'scan-id', { file: null })).status, 400, 'no file');
    assert.equal((await send(a.ownerToken, 'scan-id', { file: Buffer.from('not a picture at all, sorry'), name: 'x.png' })).status, 400, 'bytes decide, not the name');
    assert.equal((await send(a.ownerToken, 'scan-payment', { file: PDF, name: 'x.pdf' })).status, 400, 'no PDF for a screenshot');
    assert.equal((await send(a.ownerToken, 'scan-id', { file: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]) })).status, 413, 'a picture over 5 MB');
    assert.equal((await send(a.ownerToken, 'scan-document', {})).status, 400, 'a tenancy is required');
    assert.equal((await send(a.ownerToken, 'scan-document', { fields: { tenancy_id: 'nope' } })).body.error, 'tenancy_id is invalid');
    assert.equal((await send(a.ownerToken, 'scan-bill', { fields: { utility_account_id: randomUUID() } })).status, 404);
    assert.equal(calls.length, 0);
  });

  it('status reports the health of the service', async () => {
    client.health = async () => true;
    assert.deepEqual((await a.s.get('/ocr/status')).body, { ocr_available: true });
    client.health = async () => false;
    assert.deepEqual((await a.o.get('/ocr/status')).body, { ocr_available: false });
  });
});

describe('masking and the migration', () => {
  it('masks Aadhaar, PAN and licence numbers to the last 4', () => {
    const out = maskIds(`A ${FULL_AADHAAR} B 4321-8765-9012 C ABCDE1234F D KA01 20110012345`);
    for (const full of [FULL_AADHAAR, '4321-8765', 'ABCDE1234F', '20110012345']) assert.ok(!out.includes(full), `${full} in ${out}`);
    assert.equal(last4('432187659012'), '9012');
    assert.equal(last4('abc'), null);
  });

  it('the OCR migration is a no-op the second time', () => {
    const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'db', 'migrate.js')], { encoding: 'utf8', env: process.env });
    const first = run();
    const second = run();
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /skipped: 0014_ocr\.sql/);
    assert.ok(!/applied:/.test(second.stdout), 'nothing applied the second time');
    assert.equal(first.status, 0);
  });
});
