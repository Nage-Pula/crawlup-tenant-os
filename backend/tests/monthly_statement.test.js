'use strict';

// Phase 4 monthly statement: the figures (rent collected, utility recovered and spent, pending dues, deposits held, NOI) per property, the JSON, CSV
// and PDF forms, owner only access, the WhatsApp send (stubbed) and the once a month job.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, call, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const sender = require('../src/modules/auth/whatsapp.sender');
const statements = require('../src/modules/reports/monthlyStatement.service');
const job = require('../src/jobs/monthly_statement');

const real = { configured: sender.whatsappConfigured, send: sender.sendMonthlyStatement };
const messages = [];
let configured = true; let sendOk = true;
let w; let other; let tenA; let tenB; let rent;
const URL = '/reports/monthly-statement';

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Ms');
  other = call(f.tokenFor(await f.createAccount({ name: 'Other Ms Co' })));
  const ta = await makeTenant(w.o);
  const tb = await makeTenant(w.o);
  tenA = await makeTenancy(w.o, ta.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01', deposit_expected_paise: 300000 });
  tenB = await makeTenancy(w.o, tb.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
  rent = tenA.rent_paise;

  must(await pay(w.o, tenA.public_id, { kind: 'deposit', amount_paise: 300000 }));
  const util = must(await w.o.patch(`/properties/${w.pg.propertyId}/utilities`, { accounts: [{ utility_type: 'electricity', room_id: w.pg.roomId, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' }] }), 200);
  const account = util.body.utility_accounts.find((u) => u.utility_type === 'electricity').public_id;
  const bill = must(await w.o.post(`/utility-accounts/${account}/readings`, { period_ym: '2026-03', curr_reading: 100, prev_reading: 0 })).body.bill.public_id;
  // 100 units at Rs 10 = Rs 1000, shared by the two tenants of the room: Rs 500 each
  must(await w.o.post(`/utility-bills/${bill}/distribute`, {}), 200);
  must(await pay(w.o, tenA.public_id, { kind: 'rent', amount_paise: rent + 50000 }));

  sender.whatsappConfigured = () => configured;
  sender.sendMonthlyStatement = async (phone, d) => { messages.push(d); return sendOk ? { sent: true } : { sent: false, error: true }; };
});

after(async () => {
  clock(null);
  Object.assign(sender, { whatsappConfigured: real.configured, sendMonthlyStatement: real.send });
  await f.closeAll();
});

describe('the figures', () => {
  it('adds up one property for March', async () => {
    const r = must(await w.o.get(`${URL}?month=2026-03&propertyId=${w.pg.propertyId}`), 200).body;
    assert.equal(r.month, '2026-03');
    assert.equal(r.month_label, 'March 2026');
    assert.equal(r.scope, 'property');
    assert.equal(r.properties.length, 1);
    const p = r.properties[0];
    assert.equal(p.property_id, w.pg.propertyId);
    assert.equal(p.rent_collected_paise, rent);
    assert.equal(p.utility_recovered_paise, 50000);
    assert.equal(p.utility_expenses_paise, 100000);
    assert.equal(p.maintenance_expenses_paise, 0);
    assert.equal(p.deposits_held_paise, 300000);
    // tenant B paid nothing: their rent (due March 1, overdue) and their Rs 500 share (due on the day it was added, today, so not yet overdue)
    assert.equal(p.pending_dues_paise, rent + 50000);
    assert.equal(p.overdue_dues_paise, rent);
    assert.equal(p.not_yet_due_paise, 50000);
    assert.equal(p.net_operating_income_paise, rent + 50000 - 100000);
    assert.deepEqual(r.totals.net_operating_income_paise, p.net_operating_income_paise);
    assert.ok(r.notes.length >= 4);
  });

  it('all properties: a property with nothing in it is a row of zeros, and the totals add up the rows', async () => {
    const r = must(await w.o.get(`${URL}?month=2026-03`), 200).body;
    assert.equal(r.scope, 'all');
    assert.equal(r.properties.length, 3);
    const empty = r.properties.find((p) => p.property_id === w.apt.propertyId);
    assert.equal(empty.net_operating_income_paise, 0);
    for (const k of ['rent_collected_paise', 'pending_dues_paise', 'deposits_held_paise', 'net_operating_income_paise']) {
      assert.equal(r.totals[k], r.properties.reduce((s, p) => s + p[k], 0), k);
    }
  });

  it('a month before anything happened, and the deposit held only counts what was paid by then', async () => {
    const r = must(await w.o.get(`${URL}?month=2026-02&propertyId=${w.pg.propertyId}`), 200).body.properties[0];
    assert.equal(r.rent_collected_paise, 0);
    assert.equal(r.utility_expenses_paise, 0);
    assert.equal(r.deposits_held_paise, 0);
  });

  it('a reversed payment is not counted', async () => {
    const extra = must(await pay(w.o, tenB.public_id, { kind: 'rent', amount_paise: 12345 })).body.payment.public_id;
    const before = (await w.o.get(`${URL}?month=2026-03&propertyId=${w.pg.propertyId}`)).body.properties[0].rent_collected_paise;
    assert.equal(before, rent + 12345);
    must(await w.o.post(`/payments/${extra}/reverse`, { reason: 'wrong entry' }), 200);
    assert.equal((await w.o.get(`${URL}?month=2026-03&propertyId=${w.pg.propertyId}`)).body.properties[0].rent_collected_paise, rent);
  });
});

describe('the files', () => {
  it('CSV: a header, a row per property, a total, notes, the right headers', async () => {
    const res = await f.http().get(`/api/v1${URL}?month=2026-03&format=csv`).set(f.auth(w.ownerToken));
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^text\/csv/);
    assert.match(res.headers['content-disposition'], /attachment; filename="statement-2026-03\.csv"/);
    const text = res.text;
    assert.ok(text.startsWith('﻿'));
    assert.match(text, /Monthly statement,March 2026/);
    assert.match(text, /Property,Rent collected \(INR\)/);
    assert.match(text, /\r\nTOTAL,/);
    assert.match(text, new RegExp(`Ms PG,${(rent / 100).toFixed(2)},500\\.00`));
  });

  it('CSV makes a property name that looks like a formula plain text', () => {
    const csv = statements.toCsv({
      month_label: 'March 2026', account_name: '=cmd()', period: { from: 'a', to: 'b' }, notes: [],
      properties: [{ property_name: '=HYPERLINK("x")', rent_collected_paise: 100, utility_recovered_paise: 0, pending_dues_paise: 0, overdue_dues_paise: 0, utility_expenses_paise: 0, maintenance_expenses_paise: 0, deposits_held_paise: 0, net_operating_income_paise: -250 }],
      totals: { rent_collected_paise: 100, utility_recovered_paise: 0, pending_dues_paise: 0, overdue_dues_paise: 0, utility_expenses_paise: 0, maintenance_expenses_paise: 0, deposits_held_paise: 0, net_operating_income_paise: -250 },
    });
    assert.match(csv, /'=cmd\(\)/);
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
    assert.match(csv, /,-2\.50\r\n/);
  });

  it('PDF: a real PDF, as an attachment, for one property and for all', async () => {
    for (const q of [`month=2026-03&propertyId=${w.pg.propertyId}&format=pdf`, 'month=2026-03&format=pdf']) {
      const res = await f.http().get(`/api/v1${URL}?${q}`).set(f.auth(w.ownerToken)).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-type'], 'application/pdf');
      assert.match(res.headers['content-disposition'], /attachment; filename="statement-2026-03\.pdf"/);
      assert.equal(res.body.subarray(0, 5).toString(), '%PDF-');
      assert.ok(res.body.length > 1500);
      assert.match(res.body.subarray(-16).toString(), /%%EOF/);
    }
  });

  it('refuses a bad month, a future month, a bad format, someone else\'s property, staff and no login', async () => {
    assert.equal((await w.o.get(`${URL}?month=2026-3`)).status, 400);
    assert.equal((await w.o.get(`${URL}?month=2026-04`)).status, 400);
    assert.equal((await w.o.get(`${URL}?month=2026-03&format=xls`)).status, 400);
    assert.equal((await other.get(`${URL}?month=2026-03&propertyId=${w.pg.propertyId}`)).status, 404);
    assert.equal((await w.o.get(`${URL}?month=2026-03&propertyId=${randomUUID()}`)).status, 404);
    assert.equal((await w.s.get(`${URL}?month=2026-03`)).status, 403);
    assert.equal((await f.http().get(`/api/v1${URL}`)).status, 401);
  });

  it('defaults to last month, and another account sees only its own (nothing)', async () => {
    assert.equal(must(await w.o.get(URL), 200).body.month, '2026-02');
    assert.equal(must(await other.get(`${URL}?month=2026-03`), 200).body.properties.length, 0);
  });
});

describe('WhatsApp', () => {
  it('the manual send tells the owner when it is not set up, and sends the summary when it is', async () => {
    configured = false;
    assert.deepEqual((await w.o.post(`${URL}/send-whatsapp`, { month: '2026-03' })).body, { month: '2026-03', sent: false, reason: 'not_configured' });
    configured = true;
    const ok = must(await w.o.post(`${URL}/send-whatsapp`, { month: '2026-03', propertyId: w.pg.propertyId }), 200).body;
    assert.deepEqual(ok, { month: '2026-03', sent: true });
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /Monthly statement for March 2026 \(Ms PG\)/);
    assert.match(messages[0].text, /Net operating income: Rs /);
    assert.equal(messages[0].month, 'March 2026');
    sendOk = false;
    assert.deepEqual((await w.o.post(`${URL}/send-whatsapp`, { month: '2026-03' })).body, { month: '2026-03', sent: false, reason: 'send_failed' });
    sendOk = true;
    assert.equal((await w.s.post(`${URL}/send-whatsapp`, {})).status, 403);
    assert.equal((await w.o.post(`${URL}/send-whatsapp`, { month: '2026-04' })).status, 400);
    assert.equal((await w.o.post(`${URL}/send-whatsapp`, { extra: 1 })).status, 400);
    assert.equal((await other.post(`${URL}/send-whatsapp`, { propertyId: w.pg.propertyId })).status, 404);
  });

  it('the monthly job sends once per account and month, and retries a failed one', async () => {
    messages.length = 0;
    await f.fx.query('DELETE FROM `statement_send_log` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    sendOk = false;
    let r = await job.run({ month: '2026-03', ownerAccountId: w.owner.accountId });
    assert.equal(r.rows, 0);
    assert.equal(r.extra.failed, 1);
    sendOk = true;
    r = await job.run({ month: '2026-03', ownerAccountId: w.owner.accountId });
    assert.equal(r.rows, 1);
    r = await job.run({ month: '2026-03', ownerAccountId: w.owner.accountId });
    assert.equal(r.rows, 0);
    assert.equal(r.extra.skipped, 1);
    assert.equal(messages.length, 2, 'the failed try and the one that went, not a third');
    const [logs] = await f.fx.query('SELECT * FROM `statement_send_log` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].status, 'sent');
    assert.equal(logs[0].trigger_kind, 'monthly_job');
    configured = false;
    assert.equal((await job.run({ month: '2026-03' })).extra.skipped, 'not_configured');
    configured = true;
  });
});
