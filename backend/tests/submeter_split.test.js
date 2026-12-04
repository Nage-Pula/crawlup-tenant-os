'use strict';

// Phase 3 smart sub meter: scan (OCR stubbed, nothing leaves the machine), the previous reading fetched for the room, the equal and the by days split
// (exact to the paisa), the charges that reach the tenants' ledgers, the optional WhatsApp notice, and the refusals.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, call, must, buildWorld, makeTenant, makeTenancy, chargeRows, clock } = require('./helpers/world');
const ocrClient = require('../src/modules/ocr/ocrClient');
const sender = require('../src/modules/auth/whatsapp.sender');
const submeter = require('../src/modules/utilities/submeter.service');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const real = { scan: ocrClient.scan, notice: sender.sendUtilityBillNotice };
let scanResult; let w; let other; let ta; let tb; let tenA; let tenB;
const notices = [];

const scan = (api, room, extra = {}) => {
  const req = f.http().post('/api/v1/utilities/submeter/scan').set(f.auth(api === w.s ? w.staffToken : w.ownerToken));
  req.field('room_id', room);
  for (const [k, v] of Object.entries(extra)) req.field(k, v);
  return req.attach('photo', PNG, 'meter.png');
};
const bill = (body, api = w.o) => api.post('/utilities/submeter/bill', body);

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Sm');
  other = call(f.tokenFor(await f.createAccount({ name: 'Other Sm Co' })));
  ta = await makeTenant(w.o, { name: 'Asha' });
  tb = await makeTenant(w.o, { name: 'Bala' });
  tenA = await makeTenancy(w.o, ta.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  tenB = await makeTenancy(w.o, tb.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-11' });
  ocrClient.scan = async () => scanResult;
  sender.sendUtilityBillNotice = async (phone, d) => { notices.push(d); return { sent: true }; };
});

after(async () => {
  clock(null);
  ocrClient.scan = real.scan;
  sender.sendUtilityBillNotice = real.notice;
  await f.closeAll();
});

beforeEach(() => { notices.length = 0; scanResult = { available: true, data: { reading_kwh: 1250, confidence: 0.93 } }; });

describe('the split maths', () => {
  it('shares add up to the total exactly, equal and by days', () => {
    for (const total of [1, 7, 100, 200000, 1234567]) {
      for (const weights of [[1, 1], [1, 1, 1], [31, 21], [31, 21, 5], [7, 0, 3]]) {
        const parts = submeter.splitTotal(total, weights);
        assert.equal(parts.reduce((s, x) => s + x, 0), total, `${total} over ${weights}`);
        assert.ok(parts.every((p) => p >= 0));
      }
    }
    assert.deepEqual(submeter.splitTotal(200000, [31, 21]), [119231, 80769]);
  });

  it('counts the days a tenancy lives in the month', () => {
    assert.equal(submeter.stayDays('2026-03-01', '2026-03'), 31);
    assert.equal(submeter.stayDays('2026-02-10', '2026-03'), 31);
    assert.equal(submeter.stayDays('2026-03-11', '2026-03'), 21);
    assert.equal(submeter.stayDays('2026-03-31', '2026-03'), 1);
  });
});

describe('scan', () => {
  it('reads the meter and asks for the first previous reading', async () => {
    const r = must(await scan(w.o, w.pg.roomId), 200).body;
    assert.equal(r.reading_kwh, 1250);
    assert.equal(r.confidence, 0.93);
    assert.equal(r.low_confidence, false);
    assert.equal(r.previous_reading, null);
    assert.equal(r.needs_previous_reading, true);
    assert.equal(r.period_ym, '2026-03');
    assert.equal(r.room.public_id, w.pg.roomId);
    const [[row]] = await f.fx.query('SELECT * FROM `submeter_reading` WHERE `public_id` = ?', [r.scan_id]);
    assert.equal(row.status, 'scanned');
    assert.equal(row.ocr_reading, 1250);
    assert.ok(row.photo_path);
  });

  it('flags a shaky read, and still works when OCR is down (the person types the number)', async () => {
    scanResult = { available: true, data: { reading_kwh: 88, confidence: 0.4 } };
    assert.equal(must(await scan(w.o, w.pg.roomId), 200).body.low_confidence, true);
    scanResult = { available: false, reason: 'unreachable' };
    const r = must(await scan(w.o, w.pg.roomId), 200).body;
    assert.equal(r.ocr_available, false);
    assert.equal(r.reading_kwh, null);
    assert.ok(r.scan_id);
    scanResult = { available: true, data: { reading_kwh: null, confidence: 0 } };
    assert.equal(must(await scan(w.o, w.pg.roomId), 200).body.reason, 'no_reading_found');
  });

  it('refuses a missing photo, a non picture, a bad room, a stranger\'s room and a field it does not know', async () => {
    const noPhoto = await f.http().post('/api/v1/utilities/submeter/scan').set(f.auth(w.ownerToken)).field('room_id', w.pg.roomId);
    assert.equal(noPhoto.status, 400);
    const text = await f.http().post('/api/v1/utilities/submeter/scan').set(f.auth(w.ownerToken)).field('room_id', w.pg.roomId).attach('photo', Buffer.from('not a picture'), 'x.png');
    assert.equal(text.status, 400);
    assert.equal((await scan(w.o, 'nope')).status, 400);
    assert.equal((await scan(w.o, randomUUID())).status, 404);
    const stranger = await f.http().post('/api/v1/utilities/submeter/scan').set(f.auth(f.tokenFor(await f.createAccount({ name: 'S Co' })))).field('room_id', w.pg.roomId).attach('photo', PNG, 'm.png');
    assert.equal(stranger.status, 404);
    assert.equal((await scan(w.o, w.pg.roomId, { period_ym: '2026-13' })).status, 400);
    assert.equal((await scan(w.o, w.pg.roomId, { owner_account_id: '1' })).body.error, 'field not allowed: owner_account_id');
  });
});

describe('bill', () => {
  let s1;

  it('dry run shows the equal and the by days split without charging anything', async () => {
    s1 = must(await scan(w.o, w.pg.roomId), 200).body;
    const eq = must(await bill({ scan_id: s1.scan_id, current_reading: 1250, previous_reading: 1000, rate_per_unit: 8, dry_run: true }), 200).body;
    assert.equal(eq.units_consumed, 250);
    assert.equal(eq.rate_per_unit_paise, 800);
    assert.equal(eq.total_amount_paise, 200000);
    assert.deepEqual(eq.shares.map((x) => x.amount_paise), [100000, 100000]);
    const pro = must(await bill({ scan_id: s1.scan_id, current_reading: 1250, previous_reading: 1000, rate_per_unit: 8, split_mode: 'prorata', dry_run: true }), 200).body;
    assert.deepEqual(pro.shares.map((x) => x.days), [31, 21]);
    assert.deepEqual(pro.shares.map((x) => x.amount_paise), [119231, 80769]);
    assert.equal(pro.shares.reduce((s, x) => s + x.amount_paise, 0), 200000);
    assert.equal((await chargeRows(tenA.public_id, "AND `kind` = 'utility'")).length, 0);
    const [[row]] = await f.fx.query('SELECT `status` FROM `submeter_reading` WHERE `public_id` = ?', [s1.scan_id]);
    assert.equal(row.status, 'scanned');
  });

  it('refuses a reading below the previous one, no units, no first previous reading, a bad rate and a stranger\'s scan', async () => {
    const base = { scan_id: s1.scan_id, current_reading: 1250, previous_reading: 1000, rate_per_unit: 8, dry_run: true };
    assert.equal((await bill({ ...base, current_reading: 900 })).status, 400);
    assert.equal((await bill({ ...base, current_reading: 1000 })).status, 409);
    const { previous_reading, ...noPrev } = base;
    assert.equal((await bill(noPrev)).status, 400);
    assert.equal((await bill({ ...base, rate_per_unit: 0 })).status, 400);
    assert.equal((await bill({ ...base, rate_per_unit: '8.555' })).status, 400);
    assert.equal((await bill({ ...base, split_mode: 'random' })).status, 400);
    assert.equal((await bill({ ...base, notify: 'yes' })).status, 400);
    assert.equal((await bill(base, other)).status, 404);
    assert.equal((await bill({ ...base, scan_id: randomUUID() })).status, 404);
  });

  it('posts the bill in one go: utility charges for each tenant by days, the scan marked billed, the bill in Bills', async () => {
    const r = must(await bill({ scan_id: s1.scan_id, current_reading: 1250, previous_reading: 1000, rate_per_unit: 8, split_mode: 'prorata', notify: true }), 200).body;
    assert.equal(r.dry_run, false);
    assert.equal(r.total_charged_paise, 200000);
    assert.deepEqual(r.notified, { requested: true, sent: 2, failed: 0, skipped: null });
    assert.deepEqual(notices.map((n) => n.amountFormatted).sort(), ['Rs 1192.31', 'Rs 807.69']);
    const a = await chargeRows(tenA.public_id, "AND `kind` = 'utility'");
    const b = await chargeRows(tenB.public_id, "AND `kind` = 'utility'");
    assert.deepEqual([Number(a[0].amount_paise), Number(b[0].amount_paise)], [119231, 80769]);
    const [[row]] = await f.fx.query('SELECT * FROM `submeter_reading` WHERE `public_id` = ?', [s1.scan_id]);
    assert.equal(row.status, 'billed');
    assert.equal(row.units_consumed, 250);
    assert.equal(Number(row.total_amount_paise), 200000);
    assert.equal(row.split_mode, 'prorata');
    assert.ok(row.utility_bill_id && row.billed_at);
    const shown = must(await w.o.get(`/utility-bills/${r.utility_bill_id}`), 200).body;
    assert.equal(shown.bill.status, 'distributed');
    assert.equal(shown.bill.units, 250);
    assert.equal((await bill({ scan_id: s1.scan_id, current_reading: 1250, previous_reading: 1000, rate_per_unit: 8 })).status, 409, 'a scan is billed once');
  });

  it('the next scan of the room already knows the previous reading, and staff can bill it equally', async () => {
    clock('2026-04-15');
    const s2 = must(await scan(w.s, w.pg.roomId), 200).body;
    assert.equal(s2.period_ym, '2026-04');
    assert.equal(s2.previous_reading, 1250);
    assert.equal(s2.previous_period_ym, '2026-03');
    assert.equal(s2.needs_previous_reading, false);
    assert.equal(s2.rate_per_unit, 8);
    assert.equal((await bill({ scan_id: s2.scan_id, current_reading: 1240, rate_per_unit: 8 })).status, 400);
    assert.equal((await bill({ scan_id: s2.scan_id, current_reading: 1300, previous_reading: 1111, rate_per_unit: 8 })).status, 400);
    const r = must(await bill({ scan_id: s2.scan_id, current_reading: 1300, rate_per_unit: 9.5 }, w.s), 200).body;
    assert.equal(r.units_consumed, 50);
    assert.equal(r.total_amount_paise, 47500);
    assert.deepEqual(r.shares.map((x) => x.amount_paise), [23750, 23750]);
    assert.equal(r.notified.sent, 0);
  });

  it('refuses a room nobody lives in', async () => {
    const s = must(await scan(w.o, w.pg.room2Id), 200).body;
    const r = await bill({ scan_id: s.scan_id, current_reading: 50, previous_reading: 0, rate_per_unit: 8 });
    assert.equal(r.status, 409);
  });

  it('refuses a room whose electricity is not charged by sub meter', async () => {
    const t = await makeTenant(w.o);
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    must(await w.o.patch(`/properties/${w.pg.propertyId}/utilities`, { accounts: [{ utility_type: 'electricity', room_id: w.pg.room2Id, charge_method: 'fixed', fixed_paise: 10000, fixed_basis: 'per_unit', split_rule: 'equal' }] }), 200);
    const s = must(await scan(w.o, w.pg.room2Id), 200).body;
    assert.equal((await bill({ scan_id: s.scan_id, current_reading: 50, previous_reading: 0, rate_per_unit: 8 })).status, 409);
  });
});
