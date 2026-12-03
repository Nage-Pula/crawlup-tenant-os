'use strict';

// Analytics by day, month and year in IST: owner summary and the founder view. The clock is frozen at 2026-03-15 noon IST.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const { founderPx } = require('../src/modules/analytics/founder.service');

let w;
before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Gr');
});
after(async () => { clock(null); await f.closeAll(); });

describe('owner summary granularity', () => {
  let rent;
  before(async () => {
    const t = await makeTenant(w.o);
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const [[row]] = await f.fx.query('SELECT c.amount_paise AS amt FROM `rent_charge` c JOIN `tenancy` t ON t.id = c.tenancy_id WHERE t.owner_account_id = (SELECT id FROM owner_account WHERE name = ? LIMIT 1) ORDER BY c.id DESC LIMIT 1', ['Gr Owner Co']);
    rent = Number(row.amt);
    assert.ok(rent > 0);
  });
  const get = (q = '') => w.o.get(`/analytics/summary${q}`);

  it('defaults to month: 6 buckets, same shape as before', async () => {
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.body.granularity, 'month');
    assert.equal(r.body.rent_series.length, 6);
    assert.equal(r.body.rent_series[5].month, '2026-03');
    assert.equal(r.body.rent_series[5].bucket, '2026-03');
    assert.equal(r.body.rent_series[5].due_paise, rent);
    assert.equal(r.body.rent_series[0].month, '2025-10');
  });

  it('day: 30 IST days ending today, charge on its own day, zero filled', async () => {
    const r = await get('?granularity=day');
    const s = r.body.rent_series;
    assert.equal(s.length, 30);
    assert.equal(s[29].bucket, '2026-03-15');
    assert.equal(s[0].bucket, '2026-02-14');
    assert.equal(s.filter((x) => x.due_paise > 0).length, 1);
    assert.equal(s.find((x) => x.bucket === '2026-03-01').due_paise, rent);
  });

  it('year: 5 buckets, the charge lands in 2026', async () => {
    const s = (await get('?granularity=year')).body.rent_series;
    assert.deepEqual(s.map((x) => x.bucket), ['2022', '2023', '2024', '2025', '2026']);
    assert.equal(s[4].due_paise, rent);
    assert.equal(s[3].due_paise, 0);
  });

  it('rejects an unknown granularity with 400', async () => {
    assert.equal((await get('?granularity=week')).status, 400);
    assert.equal((await get('?granularity[]=day')).status, 400);
  });
});

describe('founder view granularity (IST boundaries)', () => {
  const ids = [];
  before(async () => {
    const acc = await f.createAccount({ name: 'Gr Founder' });
    const accId = acc.ownerAccountId || acc.accountId;
    // [UTC time, expected IST day]
    const rows = [
      ['2026-03-14 18:29:59', '2026-03-14'], // 23:59:59 IST on the 14th
      ['2026-03-14 18:30:00', '2026-03-15'], // midnight IST on the 15th
      ['2026-02-28 18:29:59', '2026-02-28'], // last second of February IST
      ['2026-02-28 18:30:00', '2026-03-01'], // first second of March IST
      ['2025-12-31 18:30:00', '2026-01-01'], // first second of 2026 IST
      ['2025-12-31 18:29:59', '2025-12-31'],
      ['2023-12-31 18:29:59', '2023-12-31'], // last second of 2023 IST
      ['2023-12-31 18:30:00', '2024-01-01'], // first second of 2024 IST
    ];
    for (const [utc] of rows) {
      const u = await f.addUser(accId, { phone: f.randomPhone(), role: 'staff' });
      ids.push(u.userId);
      await f.fx.query("INSERT INTO `px_analytics_event` (`owner_account_id`, `user_id`, `session_id`, `event_type`, `feature_key`, `created_at`) VALUES (?, ?, 'gran-sess-0001', 'feature_used', 'tenant_added', ?)", [accId, u.userId, utc]);
    }
  });
  after(async () => { await f.fx.query("DELETE FROM `px_analytics_event` WHERE `session_id` = 'gran-sess-0001'"); });

  it('day: 30 IST days, the 18:30 UTC edge moves an event to the next day', async () => {
    const r = await founderPx({ granularity: 'day' });
    assert.equal(r.granularity, 'day');
    assert.equal(r.trend.length, 30);
    const by = Object.fromEntries(r.trend.map((x) => [x.date, x.active]));
    assert.equal(by['2026-03-14'], 1);
    assert.equal(by['2026-03-15'], 1);
    assert.equal(by['2026-02-28'], 1);
    assert.equal(by['2026-03-01'], 1);
  });

  it('month: 12 buckets, February and March split at the IST edge', async () => {
    const r = await founderPx({ granularity: 'month' });
    assert.equal(r.trend.length, 12);
    assert.equal(r.trend[11].date, '2026-03');
    const by = Object.fromEntries(r.trend.map((x) => [x.date, x.active]));
    assert.equal(by['2026-03'], 3); // 03-01, 03-14, 03-15
    assert.equal(by['2026-02'], 1);
    assert.equal(by['2026-01'], 1);
    assert.equal(by['2025-12'], 1);
  });

  it('year: 5 buckets, years split at 18:30 UTC on 31 December', async () => {
    const r = await founderPx({ granularity: 'year' });
    assert.deepEqual(r.trend.map((x) => x.date), ['2022', '2023', '2024', '2025', '2026']);
    const by = Object.fromEntries(r.trend.map((x) => [x.date, x.active]));
    assert.equal(by['2023'], 1);
    assert.equal(by['2024'], 1);
    assert.equal(by['2025'], 1);
    assert.ok(by['2026'] >= 4); // other test files write events at the real clock, so 2026 is a lower bound
  });

  it('default is month and an unknown value is a 400', async () => {
    assert.equal((await founderPx({})).granularity, 'month');
    await assert.rejects(() => founderPx({ granularity: 'hour' }), (e) => e.status === 400);
  });
});
