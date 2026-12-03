'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { founderPx } = require('../src/modules/analytics/founder.service');
const { validateBatch, TrackError } = require('../src/modules/analytics/track.service');
const px = require('../src/jobs/px_cleanup');

after(f.closeAll);
const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const ev = (o = {}) => ({ event_type: 'feature_used', feature_key: 'tenant_added', session_id: 'sess-test-0001', ...o });

describe('px track', () => {
  let a; let b; let tokenA;
  before(async () => {
    a = await f.createAccount({ name: 'Px A', password: 'px password 1' });
    b = await f.createAccount({ name: 'Px B', password: 'px password 2' });
    tokenA = f.tokenFor(a);
  });

  it('accepts a single event and a batch with 202, stores them for the caller account, and keeps PII out of meta', async () => {
    const one = await f.http().post('/api/v1/analytics/track').set(f.auth(tokenA)).send(ev({ meta: { property_type: 'pg', device: 'mobile', tenant_name: 'Asha', phone_x: '9876543210', note: 'hi', who: 'a@b.com', blob: { x: 1 } } }));
    assert.equal(one.status, 202);
    const batch = await f.http().post('/api/v1/analytics/track').set(f.auth(tokenA)).send({ session_id: 'sess-test-0002', events: [
      { event_type: 'page_view', feature_key: 'page_view', page_path: '/tenants/8f6f2f0e-1111-4222-8333-444455556666?x=1', duration_sec: 12 },
      { event_type: 'cta_click', feature_key: 'upi_qr_shared' },
    ] });
    assert.equal(batch.status, 202);
    await wait();
    const [rows] = await f.fx.query('SELECT * FROM `px_analytics_event` WHERE `owner_account_id` = ? ORDER BY id', [a.ownerAccountId || a.accountId]);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0].meta_json, { property_type: 'pg', device: 'mobile' });
    assert.equal(rows[1].page_path, '/tenants/:id');
    assert.equal(rows[1].duration_sec, 12);
    assert.equal(rows[1].session_id, 'sess-test-0002');
  });

  it('rejects an unknown feature_key, a bad type, an empty or oversized batch, and anonymous callers', async () => {
    const post = (body, t = tokenA) => f.http().post('/api/v1/analytics/track').set(t ? f.auth(t) : {}).send(body);
    assert.equal((await post(ev({ feature_key: 'drop table' }))).status, 400);
    assert.equal((await post(ev({ event_type: 'nope' }))).status, 400);
    assert.equal((await post({ events: [] })).status, 400);
    assert.equal((await post({ events: Array.from({ length: 26 }, () => ev()) })).status, 400);
    assert.equal((await post({ events: Array.from({ length: 25 }, () => ev()) })).status, 202);
    assert.equal((await post(ev(), null)).status, 401);
    assert.throws(() => validateBatch(ev({ session_id: 'x' })), TrackError);
  });

  it('summary is scoped to the account and has the series, occupancy and verification parts', async () => {
    const res = await f.http().get('/api/v1/analytics/summary').set(f.auth(tokenA));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.rent_series.length, 6);
    assert.deepEqual(Object.keys(res.body.occupancy).sort(), ['occupied', 'percent', 'total', 'vacant']);
    assert.deepEqual(Object.keys(res.body.verification).sort(), ['pending', 'rejected', 'verified']);
    const other = await f.http().get(`/api/v1/analytics/summary?property_id=00000000-0000-4000-8000-000000000001`).set(f.auth(tokenA));
    assert.equal(other.status, 404);
  });

  it('founder view counts users, funnel, features and health; cleanup prunes rows older than 180 days', async () => {
    const accA = a.ownerAccountId || a.accountId;
    await f.fx.query("INSERT INTO `px_analytics_event` (`owner_account_id`, `session_id`, `event_type`, `feature_key`, `created_at`) VALUES (?, 'old-sess-0001', 'feature_used', 'tenant_added', UTC_TIMESTAMP() - INTERVAL 181 DAY)", [accA]);
    const res = await founderPx({ granularity: 'day' });
    assert.ok(res.active_users.mau >= 0 && res.active_users.dau <= res.active_users.wau && res.active_users.wau <= res.active_users.mau);
    assert.equal(res.trend.length, 30);
    assert.equal(res.funnel.length, 5);
    for (let i = 1; i < 5; i += 1) assert.ok(res.funnel[i].accounts <= res.funnel[i - 1].accounts);
    assert.ok(res.top_features.some((r) => r.feature_key === 'tenant_added'));
    const mine = res.health.find((h) => h.name === 'Px A');
    assert.ok(mine && mine.health === 'Needs Attention' && mine.stuck_at === 'Property Added');
    const out = await px.run({ maxRows: 1000, batchSize: 100, deadline: Date.now() + 10000 });
    assert.ok(out.rows >= 1);
    const [[left]] = await f.fx.query("SELECT COUNT(*) AS c FROM `px_analytics_event` WHERE `session_id` = 'old-sess-0001'");
    assert.equal(Number(left.c), 0);
  });
});
