'use strict';

// WhatsApp Cloud API webhook: handshake, signature, status and inbound logging. Public: no login anywhere.
const crypto = require('crypto');
const { describe, it, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { f } = require('./helpers/world');

const URL = '/api/v1/whatsapp/webhook';
const TOKEN = 'verify-token-for-tests-9f3a';
const SECRET = 'app-secret-for-tests-77c1';
const WAMID = 'wamid.HBgMOTE5ODc2NTQzMjEwFQIAERgSQUJDREVGMDEyMzQ1Njc4OQA=';

const sign = (raw, secret = SECRET) => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const payload = (value) => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value }] }] });
const statusPayload = (status, extra = {}) => payload({ statuses: [{ id: WAMID, status, recipient_id: '919876543210', timestamp: '1760000000', ...extra }] });
const post = (raw, headers = {}) => { const r = f.http().post(URL).set('Content-Type', 'application/json'); for (const [k, v] of Object.entries(headers)) r.set(k, v); return r.send(raw); };

// The marker is unique per test so reruns and parallel files never see each other's rows.
async function waitFor(code, marker) {
  for (let i = 0; i < 30; i += 1) {
    const [rows] = await f.fx.query('SELECT * FROM `system_event_log` WHERE `event_code` = ? AND `message` LIKE ? ORDER BY `id` DESC', [code, `%${marker}%`]);
    if (rows.length) return rows;
    await sleep(100);
  }
  return [];
}

after(async () => {
  await f.fx.query("DELETE FROM `system_event_log` WHERE `source` = 'whatsapp' AND (`event_code` LIKE 'whatsapp.status.%' OR `event_code` LIKE 'whatsapp.inbound' OR `event_code` = 'whatsapp.webhook_bad_signature') AND `owner_account_id` IS NULL");
  delete process.env.WHATSAPP_VERIFY_TOKEN;
  delete process.env.WHATSAPP_APP_SECRET;
  await f.closeAll();
});

describe('WhatsApp webhook', () => {
  beforeEach(() => {
    process.env.WHATSAPP_VERIFY_TOKEN = TOKEN;
    process.env.WHATSAPP_APP_SECRET = SECRET;
  });

  it('GET handshake echoes the challenge as plain text when the token matches, and needs no login', async () => {
    const r = await f.http().get(URL).query({ 'hub.mode': 'subscribe', 'hub.verify_token': TOKEN, 'hub.challenge': '1158201444' });
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/plain/);
    assert.equal(r.text, '1158201444');
  });

  it('GET handshake is 403 for a wrong token, a wrong mode, a missing token, and never reveals the expected token', async () => {
    for (const q of [
      { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' },
      { 'hub.mode': 'unsubscribe', 'hub.verify_token': TOKEN, 'hub.challenge': '1' },
      { 'hub.mode': 'subscribe', 'hub.challenge': '1' },
      {},
    ]) {
      const r = await f.http().get(URL).query(q);
      assert.equal(r.status, 403);
      assert.ok(!JSON.stringify(r.body).includes(TOKEN) && !String(r.text).includes(TOKEN));
    }
  });

  it('GET handshake is 403 when no verify token is configured at all, even for an empty token', async () => {
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    const r = await f.http().get(URL).query({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' });
    assert.equal(r.status, 403);
  });

  it('POST with a valid signature answers 200 and logs a delivered status with a masked recipient', async () => {
    const raw = statusPayload('delivered');
    const r = await post(raw, { 'X-Hub-Signature-256': sign(raw) });
    assert.equal(r.status, 200);
    const rows = await waitFor('whatsapp.status.delivered', 'HBgMOTE5ODc2');
    assert.ok(rows.length >= 1);
    const row = rows[0];
    assert.equal(row.source, 'whatsapp');
    assert.equal(row.level, 'info');
    assert.equal(row.owner_account_id, null);
    assert.match(row.message, /delivered to \*\*\*3210/);
    assert.ok(!row.message.includes('919876543210') && !JSON.stringify(row.metadata_json).includes('919876543210'));
  });

  it('POST with a bad or missing signature is 401 and processes nothing when the app secret is set', async () => {
    const raw = statusPayload('read', { id: 'wamid.BADSIG_MARKER_01' });
    assert.equal((await post(raw, { 'X-Hub-Signature-256': sign(raw, 'wrong-secret') })).status, 401);
    assert.equal((await post(raw)).status, 401);
    assert.equal((await post(raw, { 'X-Hub-Signature-256': 'sha256=zz' })).status, 401);
    await sleep(300);
    const [rows] = await f.fx.query('SELECT 1 FROM `system_event_log` WHERE `message` LIKE ?', ['%BADSIG_MARKE%']);
    assert.equal(rows.length, 0);
  });

  it('a signature over a changed body does not verify (the raw bytes are what is signed)', async () => {
    const raw = statusPayload('sent', { id: 'wamid.TAMPER_MARKER_02' });
    const tampered = raw.replace('sent', 'read');
    assert.equal((await post(tampered, { 'X-Hub-Signature-256': sign(raw) })).status, 401);
  });

  it('without an app secret the POST is accepted unsigned', async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const raw = statusPayload('sent', { id: 'wamid.UNSIGNED_MARKER_03' });
    assert.equal((await post(raw)).status, 200);
    assert.equal((await waitFor('whatsapp.status.sent', 'UNSIGNED_MA')).length >= 1, true);
  });

  it('a failed status writes whatsapp.status.failed at level error with the Meta error code, title and detail', async () => {
    const raw = statusPayload('failed', {
      id: 'wamid.FAILED_MARKER_04',
      errors: [{ code: 131026, title: 'Message undeliverable', message: 'Message undeliverable', error_data: { details: 'Unable to deliver the message. Recipient may not be a valid WhatsApp user.' } }],
    });
    assert.equal((await post(raw, { 'X-Hub-Signature-256': sign(raw) })).status, 200);
    const rows = await waitFor('whatsapp.status.failed', 'FAILED_MARK');
    assert.ok(rows.length >= 1);
    const row = rows[0];
    assert.equal(row.level, 'error');
    assert.match(row.message, /131026/);
    assert.match(row.message, /Message undeliverable/);
    assert.match(row.message, /Recipient may not be a valid WhatsApp user/);
    const meta = typeof row.metadata_json === 'string' ? JSON.parse(row.metadata_json) : row.metadata_json;
    assert.equal(meta.error_code, 131026);
    assert.equal(meta.recipient, '***3210');
  });

  it('an inbound message logs whatsapp.inbound with a masked sender and no message text', async () => {
    const raw = payload({ messages: [{ from: '919123450987', id: 'wamid.INBOUND_MARKER_05', type: 'text', text: { body: 'my secret text 123456' } }] });
    assert.equal((await post(raw, { 'X-Hub-Signature-256': sign(raw) })).status, 200);
    const rows = await waitFor('whatsapp.inbound', '***0987');
    assert.ok(rows.length >= 1);
    const stored = JSON.stringify(rows[0]);
    assert.ok(!stored.includes('my secret text') && !stored.includes('919123450987') && !stored.includes('123456'));
    assert.match(rows[0].message, /inbound text message from \*\*\*0987/);
  });

  it('a malformed, empty or odd body never throws: always 200 (or 401 when signed wrong), never 5xx, no login needed', async () => {
    for (const raw of ['not json at all', '', '[]', 'null', '{"entry":"x"}', '{"entry":[null,{"changes":[null,{"value":{"statuses":[null,5,{"status":"failed","errors":"x"}],"messages":[null]}}]}]}']) {
      const r = await post(raw, { 'X-Hub-Signature-256': sign(raw) });
      assert.equal(r.status, 200, `body ${raw.slice(0, 30)}`);
    }
    const r = await f.http().post(URL).set('Content-Type', 'text/plain').set('X-Hub-Signature-256', sign('hello')).send('hello');
    assert.equal(r.status, 200);
    await sleep(200);
    assert.equal((await f.http().get('/health')).status, 200, 'the app is still up');
  });

  it('never logs the access token or the app secret', async () => {
    const raw = statusPayload('failed', { id: 'wamid.LEAK_MARKER_06', errors: [{ code: 190, title: 'Access token invalid', error_data: { details: 'token EAAB-live-token' } }] });
    await post(raw, { 'X-Hub-Signature-256': sign(raw) });
    const rows = await waitFor('whatsapp.status.failed', 'LEAK_MARK');
    assert.ok(rows.length >= 1);
    assert.ok(!JSON.stringify(rows).includes(SECRET) && !JSON.stringify(rows).includes(TOKEN));
  });
});
