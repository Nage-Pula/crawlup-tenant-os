'use strict';

// Rent reminders: POST /tenancies/:id/send-reminder and the daily rent_reminders job. Meta is never called: global fetch is replaced.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const pool = require('../src/db/pool');
const job = require('../src/jobs/rent_reminders');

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

describe('rent_reminders job', () => {
  let w; let a; let b; let c; let d;
  const phoneOf = async (t) => (await pool.query('SELECT te.phone FROM `tenant` te JOIN `tenancy` t ON t.tenant_id = te.id WHERE t.public_id = ?', [t.public_id]))[0][0].phone.replace(/^\+/, '');
  const run = () => job.run({ today: '2026-04-12', ownerAccountId: w.owner.accountId, batchSize: 2 });
  before(async () => {
    clock('2026-04-12');
    global.fetch = fakeFetch;
    w = await buildWorld('Rj');
    const mk = (unit, over) => makeTenant(w.o).then((t) => makeTenancy(w.o, t.public_id, unit, { start_date: '2026-04-01', ...over }));
    a = await mk({ bed_id: w.pg.bedA }, { due_day: 10 });
    b = await mk({ bed_id: w.pg.bedB }, { due_day: 20 });        // not due yet
    c = await mk({ bed_id: w.pg.bedC }, { due_day: 5 });          // overdue, will fail at Meta
    d = await mk({ room_id: w.apt.flatId }, { due_day: 12 });     // due today
  });
  after(f.cleanup);

  it('does nothing and says not_configured when WhatsApp is not set up', async () => {
    configure(false); calls = [];
    const r = await run();
    assert.deepEqual(r, { rows: 0, truncated: false, extra: { skipped: 'not_configured' } });
    assert.equal(calls.length, 0);
  });

  it('reminds tenancies due today or overdue only, carries on after a Meta failure, and never sends twice in a day', async () => {
    configure(true); calls = []; failPhones = new Set([await phoneOf(c)]);
    let r = await run();
    assert.equal(r.rows, 2, 'a and d');
    assert.equal(r.extra.failed, 1, 'c failed at Meta');
    assert.equal(calls.length, 3);
    const to = calls.map((x) => x.body.to);
    assert.ok(!to.includes(await phoneOf(b)), 'b is not due yet');
    assert.equal((await logRows(a.public_id))[0].status, 'sent');
    assert.equal((await logRows(a.public_id))[0].trigger_kind, 'daily_job');
    assert.equal((await logRows(c.public_id))[0].status, 'failed');
    assert.equal((await logRows(b.public_id)).length, 0);

    // Second run the same day: only the failed one is tried again.
    calls = [];
    r = await run();
    assert.equal(r.rows, 0);
    assert.deepEqual(calls.map((x) => x.body.to), [await phoneOf(c)]);

    // Meta recovers: c is sent, then a third run has nothing left to do.
    failPhones = new Set(); calls = [];
    r = await run();
    assert.equal(r.rows, 1);
    calls = [];
    r = await run();
    assert.deepEqual([r.rows, r.extra.candidates, calls.length], [0, 0, 0]);
  });

  it('a manual reminder earlier the same day keeps the job from sending again', async () => {
    configure(true); calls = []; failPhones = new Set();
    clock('2026-04-21');
    assert.equal((await w.o.post(`/tenancies/${b.public_id}/send-reminder`, {})).body.sent, true);
    await job.run({ today: '2026-04-21', ownerAccountId: w.owner.accountId });
    const bPhone = await phoneOf(b);
    assert.equal(calls.filter((x) => x.body.to === bPhone).length, 1, 'b was reminded once, by hand, and not again by the job');
  });
});
