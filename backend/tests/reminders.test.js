'use strict';

// Rent reminders: POST /tenancies/:id/send-reminder and the daily rent_reminders job. Meta is never called: global fetch is replaced.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const pool = require('../src/db/pool');
const job = require('../src/jobs/rent_reminders');
const { processPayload } = require('../src/modules/whatsapp_webhook/webhook.service');

const realFetch = global.fetch;
let calls = [];
let failPhones = new Set();
function fakeFetch(url, opts) {
  const body = JSON.parse(opts.body);
  calls.push({ url: String(url), body });
  if (failPhones.has(body.to)) return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: { code: 131000, message: 'nope' } }) });
  return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
}
const params = (c) => c.body.template.components[0].parameters.map((p) => p.text);
const configure = (on) => {
  process.env.WHATSAPP_ACCESS_TOKEN = on ? 'test-token' : '';
  process.env.WHATSAPP_PHONE_NUMBER_ID = on ? '1234567890' : '';
};
const logRows = async (tenancyPublicId) => (await pool.query(
  'SELECT l.status, l.trigger_kind, l.reminded_on FROM `rent_reminder_log` l JOIN `tenancy` t ON t.id = l.tenancy_id WHERE t.public_id = ?', [tenancyPublicId]))[0];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

after(async () => {
  clock(null);
  global.fetch = realFetch;
  configure(false);
  await f.closeAll();
});

describe('POST /tenancies/:id/send-reminder', () => {
  let w; let tn; let paid; let other;
  before(async () => {
    clock('2026-04-12');
    global.fetch = fakeFetch;
    w = await buildWorld('Rm');
    other = await buildWorld('Rn');
    tn = await makeTenancy(w.o, (await makeTenant(w.o, { name: 'Asha Rao' })).public_id, { bed_id: w.pg.bedA, start_date: '2026-04-01', due_day: 10 });
    paid = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-04-01', due_day: 10 });
    await pay(w.o, paid.public_id, { amount_paise: 900000 });
  });
  after(f.cleanup);

  it('answers not_configured, sends nothing and writes no log row when WhatsApp is not set up', async () => {
    configure(false); calls = [];
    const res = await w.o.post(`/tenancies/${tn.public_id}/send-reminder`, {});
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.sent, res.body.reason], [false, 'not_configured']);
    assert.equal(calls.length, 0);
    assert.equal((await logRows(tn.public_id)).length, 0);
  });

  it('sends the six ordered template variables, for staff too, and writes the log row', async () => {
    configure(true); calls = [];
    const res = await w.s.post(`/tenancies/${tn.public_id}/send-reminder`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.sent, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.template.name, 'rent_reminder_upi');
    const unit = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy.unit.label;
    assert.deepEqual(params(calls[0]), ['Asha Rao', 'Rs 9000.00', unit, 'Rm PG', '10 Apr 2026', '-']);
    const rows = await logRows(tn.public_id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(rows[0].trigger_kind, 'manual');
  });

  it('a Meta failure is a sent false reply, updates the log row and lands in system_event_log without personal data', async () => {
    configure(true); calls = [];
    const phone = (await pool.query('SELECT te.phone FROM `tenant` te JOIN `tenancy` t ON t.tenant_id = te.id WHERE t.public_id = ?', [tn.public_id]))[0][0].phone;
    failPhones = new Set([phone.replace(/^\+/, '')]);
    const res = await w.o.post(`/tenancies/${tn.public_id}/send-reminder`, {});
    failPhones = new Set();
    assert.deepEqual([res.body.sent, res.body.reason], [false, 'send_failed']);
    assert.equal((await logRows(tn.public_id))[0].status, 'failed', 'the same row (unique per tenancy and day) is updated');
    await sleep(300);
    const [ev] = (await pool.query("SELECT message, metadata_json FROM `system_event_log` WHERE `event_code` = 'whatsapp.reminder_send_failed' AND `owner_account_id` = ? ORDER BY `id` DESC LIMIT 1", [w.owner.accountId]))[0];
    assert.ok(ev, 'logged');
    assert.equal(typeof ev.metadata_json, 'object', 'JSON column reads back as an object');
    assert.ok(!JSON.stringify(ev).includes(phone.replace(/^\+/, '')), 'no phone number in the log');
  });

  it('says nothing_due for a paid tenancy, 404 for another owner, 404 for a bad id', async () => {
    configure(true); calls = [];
    { const r = (await w.o.post(`/tenancies/${paid.public_id}/send-reminder`, {})).body; assert.deepEqual([r.sent, r.reason], [false, 'nothing_due']); }
    assert.equal(calls.length, 0);
    assert.equal((await other.o.post(`/tenancies/${tn.public_id}/send-reminder`, {})).status, 404);
    assert.equal((await w.o.post('/tenancies/not-an-id/send-reminder', {})).status, 404, 'a malformed id is the same 404 as an unknown one');
    assert.equal((await f.http().post(`${API}/tenancies/${tn.public_id}/send-reminder`).send({})).status, 401);
  });
});

describe('rent_reminders job: the host schedule', () => {
  let w; let a; let b; let phoneA;
  const phoneOf = async (t) => (await pool.query('SELECT te.phone FROM `tenant` te JOIN `tenancy` t ON t.tenant_id = te.id WHERE t.public_id = ?', [t.public_id]))[0][0].phone.replace(/^\+/, '');
  // IST wall clock to a Date: ist('2026-04-07 09:05') is 03:35 UTC.
  const ist = (text) => { const [d, h] = text.split(' '); return new Date(new Date(`${d}T${h}:00Z`).getTime() - 330 * 60 * 1000); };
  const run = (at) => job.run({ now: ist(at), ownerAccountId: w.owner.accountId });
  const slots = async (t) => (await pool.query('SELECT s.slot_key, s.status FROM `rent_reminder_slot` s JOIN `tenancy` t ON t.id = s.tenancy_id WHERE t.public_id = ? ORDER BY s.id', [t.public_id]))[0].map((r) => `${r.slot_key}:${r.status}`);
  const lead = (c) => c.body.template.components[0].parameters[1].text;
  before(async () => {
    clock('2026-04-12');
    global.fetch = fakeFetch;
    process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME = 'crawlup_pay_request_v2';
    w = await buildWorld('Rj');
    must(await w.o.patch('/account/me', { default_upi_vpa: 'rent.owner@okicici', payee_name: 'Sri PG' }), 200);
    const mk = (unit, over) => makeTenant(w.o).then((t) => makeTenancy(w.o, t.public_id, unit, { start_date: '2026-04-01', ...over }));
    a = await mk({ bed_id: w.pg.bedA }, { due_day: 10 });
    b = await mk({ bed_id: w.pg.bedB }, { due_day: 10 });
    phoneA = await phoneOf(a);
    // b has paid everything, so only a is ever reminded
    must(await w.o.post(`/tenancies/${b.public_id}/payments`, { kind: 'rent', amount_paise: 900000, method: 'cash' }));
  });
  after(async () => { delete process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME; await f.cleanup(); });

  it('does nothing and says not_configured when WhatsApp is not set up', async () => {
    configure(false); calls = [];
    assert.deepEqual(await run('2026-04-07 09:05'), { rows: 0, truncated: false, extra: { skipped: 'not_configured' } });
    assert.equal(calls.length, 0);
  });

  it('the default schedule: 3 days and 1 day before, then 4 messages in the 72 hours from the due date, each once, a missed slot is not sent late, nothing after', async () => {
    configure(true); calls = [];
    assert.equal((await run('2026-04-06 09:05')).rows, 0, 'too early for the first reminder');
    assert.equal((await run('2026-04-07 09:05')).rows, 1, '3 days before');
    assert.match(lead(calls[0]), /due in 3 days/);
    assert.equal(calls[0].body.to, phoneA);
    assert.equal(calls.length, 1);
    assert.equal((await run('2026-04-07 09:40')).rows, 0, 'never twice for one slot');
    assert.equal((await run('2026-04-09 09:05')).rows, 1);
    assert.match(lead(calls[1]), /due tomorrow/);
    assert.equal((await run('2026-04-10 09:05')).rows, 1, 'due date 9am');
    assert.match(lead(calls[2]), /due today/);
    assert.equal((await run('2026-04-10 16:30')).rows, 0, 'the 9am slot was missed by more than 6 hours: nothing late, and 6pm is not yet');
    assert.equal((await run('2026-04-10 18:10')).rows, 1, 'due date 6pm');
    assert.equal((await run('2026-04-11 12:10')).rows, 1, 'next day 12 noon');
    assert.equal((await run('2026-04-12 12:10')).rows, 1, 'day after, 12 noon: the 4th and last');
    assert.match(lead(calls[calls.length - 1]), /last reminder/);
    assert.equal((await run('2026-04-13 09:05')).rows, 0, 'nothing after the 72 hours unless the host asked for a daily nudge');
    assert.deepEqual(await slots(a), ['pre3:sent', 'pre1:sent', 'due0:sent', 'due1:sent', 'due2:sent', 'due3:sent']);
    assert.equal((await slots(b)).length, 0, 'a paid tenancy is never reminded');
    // the template never carries the UPI id and has the Please Pay payload
    for (const c of calls) {
      assert.ok(!JSON.stringify(c.body).includes('okicici'));
      assert.match(c.body.template.components.find((x) => x.sub_type === 'quick_reply').parameters[0].payload, /^payreq:/);
    }
  });

  it('the host chooses: 6 messages, one pre day, a daily nudge after; reminders off sends nothing', async () => {
    must(await w.o.patch('/account/me', { reminder_pre_days: [2], reminder_due_count: 6, reminder_after_daily: true }), 200);
    await pool.query('DELETE FROM `rent_reminder_slot`'); calls = [];
    assert.equal((await run('2026-04-07 09:05')).rows, 0, '3 days before is no longer a reminder');
    assert.equal((await run('2026-04-08 09:05')).rows, 1, '2 days before');
    const times = ['2026-04-10 09:05', '2026-04-10 18:05', '2026-04-11 09:05', '2026-04-11 18:05', '2026-04-12 09:05', '2026-04-12 18:05'];
    for (const at of times) assert.equal((await run(at)).rows, 1, at);
    assert.equal((await run('2026-04-13 09:05')).rows, 1, 'then one a day');
    assert.match(lead(calls[calls.length - 1]), /overdue/);
    assert.equal((await run('2026-04-13 09:50')).rows, 0, 'once a day');
    assert.equal((await run('2026-04-14 09:05')).rows, 1);
    must(await w.o.patch('/account/me', { reminder_enabled: false }), 200);
    calls = [];
    assert.equal((await run('2026-04-15 09:05')).rows, 0);
    assert.equal(calls.length, 0);
    must(await w.o.patch('/account/me', { reminder_enabled: true, reminder_pre_days: [3, 1], reminder_due_count: 4, reminder_after_daily: false }), 200);
  });

  it('when the tenant writes back, the host is told and the reminders pause for a day', async () => {
    await pool.query('DELETE FROM `rent_reminder_slot`'); calls = [];
    assert.equal((await run('2026-04-10 09:05')).rows, 1);
    const reply = async (m) => processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ from: phoneA, id: `wamid.r-${Math.random()}`, timestamp: '1760000000', ...m }] } }] }] });
    await reply({ type: 'text', text: { body: 'I will pay tomorrow morning' } });
    const bell = (await pool.query("SELECT `title`, `body` FROM `owner_notification` WHERE `account_id` = ? ORDER BY id DESC LIMIT 1", [w.owner.accountId]))[0][0];
    assert.equal(bell.title, 'Tenant replied to a rent reminder');
    assert.match(bell.body, /I will pay tomorrow morning/);
    const before = calls.length;
    assert.equal((await run('2026-04-10 18:05')).rows, 0, 'paused: the host is talking to the tenant now');
    await pool.query("UPDATE `rent_reminder_slot` SET `replied_at` = '2020-01-01 00:00:00'");
    assert.equal((await run('2026-04-10 18:05')).rows, 1, 'a day later the schedule carries on');
    assert.ok(calls.length > before);
    // a stranger's message tells the host nothing
    const n0 = (await pool.query('SELECT COUNT(*) AS c FROM `owner_notification` WHERE `account_id` = ?', [w.owner.accountId]))[0][0].c;
    await processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ from: '919000099999', id: `wamid.s-${Math.random()}`, timestamp: '1760000000', type: 'text', text: { body: 'hello' } }] } }] }] });
    assert.equal((await pool.query('SELECT COUNT(*) AS c FROM `owner_notification` WHERE `account_id` = ?', [w.owner.accountId]))[0][0].c, n0);
  });
});
