'use strict';

const pool = require('../../db/pool');
const { n } = require('../tenancy/common');

// GET /platform/analytics/founder-px: product engagement across every account (CrawlUP staff only).
//   active_users   distinct signed in people with any event: today (dau), the last 7 days (wau), the last 30 days (mau). UTC days.
//   trend          one row per day for the last 30 days: dau, and wau (distinct people in the 7 days up to that day).
//   funnel         accounts that reached each step AND every step before it: Registered, Property Added, Room/Unit Added,
//                  Tenant Added, First Payment Verified (a rent payment is on record: recorded by hand or approved from a claim).
//   top_features   most used features in the last 30 days (page views excluded), with the accounts that used them.
//   health         one row per active account. Healthy: active on 3 or more days of the last 14. Inactive: nothing in 14 days.
//                  Needs Attention: anything in between. stuck_at is the first funnel step it has not reached.
const DAYS = 30;
const STEPS = ['Registered', 'Property Added', 'Room/Unit Added', 'Tenant Added', 'First Payment Verified'];
const dayKey = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const addDays = (key, k) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };

async function founderPx() {
  const todayKey = dayKey(new Date());
  const from = addDays(todayKey, -(DAYS - 1 + 6)); // six extra days so the first rolling week is complete

  const [pairs] = await pool.query(
    `SELECT DATE(created_at) AS d, user_id FROM \`px_analytics_event\`
      WHERE created_at >= ? AND user_id IS NOT NULL GROUP BY DATE(created_at), user_id`,
    [from]
  );
  const usersByDay = new Map();
  for (const r of pairs) {
    const k = dayKey(r.d);
    if (!usersByDay.has(k)) usersByDay.set(k, new Set());
    usersByDay.get(k).add(r.user_id);
  }
  const union = (endKey, span) => {
    const s = new Set();
    for (let i = 0; i < span; i += 1) (usersByDay.get(addDays(endKey, -i)) || new Set()).forEach((u) => s.add(u));
    return s;
  };
  const trend = [];
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    const k = addDays(todayKey, -i);
    trend.push({ date: k, dau: (usersByDay.get(k) || new Set()).size, wau: union(k, 7).size });
  }
  const active_users = { dau: trend[trend.length - 1].dau, wau: union(todayKey, 7).size, mau: union(todayKey, DAYS).size };

  const [top] = await pool.query(
    `SELECT feature_key, COUNT(*) AS uses, COUNT(DISTINCT owner_account_id) AS accounts FROM \`px_analytics_event\`
      WHERE created_at >= UTC_TIMESTAMP() - INTERVAL ${DAYS} DAY AND event_type <> 'page_view'
      GROUP BY feature_key ORDER BY uses DESC, feature_key ASC LIMIT 10`
  );

  const [accounts] = await pool.query(
    `SELECT a.public_id, a.name, a.plan, a.status, a.created_at,
            EXISTS(SELECT 1 FROM \`property\` x WHERE x.owner_account_id = a.id) AS has_property,
            EXISTS(SELECT 1 FROM \`room\` x WHERE x.owner_account_id = a.id) AS has_room,
            EXISTS(SELECT 1 FROM \`tenant\` x WHERE x.owner_account_id = a.id) AS has_tenant,
            EXISTS(SELECT 1 FROM \`payment\` x WHERE x.owner_account_id = a.id AND x.status = 'recorded') AS has_payment,
            (SELECT MAX(e.created_at) FROM \`px_analytics_event\` e WHERE e.owner_account_id = a.id) AS last_seen,
            (SELECT COUNT(DISTINCT DATE(e.created_at)) FROM \`px_analytics_event\` e WHERE e.owner_account_id = a.id AND e.created_at >= UTC_TIMESTAMP() - INTERVAL 14 DAY) AS days_14
       FROM \`owner_account\` a ORDER BY a.id ASC`
  );

  const reached = [0, 0, 0, 0, 0];
  const health = accounts.map((a) => {
    const flags = [true, !!a.has_property, !!a.has_room, !!a.has_tenant, !!a.has_payment];
    let step = 0;
    while (step < 5 && flags[step]) step += 1; // step = number of funnel steps reached in a row
    for (let i = 0; i < step; i += 1) reached[i] += 1;
    const days = n(a.days_14);
    const status = days === 0 ? 'Inactive' : days >= 3 ? 'Healthy' : 'Needs Attention';
    return {
      account_id: a.public_id, name: a.name, plan: a.plan, account_status: a.status,
      health: status, active_days_14: days, last_seen: a.last_seen ? new Date(a.last_seen).toISOString() : null,
      funnel_step: step, stuck_at: step >= 5 ? null : STEPS[step],
    };
  });
  const ORDER = { 'Needs Attention': 0, Inactive: 1, Healthy: 2 };
  health.sort((x, y) => ORDER[x.health] - ORDER[y.health] || String(y.last_seen).localeCompare(String(x.last_seen)));
  const counts = { Healthy: 0, 'Needs Attention': 0, Inactive: 0 };
  for (const h of health) counts[h.health] += 1;

  return {
    active_users, trend,
    funnel: STEPS.map((label, i) => ({ step: label, accounts: reached[i] })),
    top_features: top.map((r) => ({ feature_key: r.feature_key, uses: n(r.uses), accounts: n(r.accounts) })),
    health_counts: counts,
    health: health.slice(0, 200),
  };
}

module.exports = { founderPx };
