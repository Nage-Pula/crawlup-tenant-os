'use strict';

// WhatsApp gateway: connecting a number, API keys, POST /bsp/messages/send and the status webhook. Meta is stubbed at fetch.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, must, buildWorld } = require('./helpers/world');
const { processPayload } = require('../src/modules/whatsapp_webhook/webhook.service');
const sender = require('../src/modules/auth/whatsapp.sender');

const SEND = `${API}/bsp/messages/send`;
const run = String(Date.now());
const WABA = `77${run}`;
const PHONE = `88${run}`;
const CLIENT_TOKEN = 'client-token-abcdefghijklmnopqrstuvwxyz';

let realFetch;
let calls = [];
let refuse = null;
let seq = 0;
const json = (status, body) => ({ ok: status < 300, status, json: async () => body });
function stub() {
  realFetch = global.fetch;
  global.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method, path: u.pathname, auth: init.headers && init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
    if (u.pathname.endsWith('/phone_numbers')) return json(200, { data: [{ id: PHONE, display_phone_number: '+91 98765 00000', verified_name: 'Acme', quality_rating: 'GREEN', platform_type: 'CLOUD_API' }] });
    if (u.pathname.endsWith('/subscribed_apps')) return json(200, { success: true });
    if (u.pathname.endsWith('/messages')) {
      if (refuse && u.pathname.includes(refuse.phone)) return json(refuse.status, { error: { code: refuse.code, message: refuse.message } });
      seq += 1;
      return json(200, { messages: [{ id: `wamid.TEST${run}_${seq}` }] });
    }
    return json(200, { messaging_limit_tier: 'TIER_1K' });
  };
}

const status = (wamid, name, ts, extra = {}) => processPayload({ entry: [{ changes: [{ value: { statuses: [{ id: wamid, status: name, timestamp: String(ts), recipient_id: '919876543210', ...extra }] } }] }] });
const rowOf = async (wamid) => (await f.fx.query('SELECT * FROM `whatsapp_message_log` WHERE `wamid` = ?', [wamid]))[0][0];
const template = { to: '+91 98765 43210', template: { name: 'order_update', language: 'en_US', body: ['Asha', 42], buttons: [{ type: 'url', value: 'abc' }] } };
const post = (key, body) => f.http().post(SEND).set('Authorization', `Bearer ${key}`).send(body);

describe('WhatsApp gateway', () => {
  let a;
  let b;
  let key;
  let keyId;
  let connection;

  before(async () => {
    stub();
    a = await buildWorld('Bsp');
    b = await buildWorld('Bsq');
    const made = must(await a.o.post('/whatsapp/api-keys', { label: 'Server' }));
    key = made.body.secret;
    keyId = made.body.key.public_id;
  });
  after(async () => {
    global.fetch = realFetch;
    await f.cleanup();
    await f.closeAll();
  });

  it('treats the x-api-key header as a secret in logs and error reports', () => {
    assert.equal(require('../src/observability/scrub').scrub({ 'x-api-key': 'cup_live_abc' })['x-api-key'], '[redacted]');
  });

  it('shows a key once, stores only its hash, and never lists it again', async () => {
    assert.match(key, /^cup_live_[A-Za-z0-9_-]{32}$/);
    const [[row]] = await f.fx.query('SELECT * FROM `whatsapp_api_key` WHERE `public_id` = ?', [keyId]);
    assert.ok(!JSON.stringify(row).includes(key));
    assert.ok(!JSON.stringify(must(await a.o.get('/whatsapp/api-keys'), 200).body).includes(key));
  });

  it('refuses a send without a key, with a wrong key, and with a login token in place of a key', async () => {
    assert.equal((await f.http().post(SEND).send(template)).status, 401);
    assert.equal((await post(`cup_live_${'x'.repeat(32)}`, template)).status, 401);
    assert.equal((await post(a.ownerToken, template)).status, 401);
    assert.equal(calls.length, 0);
  });

  it('refuses to send before a number is connected (the platform number is never used by default)', async () => {
    const r = await post(key, template);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(calls.length, 0);
  });

  it('connects a number only when Meta lists it, stores the token encrypted and keeps other accounts out', async () => {
    const wrong = await a.o.post('/whatsapp/connections', { waba_id: WABA, phone_number_id: '1234567', access_token: CLIENT_TOKEN });
    assert.equal(wrong.status, 400);
    const res = must(await a.o.post('/whatsapp/connections', { waba_id: WABA, phone_number_id: PHONE, access_token: CLIENT_TOKEN }));
    connection = res.body.connection;
    assert.equal(connection.status, 'connected');
    assert.equal(connection.is_default, true);
    assert.equal(connection.messaging_limit_tier, 'TIER_1K');
    assert.ok(!JSON.stringify(res.body).includes(CLIENT_TOKEN));
    const [[row]] = await f.fx.query('SELECT `access_token_encrypted` AS t FROM `whatsapp_connected_account` WHERE `public_id` = ?', [connection.public_id]);
    assert.ok(row.t.startsWith('v1:') && !row.t.includes(CLIENT_TOKEN));
    assert.equal((await b.o.post('/whatsapp/connections', { waba_id: WABA, phone_number_id: PHONE, access_token: CLIENT_TOKEN })).status, 409);
    assert.equal((await b.o.del(`/whatsapp/connections/${connection.public_id}`)).status, 404);
  });

  it('sends a template from the account number with its token and logs it as queued', async () => {
    calls = [];
    const r = await post(key, template);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal(r.body.status, 'queued');
    assert.match(r.body.message_id, /^wamid\./);
    assert.ok(calls[0].path.endsWith(`/${PHONE}/messages`));
    assert.equal(calls[0].auth, `Bearer ${CLIENT_TOKEN}`);
    assert.equal(calls[0].body.to, '919876543210');
    assert.deepEqual(calls[0].body.template.components[1], { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'abc' }] });
    assert.equal((await rowOf(r.body.message_id)).status, 'queued');
  });

  it('accepts x-api-key, text and interactive messages, and rejects bad bodies before calling Meta', async () => {
    const r = await f.http().post(SEND).set('x-api-key', key).send({ to: '919876543210', type: 'text', text: { body: 'hello' } });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.equal((await post(key, { to: '919876543210', type: 'interactive', interactive: { type: 'button', body: { text: 'Pick' }, action: { buttons: [{ type: 'reply', reply: { id: 'a', title: 'A' } }] } } })).status, 202);
    calls = [];
    for (const bad of [{}, { to: '12' }, { to: '919876543210', type: 'image' }, { to: '919876543210', template: { name: 'Bad Name' } }, { ...template, extra: 1 }]) {
      assert.equal((await post(key, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await post(key, { ...template, from: '999999999' })).status, 404);
    assert.equal(calls.length, 0);
  });

  it('records a refusal from Meta as failed with its code', async () => {
    refuse = { phone: PHONE, status: 400, code: 132001, message: 'Template name does not exist in the translation' };
    const r = await post(key, template);
    refuse = null;
    assert.equal(r.status, 422);
    assert.equal(r.body.error_code, 132001);
    const [[row]] = await f.fx.query('SELECT * FROM `whatsapp_message_log` WHERE `public_id` = ?', [r.body.log_id]);
    assert.equal(row.status, 'failed');
    assert.equal(row.error_code, '132001');
  });

  it('moves a message sent -> delivered -> read and never backwards', async () => {
    const id = (await post(key, template)).body.message_id;
    await status(id, 'sent', 1760000000);
    assert.equal((await rowOf(id)).status, 'sent');
    await status(id, 'delivered', 1760000005);
    assert.equal((await rowOf(id)).status, 'delivered');
    await status(id, 'read', 1760000010, { pricing: { category: 'utility' } });
    await status(id, 'delivered', 1760000020);
    await status(id, 'sent', 1760000030);
    await status(id, 'failed', 1760000040, { errors: [{ code: 1, title: 'late' }] });
    const row = await rowOf(id);
    assert.equal(row.status, 'read');
    assert.equal(row.category, 'utility');
    assert.equal(row.error_code, null);
    assert.deepEqual([row.sent_at, row.delivered_at, row.read_at].map((d) => new Date(d).getTime() / 1000), [1760000000, 1760000005, 1760000010]);
  });

  it('records an asynchronous failure with its reason', async () => {
    const id = (await post(key, template)).body.message_id;
    await status(id, 'failed', 1760000000, { errors: [{ code: 131026, title: 'Message undeliverable' }] });
    const row = await rowOf(id);
    assert.deepEqual([row.status, row.error_code, row.error_reason], ['failed', '131026', 'Message undeliverable']);
  });

  it('reports counts, filters, pages and exports only the account own messages', async () => {
    const s = must(await a.o.get('/whatsapp/messages/stats'), 200).body;
    assert.equal(s.total, 6);
    assert.equal(s.total_sent, 4);
    assert.equal(s.failed, 2);
    assert.equal(s.read, 1);
    assert.equal(s.read_percent, 25);
    const failed = must(await a.o.get('/whatsapp/messages?status=failed'), 200).body;
    assert.equal(failed.items.length, 2);
    const first = must(await a.o.get('/whatsapp/messages?limit=4'), 200).body;
    assert.equal(must(await a.o.get(`/whatsapp/messages?limit=4&before=${first.next_cursor}`), 200).body.items.length, 2);
    const csv = must(await a.o.get('/whatsapp/messages/export'), 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.equal(csv.text.trim().split('\r\n').length, 7);
    assert.equal(must(await b.o.get('/whatsapp/messages/stats'), 200).body.total, 0);
    assert.equal((await a.o.get('/whatsapp/messages?status=nope')).status, 400);
  });

  it('routes the app own tenant messages through the host number, and falls back to the platform only when Meta refuses', async () => {
    const env = [process.env.WHATSAPP_ACCESS_TOKEN, process.env.WHATSAPP_PHONE_NUMBER_ID];
    process.env.WHATSAPP_ACCESS_TOKEN = 'platform-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '55555';
    try {
      const ctx = { ownerAccountId: a.owner.accountId };
      calls = [];
      assert.deepEqual(await sender.sendTenantLoginLink('+919876543210', { firstName: 'A', appUrl: 'https://x.test' }, ctx), { sent: true });
      assert.deepEqual(calls.map((c) => c.path.split('/').slice(-2)[0]), [PHONE]);
      refuse = { phone: PHONE, status: 400, code: 132001, message: 'no template' };
      calls = [];
      assert.deepEqual(await sender.sendTenantLoginLink('+919876543210', { firstName: 'A', appUrl: 'https://x.test' }, ctx), { sent: true });
      assert.deepEqual(calls.map((c) => c.path.split('/').slice(-2)[0]), [PHONE, '55555']);
      refuse = { phone: PHONE, status: 500, code: 1, message: 'oops' };
      calls = [];
      assert.equal((await sender.sendTenantLoginLink('+919876543210', { firstName: 'A', appUrl: 'https://x.test' }, ctx)).sent, false);
      assert.equal(calls.length, 1, 'no second send after an unclear failure');
    } finally {
      refuse = null;
      [process.env.WHATSAPP_ACCESS_TOKEN, process.env.WHATSAPP_PHONE_NUMBER_ID] = env.map((v) => v || '');
    }
  });

  it('keeps what arrives on a client number away from the CrawlUP tenant bot', async () => {
    const from = `9170${run.slice(-8)}`;
    await processPayload({ entry: [{ changes: [{ value: { metadata: { phone_number_id: PHONE }, messages: [{ from, type: 'text', text: { body: 'hi' } }] } }] }] });
    const [rows] = await f.fx.query('SELECT 1 FROM `whatsapp_last_inbound` WHERE `phone` = ?', [from]);
    assert.equal(rows.length, 0);
  });

  it('stops a revoked key and a disconnected number at once, and drops the token', async () => {
    must(await a.o.del(`/whatsapp/connections/${connection.public_id}`), 200);
    assert.equal((await post(key, template)).status, 409);
    const [[row]] = await f.fx.query('SELECT `access_token_encrypted` AS t, `status` FROM `whatsapp_connected_account` WHERE `public_id` = ?', [connection.public_id]);
    assert.deepEqual([row.t, row.status], [null, 'disconnected']);
    must(await a.o.del(`/whatsapp/api-keys/${keyId}`), 200);
    assert.equal((await post(key, template)).status, 401);
  });
});
