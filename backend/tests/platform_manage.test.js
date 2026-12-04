'use strict';

// Platform admin: delete a whole subscription (and only that one), edit it, and the cross subscription log viewer with its scope filters.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const kit = require('./helpers/authkit');
const { ACCOUNT_TABLES, ACCOUNT_ID_TABLES } = require('../src/modules/platform/accountPurge.service');
const { getStorage } = require('../src/storage');

let token; let admin;
before(async () => { clock('2026-03-15'); ({ token, admin } = await kit.adminToken('pm')); });
after(async () => { clock(null); try { await kit.cleanAdmins(); } finally { await f.closeAll(); } });

const as = (t) => ({
  get: (p) => f.http().get(`${API}/platform${p}`).set(f.auth(t)),
  patch: (p, b) => f.http().patch(`${API}/platform${p}`).set(f.auth(t)).send(b),
  del: (p, b = {}) => f.http().delete(`${API}/platform${p}`).set(f.auth(t)).send(b),
});
const waitFor = async (fn, ok, tries = 40) => { for (let i = 0; i < tries; i += 1) { const v = await fn(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 50)); } return fn(); };

// A world with money, a pay link, a renter request and a stored file, so the purge has something in every corner.
async function populate(label) {
  const w = await buildWorld(label);
  const t = await makeTenant(w.o);
  const ten = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  must(await pay(w.o, ten.public_id, { amount_paise: 500000 }));
  must(await w.o.post(`/tenancies/${ten.public_id}/pay-links`, {}));
  const key = await getStorage().put(Buffer.from('89504e470d0a1a0a', 'hex'), 'png');
  await f.fx.query('UPDATE `tenant` SET `id_doc_key` = ? WHERE `public_id` = ?', [key, t.public_id]);
  await require('../src/modules/notifications/notifications.service').notify(w.owner.accountId, { category: 'ticket', title: 'Seed bell row', targetUrl: '/requests' });
  return { w, t, ten, key };
}
async function rowsOf(accountId) {
  const out = {};
  for (const table of [...ACCOUNT_TABLES, 'platform_impersonation', 'owner_notification', ...ACCOUNT_ID_TABLES]) {
    const col = ['platform_impersonation', 'owner_notification', ...ACCOUNT_ID_TABLES].includes(table) ? 'account_id' : 'owner_account_id';
    out[table] = Number((await f.fx.query(`SELECT COUNT(*) AS c FROM \`${table}\` WHERE \`${col}\` = ?`, [accountId]))[0][0].c);
  }
  out.owner_account = Number((await f.fx.query('SELECT COUNT(*) AS c FROM `owner_account` WHERE `id` = ?', [accountId]))[0][0].c);
  return out;
}

describe('platform: edit a subscription', () => {
  it('renames it, audited without the name, and refuses fields it does not know', async () => {
    const w = await buildWorld('Ed');
    const id = w.owner.accountPublicId;
    const r = await as(token).patch(`/accounts/${id}`, { name: 'Renamed By Platform' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.account.name, 'Renamed By Platform');
    assert.ok(r.body.changed.includes('name'));
    const [rows] = await f.fx.query("SELECT `meta` FROM `platform_audit` WHERE `action` = 'account.updated' AND `admin_id` = ? ORDER BY `id` DESC LIMIT 1", [admin.id]);
    assert.ok(!JSON.stringify(rows[0].meta).includes('Renamed By Platform'));
    assert.equal((await as(token).patch(`/accounts/${id}`, { name: 'x' })).status, 400);
    assert.equal((await as(token).patch(`/accounts/${id}`, { owner_account_id: 1 })).status, 400);
    assert.equal((await as(token).patch(`/accounts/${randomUUID()}`, { name: 'Nobody Here' })).status, 404);
  });
});

describe('platform: delete a subscription', () => {
  it('needs a platform admin, the typed phrase and a reason, and changes nothing until all three are right', async () => {
    const { w, key } = await populate('Dd');
    const id = w.owner.accountPublicId;
    const before = await rowsOf(w.owner.accountId);
    for (const t of [null, w.ownerToken, w.staffToken]) {
      const r = await f.http().delete(`${API}/platform/accounts/${id}`).set(t ? f.auth(t) : {}).send({ confirm: `DELETE ${w.owner.name}`, reason: 'testing the gate' });
      assert.ok([401, 403].includes(r.status), `status ${r.status}`);
    }
    assert.equal((await as(token).del(`/accounts/${id}`, { reason: 'testing the gate' })).status, 400, 'no phrase');
    assert.equal((await as(token).del(`/accounts/${id}`, { confirm: `delete ${w.owner.name}`, reason: 'testing the gate' })).status, 400, 'the phrase is case sensitive');
    assert.equal((await as(token).del(`/accounts/${id}`, { confirm: w.owner.name, reason: 'testing the gate' })).status, 400, 'the name alone is not enough');
    assert.equal((await as(token).del(`/accounts/${id}`, { confirm: `DELETE ${w.owner.name}` })).status, 400, 'a reason is required');
    assert.equal((await as(token).del(`/accounts/${id}`, { confirm: `DELETE ${w.owner.name}`, reason: 'x' })).status, 400);
    assert.equal((await as(token).del(`/accounts/${id}`, { confirm: `DELETE ${w.owner.name}`, reason: 'testing the gate', extra: 1 })).status, 400);
    assert.equal((await as(token).del(`/accounts/${randomUUID()}`, { confirm: 'DELETE x', reason: 'testing the gate' })).status, 404);
    assert.deepEqual(await rowsOf(w.owner.accountId), before, 'nothing changed');
    assert.equal(await getStorage().exists(key), true);
  });

  it('removes that account and all of its data, its files and its sessions, and nothing of any other account', async () => {
    const gone = await populate('De');
    const kept = await populate('Df');
    // an open support session on the account that goes
    must(await f.http().post(`${API}/platform/accounts/${gone.w.owner.accountPublicId}/impersonate`).set(f.auth(token)).send({ reason: 'support ticket 77' }));
    const goneBefore = await rowsOf(gone.w.owner.accountId);
    assert.ok(goneBefore.property >= 3 && goneBefore.payment >= 1 && goneBefore.pay_link >= 1 && goneBefore.tenant >= 1 && goneBefore.platform_impersonation === 1);
    const keptBefore = await rowsOf(kept.w.owner.accountId);

    const r = await as(token).del(`/accounts/${gone.w.owner.accountPublicId}`, { confirm: `DELETE ${gone.w.owner.name}`, reason: 'customer asked to leave, ticket 12' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, true);
    assert.equal(r.body.account_public_id, gone.w.owner.accountPublicId);
    assert.ok(r.body.removed.properties >= 3 && r.body.removed.payments >= 1 && r.body.removed.users >= 2);
    assert.deepEqual(r.body.files, { removed: 1, failed: 0 });

    const after = await rowsOf(gone.w.owner.accountId);
    for (const [table, n] of Object.entries(after)) assert.equal(n, 0, `${table} still has ${n} rows of the deleted account`);
    assert.equal(await getStorage().exists(gone.key), false, 'the stored file is gone');
    assert.deepEqual(await rowsOf(kept.w.owner.accountId), keptBefore, 'the other account is exactly as it was');
    assert.equal(await getStorage().exists(kept.key), true, "the other account's file is still there");
    assert.equal((await call(kept.w.ownerToken).get('/properties')).status, 200, 'and its owner still works');

    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(gone.w.ownerToken))).status, 401, 'the deleted account owner is signed out');
    assert.equal((await as(token).get(`/accounts/${gone.w.owner.accountPublicId}`)).status, 404);
    assert.equal((await as(token).del(`/accounts/${gone.w.owner.accountPublicId}`, { confirm: `DELETE ${gone.w.owner.name}`, reason: 'second time' })).status, 404);

    const [audit] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `action` = 'account.deleted' AND `admin_id` = ? ORDER BY `id` DESC LIMIT 1", [admin.id]);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].reason, 'customer asked to leave, ticket 12');
    const meta = typeof audit[0].meta === 'string' ? JSON.parse(audit[0].meta) : audit[0].meta;
    assert.equal(meta.account_public_id, gone.w.owner.accountPublicId);
    assert.ok(meta.removed.payments >= 1 && meta.files === 1);
    assert.ok(!JSON.stringify(audit[0]).includes(gone.w.owner.name), 'no name in the audit');
    assert.ok(!JSON.stringify(audit[0]).includes(gone.w.owner.phone), 'no phone in the audit');
    // the other account's data is still wholly visible to the platform
    assert.equal((await as(token).get(`/accounts/${kept.w.owner.accountPublicId}`)).status, 200);
  });

  it('DELETE /users/:id removes a host user with the whole subscription, audited as platform.user_cascade_deleted', async () => {
    const { w } = await populate('Du');
    const [[u]] = await f.fx.query('SELECT `public_id` FROM `user` WHERE `owner_account_id` = ? AND `role` = ? LIMIT 1', [w.owner.accountId, 'owner']);
    assert.equal((await f.http().delete(`${API}/platform/users/${u.public_id}`).send({})).status, 401);
    assert.equal((await as(token).del(`/users/${randomUUID()}`, { confirm: 'DELETE x', reason: 'no such user' })).status, 404);
    assert.equal((await as(token).del(`/users/${u.public_id}`, { confirm: 'DELETE', reason: 'wrong phrase here' })).status, 400);
    assert.ok((await rowsOf(w.owner.accountId)).property >= 3, 'nothing was removed by the refused calls');
    const r = await as(token).del(`/users/${u.public_id}`, { confirm: `DELETE ${w.owner.name}`, reason: 'owner asked us to delete' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user_public_id, u.public_id);
    for (const [table, n] of Object.entries(await rowsOf(w.owner.accountId))) assert.equal(n, 0, `${table} still has rows`);
    const [audit] = await f.fx.query("SELECT `meta` FROM `platform_audit` WHERE `action` = 'platform.user_cascade_deleted' AND `admin_id` = ? ORDER BY `id` DESC LIMIT 1", [admin.id]);
    assert.equal(audit.length, 1);
  });

  it('all or nothing: a failure part way leaves the account whole', async () => {
    const { w } = await populate('Dg');
    const before = await rowsOf(w.owner.accountId);
    // A table the purge does not know about that points at a payment would stop the delete part way: simulate a failing statement.
    await f.fx.query('CREATE TABLE IF NOT EXISTS `zz_purge_probe` (`id` INT AUTO_INCREMENT PRIMARY KEY, `payment_id` BIGINT UNSIGNED NOT NULL, CONSTRAINT `fk_zz_probe` FOREIGN KEY (`payment_id`) REFERENCES `payment` (`id`)) ENGINE=InnoDB');
    const [[p]] = await f.fx.query('SELECT `id` FROM `payment` WHERE `owner_account_id` = ? LIMIT 1', [w.owner.accountId]);
    await f.fx.query('INSERT INTO `zz_purge_probe` (`payment_id`) VALUES (?)', [p.id]);
    try {
      const r = await as(token).del(`/accounts/${w.owner.accountPublicId}`, { confirm: `DELETE ${w.owner.name}`, reason: 'forcing a failure' });
      assert.ok(r.status >= 400, `the delete must fail, got ${r.status}`);
      assert.deepEqual(await rowsOf(w.owner.accountId), before, 'nothing was removed');
      assert.equal((await f.fx.query("SELECT 1 FROM `platform_audit` WHERE `action` = 'account.deleted' AND `meta` LIKE ?", [`%${w.owner.accountPublicId}%`]))[0].length, 0, 'and nothing was audited as deleted');
    } finally {
      await f.fx.query('DROP TABLE IF EXISTS `zz_purge_probe`');
    }
  });
});

describe('platform: the log viewer', () => {
  let a; let b; let tenant; let tenantToken;
  before(async () => {
    a = await buildWorld('La');
    b = await buildWorld('Lb');
    tenant = await makeTenant(a.o, { name: 'Lakshmi Narayanan' });
    await makeTenancy(a.o, tenant.public_id, { bed_id: a.pg.bedA, start_date: '2026-03-01' });
    must(await a.o.post(`/tenants/${tenant.public_id}/app-access/enable`, {}), 200);
    await f.fx.query("UPDATE `user` SET `signup_pending` = 0, `password_hash` = ? WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync('Tenant-Log-Pass-1', 4), tenant.phone]);
    tenantToken = (await f.http().post(`${API}/auth/login-password`).send({ phone: tenant.phone, password: 'Tenant-Log-Pass-1', audience: 'tenant' })).body.token;
    // Failures: a owner on a property (400), the other owner on theirs, and the renter (400).
    assert.equal((await a.o.patch(`/properties/${a.pg.propertyId}`, { name: '' })).status, 400);
    assert.equal((await b.o.patch(`/properties/${b.pg.propertyId}`, { name: '' })).status, 400);
    assert.equal((await call(tenantToken).post('/me/requests', {})).status, 400);
    await waitFor(async () => (await f.fx.query('SELECT COUNT(*) AS c FROM `system_event_log` WHERE `owner_account_id` IN (?, ?)', [a.owner.accountId, b.owner.accountId]))[0][0].c, (c) => Number(c) >= 3);
  });

  it('every row carries the subscription, the person, the property and the tenant where they are known, and keeps the field when they are not', async () => {
    const [rows] = await f.fx.query('SELECT * FROM `system_event_log` WHERE `owner_account_id` = ? ORDER BY `id`', [a.owner.accountId]);
    const hostRow = rows.find((r) => r.property_id);
    assert.ok(hostRow, 'a host failure on a property is tagged with the property');
    assert.equal(hostRow.user_id, a.owner.userId);
    assert.equal(hostRow.tenant_id, null);
    assert.ok(hostRow.request_id && hostRow.route_path && hostRow.status_code === 400 && hostRow.duration_ms !== undefined);
    const tenantRow = rows.find((r) => r.tenant_id);
    assert.ok(tenantRow, 'a renter failure is tagged with the renter');
    const [[tid]] = await f.fx.query('SELECT `id` FROM `tenant` WHERE `public_id` = ?', [tenant.public_id]);
    assert.equal(tenantRow.tenant_id, tid.id);
    assert.ok(tenantRow.user_id);
    // an event before any account is known keeps null scope fields
    const wa = require('../src/modules/syslog/systemLog.service');
    wa.logSystemEvent(null, { source: 'whatsapp', level: 'warn', code: 'whatsapp.test_unknown', message: 'webhook before the account is known' });
    const row = await waitFor(async () => (await f.fx.query("SELECT * FROM `system_event_log` WHERE `event_code` = 'whatsapp.test_unknown' ORDER BY `id` DESC LIMIT 1"))[0][0], Boolean);
    assert.equal(row.owner_account_id, null); assert.equal(row.tenant_id, null); assert.equal(row.user_id, null); assert.equal(row.property_id, null);
    assert.equal(row.level, 'warn'); assert.equal(row.source, 'whatsapp');
  });

  it("another account's property or tenant is never tagged on a row (a guessed id cannot pull a log into someone else's scope)", async () => {
    const wa = require('../src/modules/syslog/systemLog.service');
    wa.logSystemEvent({ ownerAccountId: a.owner.accountId, requestId: randomUUID() }, { source: 'api', level: 'warn', code: 'api.cross_tag_probe', message: 'probe', propertyPublicId: b.pg.propertyId, tenantPublicId: tenant.public_id });
    const row = await waitFor(async () => (await f.fx.query("SELECT * FROM `system_event_log` WHERE `event_code` = 'api.cross_tag_probe' ORDER BY `id` DESC LIMIT 1"))[0][0], Boolean);
    assert.equal(row.owner_account_id, a.owner.accountId);
    assert.equal(row.property_id, null, "b's property is not a's");
    assert.ok(row.tenant_id, "a's own tenant is tagged");
  });

  it('filters by subscription, tenant, host or user, and property, and shows only that scope', async () => {
    const byAccount = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}`);
    assert.equal(byAccount.status, 200, JSON.stringify(byAccount.body));
    assert.ok(byAccount.body.items.length >= 2);
    assert.ok(byAccount.body.items.every((i) => i.subscription && i.subscription.public_id === a.owner.accountPublicId));
    const other = await as(token).get(`/logs?owner_account_id=${b.owner.accountPublicId}`);
    assert.ok(other.body.items.every((i) => i.subscription.public_id === b.owner.accountPublicId));
    assert.ok(!other.body.items.some((i) => (byAccount.body.items.map((x) => x.id)).includes(i.id)));

    const byProp = await as(token).get(`/logs?property_id=${a.pg.propertyId}`);
    assert.ok(byProp.body.items.length >= 1);
    assert.ok(byProp.body.items.every((i) => i.property && i.property.public_id === a.pg.propertyId && i.subscription.public_id === a.owner.accountPublicId));
    assert.equal(byProp.body.items[0].property.name, 'La PG');

    const byTenant = await as(token).get(`/logs?tenant_id=${tenant.public_id}`);
    assert.ok(byTenant.body.items.length >= 1);
    assert.ok(byTenant.body.items.every((i) => i.tenant.public_id === tenant.public_id));

    const byUser = await as(token).get(`/logs?user_id=${a.owner.userPublicId}`);
    assert.ok(byUser.body.items.length >= 1);
    assert.ok(byUser.body.items.every((i) => i.user.public_id === a.owner.userPublicId && i.user.role === 'owner'));

    // combined filters narrow, never widen
    const combo = await as(token).get(`/logs?owner_account_id=${b.owner.accountPublicId}&tenant_id=${tenant.public_id}`);
    assert.equal(combo.body.total, 0);
    // an unknown id is an empty result, not an error and not a hint
    const unknown = await as(token).get(`/logs?owner_account_id=${randomUUID()}`);
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.total, 0);
  });

  it('filters by level, source, text and an IST time range, pages, and counts levels', async () => {
    const warn = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&level=warn`);
    assert.ok(warn.body.items.every((i) => i.level === 'warn'));
    assert.ok(warn.body.counts.warn >= 1);
    const src = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&source=whatsapp`);
    assert.ok(src.body.items.every((i) => i.source === 'whatsapp'));
    const text = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&search=${encodeURIComponent('http.400')}`);
    assert.ok(text.body.items.length >= 1 && text.body.items.every((i) => /http\.400/.test(i.event_code) || /400/.test(i.message)));
    const none = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&search=zzz-no-such-text`);
    assert.equal(none.body.total, 0);

    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const inRange = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&from=${today}&to=${today}`);
    assert.ok(inRange.body.total >= 2, 'a plain date is an IST day');
    const withTime = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&from=${today}T00:00&to=${today}T23:59`);
    assert.ok(withTime.body.total >= 2);
    const past = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&to=2020-01-01`);
    assert.equal(past.body.total, 0);

    const p1 = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&limit=1&page=1`);
    const p2 = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&limit=1&page=2`);
    assert.equal(p1.body.items.length, 1); assert.equal(p2.body.items.length, 1);
    assert.notEqual(p1.body.items[0].id, p2.body.items[0].id);
    assert.ok(p1.body.total >= 2);
    for (const bad of ['level=loud', 'source=carrier', 'owner_account_id=12', 'tenant_id=abc', 'property_id=1', 'user_id=x', 'from=yesterday', 'to=nope']) {
      assert.equal((await as(token).get(`/logs?${bad}`)).status, 400, bad);
    }
  });

  it('is read only, platform only, masks people and shows no secret or id of the database', async () => {
    assert.equal((await f.http().get(`${API}/platform/logs`)).status, 401);
    assert.equal((await f.http().get(`${API}/platform/logs`).set(f.auth(a.ownerToken))).status, 403);
    assert.equal((await f.http().get(`${API}/platform/logs`).set(f.auth(tenantToken))).status, 403);
    for (const method of ['post', 'put', 'patch', 'delete']) {
      const r = await f.http()[method](`${API}/platform/logs`).set(f.auth(token)).send({});
      assert.ok(r.status >= 400 && r.status < 500, `${method} on the log viewer must be refused, got ${r.status}`);
    }
    const [[count]] = await f.fx.query('SELECT COUNT(*) AS c FROM `system_event_log`');
    assert.ok(Number(count.c) > 0, 'and no row was removed');
    const all = await as(token).get(`/logs?owner_account_id=${a.owner.accountPublicId}&limit=200`);
    const text = JSON.stringify(all.body);
    assert.ok(!text.includes('Lakshmi Narayanan') && !text.includes('Narayanan'), 'a renter name is masked');
    const masked = all.body.items.find((i) => i.tenant);
    assert.match(masked.tenant.name_masked, /^L\*+ N\*+$/);
    for (const bad of [tenant.phone, a.owner.phone, '$2a$', 'password_hash', 'eyJ', 'owner_account_id":']) assert.ok(!text.includes(bad), `found ${bad}`);
    const [[audit]] = await f.fx.query("SELECT COUNT(*) AS c FROM `platform_audit` WHERE `action` = 'logs.viewed' AND `admin_id` = ?", [admin.id]);
    assert.ok(Number(audit.c) >= 1, 'opening the viewer is audited');
  });

  it('the owner facing System Logs screen is unchanged: an owner sees only their own rows', async () => {
    const mine = await call(a.ownerToken).get('/system-logs');
    assert.equal(mine.status, 200);
    assert.ok(mine.body.items.length >= 1);
    const gone = JSON.stringify(mine.body);
    assert.ok(!gone.includes(b.owner.accountPublicId));
    assert.deepEqual(Object.keys(mine.body).sort(), ['counts', 'items', 'limit', 'page', 'total']);
    assert.equal((await call(a.staffToken).get('/system-logs')).status, 403);
  });
});
