'use strict';

// Phase 1 WhatsApp tenant bot: the text menu, the multi step complaint and vacate chats, the payment screenshot (media download and OCR are
// replaced, nothing leaves the machine), the owner switch and the activity card. Replies are captured from the sender, never sent.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const sender = require('../src/modules/auth/whatsapp.sender');
const media = require('../src/modules/whatsapp_bot/media');
const ocrClient = require('../src/modules/ocr/ocrClient');
const { processPayload } = require('../src/modules/whatsapp_webhook/webhook.service');
const { parseDateText } = require('../src/modules/whatsapp_bot/bot.service');

const URL = '/api/v1/whatsapp/webhook';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');

let w; let other; let tenant; let tenancy; let from; let strangerFrom; let otherFrom;
const sent = [];
const real = { text: sender.sendBotText, menu: sender.sendBotMenu, cta: sender.sendBotCtaUrl, scan: ocrClient.scan, download: media.download };
let scanResult;
const eventIds = [];

const digits = (p) => String(p).replace(/\D/g, '');
const wrap = (m) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [m] } }] }] });
function msg(fromDigits, extra) {
  const id = `wamid.test-${randomUUID()}`;
  eventIds.push(id);
  return { from: fromDigits, id, timestamp: '1760000000', ...extra };
}
const say = (body, fromDigits = from) => processPayload(wrap(msg(fromDigits, { type: 'text', text: { body } })));
const pick = (id, fromDigits = from) => processPayload(wrap(msg(fromDigits, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id, title: 'x' } } })));
const photo = (fromDigits = from) => processPayload(wrap(msg(fromDigits, { type: 'image', image: { id: 'MEDIA123', mime_type: 'image/png' } })));
const last = () => sent[sent.length - 1];
const botRows = async (action) => (await f.fx.query('SELECT * FROM `system_event_log` WHERE `owner_account_id` = ? AND `event_code` = ? ORDER BY `id`', [w.owner.accountId, `whatsapp.bot.${action}`]))[0];
const sessionOf = async (p = from) => (await f.fx.query('SELECT * FROM `whatsapp_bot_session` WHERE `phone` = ?', [p]))[0][0];

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Wb');
  other = await buildWorld('Wc');
  must(await w.o.patch('/account/me', { default_upi_vpa: 'rent.owner@okicici', payee_name: 'Sri Lakshmi PG' }), 200);
  tenant = await makeTenant(w.o, { name: 'Asha Rao' });
  tenancy = await makeTenancy(w.o, tenant.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  from = digits(tenant.phone);
  const stranger = await f.randomPhone();
  strangerFrom = `91${stranger}`;
  const ot = await makeTenant(other.o);
  await makeTenancy(other.o, ot.public_id, { room_id: other.apt.flatId, start_date: '2026-03-01' });
  otherFrom = digits(ot.phone);
  must(await w.o.put('/account/whatsapp-bot', { enabled: true }), 200);

  sender.sendBotText = async (to, text) => { sent.push({ to, text, kind: 'text' }); return { sent: true }; };
  sender.sendBotMenu = async (to, d) => { sent.push({ to, text: d.body, rows: d.rows.map((r) => r.id), kind: 'menu' }); return { sent: true }; };
  sender.sendBotCtaUrl = async (to, d) => { sent.push({ to, text: d.body, buttonText: d.buttonText, url: d.url, kind: 'cta' }); return { sent: true }; };
  media.download = async () => PNG;
  ocrClient.scan = async () => scanResult;
});

after(async () => {
  clock(null);
  Object.assign(sender, { sendBotText: real.text, sendBotMenu: real.menu, sendBotCtaUrl: real.cta });
  ocrClient.scan = real.scan;
  media.download = real.download;
  if (eventIds.length) await f.fx.query(`DELETE FROM \`webhook_event\` WHERE \`provider\` = 'whatsapp' AND \`external_id\` IN (${eventIds.map(() => '?').join(',')})`, eventIds);
  await f.fx.query('DELETE FROM `whatsapp_bot_session` WHERE `phone` IN (?, ?)', [from, otherFrom]);
  await f.closeAll();
});

beforeEach(async () => {
  sent.length = 0;
  scanResult = { available: false, reason: 'unreachable' };
  await f.fx.query('DELETE FROM `whatsapp_bot_session` WHERE `phone` = ?', [from]);
});

describe('who gets an answer', () => {
  it('answers a tenant of an account with the bot on, and nobody else', async () => {
    await say('hi', strangerFrom);
    await say('hi', otherFrom); // a real tenant, but that owner never switched the bot on
    assert.equal(sent.length, 0);
    await say('hi');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, `+${from}`);
  });

  it('is silent again once the owner switches the bot off', async () => {
    must(await w.o.put('/account/whatsapp-bot', { enabled: false }), 200);
    try { await say('hi'); assert.equal(sent.length, 0); } finally { must(await w.o.put('/account/whatsapp-bot', { enabled: true }), 200); }
  });

  it('does not answer the same WhatsApp message twice (Meta delivers at least once)', async () => {
    const m = msg(from, { type: 'text', text: { body: 'hello' } });
    await processPayload(wrap(m));
    await processPayload(wrap(m));
    assert.equal(sent.length, 1);
  });
});

describe('menu', () => {
  it('HI, HELLO, MENU and 0 each open the list with the five choices (Room Sync is the fifth), in any case', async () => {
    for (const word of ['HI', 'Hello', ' menu ', '0', 'hi!']) {
      sent.length = 0;
      await say(word);
      assert.equal(sent.length, 1, word);
      assert.equal(sent[0].kind, 'menu');
      assert.deepEqual(sent[0].rows, ['bot_pay', 'bot_receipt', 'bot_complaint', 'bot_vacate', 'bot_room']);
    }
  });

  it('is reachable through the real POST route, which answers 200 straight away', async () => {
    const r = await f.http().post(URL).set('Content-Type', 'application/json').send(JSON.stringify(wrap(msg(from, { type: 'text', text: { body: 'menu' } }))));
    assert.equal(r.status, 200);
    for (let i = 0; i < 30 && sent.length === 0; i += 1) await new Promise((res) => setTimeout(res, 100));
    assert.equal(sent[0] && sent[0].kind, 'menu');
  });

  it('Pay Rent / Dues shows what is owed and the owner UPI id', async () => {
    await pick('bot_pay');
    assert.match(last().text, /You owe Rs \d+\.\d\d/);
    assert.match(last().text, /rent\.owner@okicici \(Sri Lakshmi PG\)/);
    assert.match(last().text, /send the payment screenshot/);
  });

  it('Pay Dues goes with a one tap URL button that opens the pay page in UPI mode, and the link works', async () => {
    const owners = must(await w.o.post(`/tenancies/${tenancy.public_id}/pay-links`, {}), 201).body.pay_link.url;
    sent.length = 0;
    await pick('bot_pay');
    const cta = last();
    assert.equal(cta.kind, 'cta');
    assert.match(cta.buttonText, /^Pay Dues \u20B9[\d,]+$/);
    assert.ok(cta.buttonText.length <= 20);
    assert.match(cta.text, /rent\.owner@okicici/);
    const m = /^https:\/\/app\.test\.example\/owner\/pay\/([A-Za-z0-9_-]{43})\?intent=1$/.exec(cta.url);
    assert.ok(m, cta.url);
    const page = await f.http().get(`/api/v1/public/pay/${m[1]}`);
    assert.equal(page.status, 200);
    assert.match(page.body.upi_uri, /^upi:\/\/pay\?pa=rent\.owner@okicici/);
    assert.ok(page.body.outstanding_paise > 0);
    // The link the owner shared is a different link and still works.
    const ownerToken = owners.split('/pay/')[1];
    assert.equal((await f.http().get(`/api/v1/public/pay/${ownerToken}`)).status, 200);
    // Asking again replaces only the bot link.
    await pick('bot_pay');
    const again = /\/pay\/([A-Za-z0-9_-]{43})\?intent=1$/.exec(last().url)[1];
    assert.notEqual(again, m[1]);
    assert.equal((await f.http().get(`/api/v1/public/pay/${m[1]}`)).status, 404);
    assert.equal((await f.http().get(`/api/v1/public/pay/${again}`)).status, 200);
    assert.equal((await f.http().get(`/api/v1/public/pay/${ownerToken}`)).status, 200);
  });

  it('Pay Dues falls back to plain text when the button cannot be sent', async () => {
    const saved = sender.sendBotCtaUrl;
    sender.sendBotCtaUrl = async () => ({ sent: false, error: true });
    try {
      sent.length = 0;
      await pick('bot_pay');
      assert.equal(last().kind, 'text');
      assert.match(last().text, /You owe Rs/);
    } finally { sender.sendBotCtaUrl = saved; }
  });

  it('Upload Receipt asks for the screenshot, and a typed 2 does the same', async () => {
    await pick('bot_receipt');
    assert.match(last().text, /screenshot/);
    sent.length = 0;
    await say('2');
    assert.match(last().text, /screenshot/);
  });

  it('answers something it does not understand with a pointer to HI, and a document with a plain note', async () => {
    await say('what is the wifi password');
    assert.match(last().text, /Send HI/);
    await processPayload(wrap(msg(from, { type: 'audio', audio: { id: 'A1' } })));
    assert.match(last().text, /text messages and payment screenshots/);
  });
});

describe('Raise Complaint', () => {
  it('turns the next text message into a complaint request in the owner inbox, then forgets the step', async () => {
    await pick('bot_complaint');
    assert.equal((await sessionOf()).current_step, 'awaiting_complaint');
    await say('The tap in my bathroom is leaking since morning');
    assert.match(last().text, /complaint is noted \(ref TKT-\d{4,}\)/);
    assert.equal(await sessionOf(), undefined);

    const list = await w.o.get('/requests');
    assert.equal(list.status, 200);
    const hit = list.body.items.find((r) => r.body.includes('tap in my bathroom'));
    assert.ok(hit, 'the complaint is in the host Requests inbox');
    assert.equal(hit.type, 'complaint');
    assert.equal(hit.status, 'open');
    assert.equal(hit.tenant.name, 'Asha Rao');
    const detail = await w.o.get(`/requests/${hit.public_id}`);
    assert.equal(detail.body.messages[0].from, 'tenant');

    const rows = await botRows('complaint');
    assert.equal(rows.length >= 1, true);
    assert.ok(!rows.some((r) => String(r.message).includes('leaking')), 'the text of a complaint is never written to the log');
    const [[act]] = await f.fx.query("SELECT `summary` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'tenant_request.create' ORDER BY `id` DESC LIMIT 1", [w.owner.accountId]);
    assert.ok(act && !act.summary.includes('leaking'));

    sent.length = 0;
    await say('thanks');
    assert.match(last().text, /Send HI/);
    assert.equal((await w.o.get('/requests')).body.items.filter((r) => r.body === 'thanks').length, 0);
  });

  it('HI in the middle drops the step instead of filing "hi" as a complaint', async () => {
    await pick('bot_complaint');
    await say('hi');
    assert.equal(last().kind, 'menu');
    assert.equal(await sessionOf(), undefined);
  });

  it('refuses a message over 1000 characters and keeps waiting', async () => {
    await pick('bot_complaint');
    await say('x'.repeat(1001));
    assert.match(last().text, /under 1000/);
    assert.equal((await sessionOf()).current_step, 'awaiting_complaint');
  });
});

describe('Vacate Notice', () => {
  it('reads dates in the common shapes', () => {
    assert.equal(parseDateText('15/04/2026'), '2026-04-15');
    assert.equal(parseDateText('5-4-2026'), '2026-04-05');
    assert.equal(parseDateText('2026-04-15'), '2026-04-15');
    assert.equal(parseDateText('15 April 2026'), '2026-04-15');
    assert.equal(parseDateText('1st Apr 2026'), '2026-04-01');
    assert.equal(parseDateText('31/02/2026'), null);
    assert.equal(parseDateText('next week'), null);
  });

  it('logs the planned date as a vacate notice and tells the tenant', async () => {
    await pick('bot_vacate');
    await say('15/04/2026');
    assert.match(last().text, /move out on 2026-04-15/);
    assert.equal(await sessionOf(), undefined);
    const [[row]] = await f.fx.query("SELECT *, DATE_FORMAT(`planned_date`, '%Y-%m-%d') AS d FROM `vacate_notice` WHERE `owner_account_id` = ? ORDER BY `id` DESC LIMIT 1", [w.owner.accountId]);
    assert.equal(row.d, '2026-04-15');
    assert.equal(row.status, 'open');
    assert.equal(row.channel, 'whatsapp');
    const [[act]] = await f.fx.query("SELECT `summary` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'tenancy.vacate_notice' ORDER BY `id` DESC LIMIT 1", [w.owner.accountId]);
    assert.match(act.summary, /2026-04-15/);
  });

  it('asks again for a date it cannot read, a date in the past and a date over a year away, and files nothing', async () => {
    const [[before]] = await f.fx.query('SELECT COUNT(*) AS c FROM `vacate_notice` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    await pick('bot_vacate');
    for (const [text, re] of [['soon', /could not read/], ['01/03/2026', /already passed/], ['01/01/2029', /more than a year/]]) {
      await say(text);
      assert.match(last().text, re);
      assert.equal((await sessionOf()).current_step, 'awaiting_vacate_date');
    }
    const [[after2]] = await f.fx.query('SELECT COUNT(*) AS c FROM `vacate_notice` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.equal(after2.c, before.c);
  });
});

describe('payment screenshot', () => {
  const read = (over = {}) => ({ available: true, data: { utr_number: '412345678901', extracted_amount_paise: 450000, status_detected: 'success', upi_id: 'rent.owner@okicici', ...over } });
  const subs = async () => (await f.fx.query('SELECT * FROM `payment_submission` WHERE `owner_account_id` = ? ORDER BY `id`', [w.owner.accountId]))[0];

  it('files a pending claim from a screenshot sent at any time, logs it, and replies with the UTR and amount', async () => {
    scanResult = read();
    await photo();
    const rows = await subs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].channel, 'whatsapp');
    assert.equal(rows[0].status, 'pending_verification');
    assert.equal(rows[0].utr_number, '412345678901');
    assert.equal(Number(rows[0].amount_paise), 450000);
    assert.ok(rows[0].screenshot_key, 'the picture is kept for the owner');
    assert.match(last().text, /UTR: 412345678901/);
    assert.match(last().text, /Amount: Rs 4500\.00/);
    assert.match(last().text, /waiting for your host to confirm/);
    assert.ok(!/does not match|host's UPI id is/.test(last().text), 'the payee matches, no warning');

    const pend = await w.o.get('/payment-submissions');
    assert.equal(pend.body.submissions.length, 1);
    assert.equal(pend.body.submissions[0].channel, 'whatsapp');
    assert.equal(pend.body.submissions[0].tenant.name, 'Asha Rao');

    const ev = await botRows('receipt');
    assert.equal(ev.length, 1);
    assert.ok(!String(ev[0].message).includes('412345678901'), 'only the last 4 of the UTR are logged');
    assert.match(String(ev[0].message), /ending 8901/);
  });

  it('warns when the screenshot was paid to another UPI id', async () => {
    scanResult = read({ utr_number: '412345678902', upi_id: 'someone.else@oksbi' });
    await photo();
    assert.match(last().text, /someone\.else@oksbi.*rent\.owner@okicici/);
  });

  it('refuses a UTR that was already sent, and a screenshot of a failed payment', async () => {
    scanResult = read();
    await photo();
    assert.match(last().text, /already been sent/);
    assert.equal((await subs()).filter((s) => s.utr_number === '412345678901').length, 1);
    scanResult = read({ utr_number: '412345678903', status_detected: 'failed' });
    await photo();
    assert.match(last().text, /did not go through/);
    assert.equal((await subs()).some((s) => s.utr_number === '412345678903'), false);
  });

  it('asks for the UTR when it cannot be read, and files the claim from the typed UTR and amount', async () => {
    scanResult = { available: true, data: { utr_number: null, extracted_amount_paise: null, status_detected: 'unknown' } };
    await photo();
    assert.match(last().text, /could not read the 12 digit UTR/);
    assert.equal((await sessionOf()).current_step, 'awaiting_utr');
    await say('abc');
    assert.match(last().text, /12 digit UTR/);
    await say('412345678904 Rs 3500');
    const s = (await subs()).find((x) => x.utr_number === '412345678904');
    assert.ok(s, 'filed');
    assert.equal(Number(s.amount_paise), 350000);
    assert.ok(s.screenshot_key, 'the earlier picture is attached');
    assert.match(last().text, /UTR: 412345678904/);
    assert.equal(await sessionOf(), undefined);
  });

  it('still takes a claim when the OCR service is down, and notes the dues when no amount was typed', async () => {
    // A tenant may have only a few claims waiting at once, so the owner clears the earlier ones first.
    for (const p of (await w.o.get('/payment-submissions')).body.submissions) must(await w.o.post(`/payment-submissions/${p.public_id}/reject`, { reason: 'test cleanup' }), 200);
    scanResult = { available: false, reason: 'unreachable' };
    await photo();
    assert.equal((await sessionOf()).current_step, 'awaiting_utr');
    await say('412345678905');
    assert.match(last().text, /we could not read it, so this is what you owe/);
    assert.ok((await subs()).some((x) => x.utr_number === '412345678905'));
  });

  it('does not file anything when the picture cannot be downloaded', async () => {
    const was = media.download;
    media.download = async () => { throw new Error('media download failed: TimeoutError'); };
    try {
      const before = (await subs()).length;
      await photo();
      assert.match(last().text, /could not open that picture/);
      assert.equal((await subs()).length, before);
    } finally { media.download = was; }
  });

  it('the owner can approve a claim that came from WhatsApp like any other', async () => {
    const pend = await w.o.get('/payment-submissions');
    const one = pend.body.submissions[0];
    assert.ok(one, 'a claim from WhatsApp is waiting');
    assert.equal(one.channel, 'whatsapp');
    const ok = await w.o.post(`/payment-submissions/${one.public_id}/approve`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.submission.status, 'verified');
  });
});

describe('owner switch and activity card', () => {
  it('shows the switch and the recent bot activity, newest first, to the owner only', async () => {
    const r = await w.o.get('/account/whatsapp-bot');
    assert.equal(r.status, 200);
    assert.equal(r.body.enabled, true);
    assert.equal(typeof r.body.whatsapp_configured, 'boolean');
    assert.ok(r.body.activity.length > 0);
    assert.ok(r.body.activity.some((a) => a.action === 'complaint' && a.label === 'Raised a complaint'));
    assert.ok(r.body.activity.every((a) => !/leaking|412345678901/.test(a.message)));
    const ids = r.body.activity.map((a) => a.public_id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal((await w.s.get('/account/whatsapp-bot')).status, 403);
    assert.equal((await w.s.put('/account/whatsapp-bot', { enabled: true })).status, 403);
  });

  it('never shows another account\'s activity, and starts switched off', async () => {
    const r = await other.o.get('/account/whatsapp-bot');
    assert.equal(r.body.enabled, false);
    assert.equal(r.body.activity.length, 0);
  });

  it('validates the body and records the change in Activity', async () => {
    assert.equal((await w.o.put('/account/whatsapp-bot', { enabled: 'yes' })).status, 400);
    assert.equal((await w.o.put('/account/whatsapp-bot', { enabled: true, extra: 1 })).status, 400);
    assert.equal((await w.o.put('/account/whatsapp-bot', [])).status, 400);
    must(await w.o.put('/account/whatsapp-bot', { enabled: false }), 200);
    must(await w.o.put('/account/whatsapp-bot', { enabled: true }), 200);
    const [rows] = await f.fx.query("SELECT `summary` FROM `activity_log` WHERE `owner_account_id` = ? AND `summary` LIKE 'Turned the WhatsApp tenant bot%'", [w.owner.accountId]);
    assert.ok(rows.length >= 2);
  });
});
