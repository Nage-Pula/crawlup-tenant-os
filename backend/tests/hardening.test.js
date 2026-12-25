'use strict';

const { randomUUID } = require('node:crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
// The helper sets the test environment, so it must load before the app code does.
const { f, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { findLeak, responseIdGuard } = require('../src/http/responseGuard');
const { signToken, verifyToken } = require('../src/modules/auth/token.service');

after(async () => {
  clock(null);
  await f.closeAll();
});

describe('the response guard', () => {
  it('finds a numeric id, a non UUID string and nested ones, and lets UUIDs, null, all and non id keys through', () => {
    assert.equal(findLeak({ id: 5 }, '$', 0), '$.id');
    assert.equal(findLeak({ tenant_id: '12' }, '$', 0), '$.tenant_id');
    assert.equal(findLeak({ a: [{ b: { roomId: 7 } }] }, '$', 0), '$.a[0].b.roomId');
    assert.equal(findLeak({ public_id: 'abc' }, '$', 0), '$.public_id');
    assert.equal(findLeak({ public_id: randomUUID(), tenant_id: null, extra_id: randomUUID(), property_id: 'all', count: 5, amount_paise: 100, rent_paise: 5 }, '$', 0), null);
    assert.equal(findLeak({ room_id: 'all' }, '$', 0), '$.room_id', 'all is only allowed for property_id');
    assert.equal(findLeak({ kid: 5, idea: 6, valid: 7 }, '$', 0), null, 'keys that only end in the letters id are not ids');
  });

  it('fails the request that carries a leak, only when it is switched on, never in production', async () => {
    const build = (isProduction) => {
      const mini = express();
      mini.use(responseIdGuard(isProduction));
      mini.get('/leak', (req, res) => res.json({ item: { id: 42 } }));
      mini.get('/fine', (req, res) => res.json({ item: { public_id: randomUUID() } }));
      return mini;
    };
    const leak = await request(build(false)).get('/leak');
    assert.equal(leak.status, 500);
    assert.match(leak.body.error, /response id guard: \$\.item\.id/);
    assert.equal((await request(build(false)).get('/fine')).status, 200);
    assert.equal((await request(build(true)).get('/leak')).status, 200, 'production never runs the guard');
  });

  it('is on for the whole test run, and the real API passes it', async () => {
    assert.equal(process.env.RESPONSE_ID_GUARD, 'true');
    const w = await buildWorld('Rg');
    clock('2026-03-15');
    const t = await makeTenant(w.o);
    const tn = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01', extras: [{ name: 'Food', amount_paise: 1000 }] });
    must(await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'rent', amount_paise: 5000, method: 'upi', reference: 'X1' }));
    for (const path of ['/properties', `/properties/${w.pg.propertyId}/structure`, `/properties/${w.pg.propertyId}/config`, '/dashboard', `/dashboard?property_id=${w.pg.propertyId}`,
      '/tenants', `/tenants/${t.public_id}`, '/tenancies', `/tenancies/${tn.public_id}`, `/tenancies/${tn.public_id}/charges`, '/payments', '/dues', '/activity?limit=100', '/account/me', '/auth/me']) {
      const res = await w.o.get(path);
      assert.equal(res.status, 200, `${path} gave ${res.status} ${JSON.stringify(res.body)}`);
    }
    const receipt = (await w.o.get('/payments')).body.payments[0];
    assert.equal((await w.o.get(`/payments/${receipt.public_id}`)).status, 200);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10', preview: true })).status, 200);
    await f.cleanup();
  });
});

describe('the token', () => {
  let acct;
  before(async () => {
    acct = await f.createAccount({ name: 'Token Co' });
  });
  after(f.cleanup);

  it('carries only public ids, the role, iat, exp and the sign in start', () => {
    const token = f.tokenFor(acct);
    const claims = jwt.decode(token);
    assert.deepEqual(Object.keys(claims).sort(), ['apub', 'exp', 'iat', 'ls', 'role', 'sub']);
    assert.equal(claims.sub, acct.userPublicId);
    assert.equal(claims.apub, acct.accountPublicId);
    assert.ok(!JSON.stringify(claims).includes(String(acct.userId)) || String(acct.userId).length < 3, 'no numeric id');
    assert.equal(verifyToken(token).sub, acct.userPublicId);
    assert.deepEqual(Object.keys(jwt.decode(signToken({ public_id: acct.userPublicId, role: 'owner', id: 99 }, { public_id: acct.accountPublicId, id: 98 }))).sort(), ['apub', 'exp', 'iat', 'ls', 'role', 'sub']);
  });

  it('a token from before this change (numeric uid and aid) is refused with the plain 401, everything else about it being valid', async () => {
    const legacy = jwt.sign({ sub: acct.userPublicId, uid: acct.userId, aid: acct.accountId, apub: acct.accountPublicId, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const res = await f.http().get('/api/v1/auth/me').set(f.auth(legacy));
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'unauthorized' });
    const fresh = await f.http().get('/api/v1/auth/me').set(f.auth(f.tokenFor(acct)));
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.user.public_id, acct.userPublicId);
  });

  it('a token that names a user together with an account that user does not belong to is refused', async () => {
    const other = await f.createAccount({ name: 'Other Token Co' });
    const crossed = jwt.sign({ sub: acct.userPublicId, apub: other.accountPublicId, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    assert.equal((await f.http().get('/api/v1/auth/me').set(f.auth(crossed))).status, 401);
    const noClaims = jwt.sign({ role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    assert.equal((await f.http().get('/api/v1/auth/me').set(f.auth(noClaims))).status, 401);
    const upper = jwt.sign({ sub: acct.userPublicId.toUpperCase(), apub: acct.accountPublicId.toUpperCase(), role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    assert.equal((await f.http().get('/api/v1/auth/me').set(f.auth(upper))).status, 200, 'the case of a UUID does not matter');
  });

  it('the role comes from the database, not from the token, and a deactivated user is out as soon as the cache expires', async () => {
    const staffRow = await f.addUser(acct.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Staff Person' });
    const asOwner = jwt.sign({ sub: staffRow.userPublicId, apub: acct.accountPublicId, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const res = await f.http().get('/api/v1/activity').set(f.auth(asOwner));
    assert.equal(res.status, 403, 'a staff user with an owner role in the token is still staff');
    await f.fx.query("UPDATE `user` SET `status` = 'inactive' WHERE `id` = ?", [staffRow.userId]);
    await f.sleep(1300);
    assert.equal((await f.http().get('/api/v1/auth/me').set(f.auth(asOwner))).status, 401);
  });

  it('login still returns a working token, with the account chosen by its public id', async () => {
    const phone = f.randomPhone();
    const withPassword = await f.createAccount({ name: 'Login Co', phone, password: 'a-long-password-1' });
    const res = await f.http().post('/api/v1/auth/login-password').send({ phone, password: 'a-long-password-1', ownerAccountPublicId: withPassword.accountPublicId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const claims = jwt.decode(res.body.token);
    assert.deepEqual(Object.keys(claims).sort(), ['apub', 'exp', 'iat', 'ls', 'role', 'sub']);
    assert.equal((await f.http().get('/api/v1/auth/me').set(f.auth(res.body.token))).status, 200);
  });
});

describe('the database and the trail', () => {
  // Tables that are never an API entity, with the reason they have no public_id. Every other table must have one.
  const INTERNAL = {
    _migrations: 'the migration runner bookkeeping, never reached through the API',
    login_throttle: 'internal lockout counters keyed by phone, never returned',
    otp_code: 'internal one time codes keyed by phone, never returned',
    receipt_counter: 'one counter row per account (its key is the account), never returned',
    payment_allocation: 'a line of a payment, returned only inside the payment, identified there by the public id of its charge',
    payment_reversal: 'one row per payment (unique on the payment), returned only inside the payment',
    tenancy_deposit_deduction: 'a line of the move out, returned only as a total inside the tenancy',
    tenancy_rent_change: 'a scheduled rent change, returned only through the tenancy rent',
    utility_charge_link: 'how one utility bill was split into charges (bill, charge, tenancy), never returned as a record of its own (Brick E1)',
    import_row: 'one line of an import file inside its batch, returned only through the batch rows list (Brick IM1)',
    import_mapping_pref: 'the column mapping an owner chose, keyed by account and header row, never returned (Brick IM1)',
    user_backup_code: 'hashed single use recovery codes keyed by user, never returned (only a count is) (Brick R2)',
    auth_otp_code: 'a WhatsApp sign in code keyed by phone, stored only as a keyed hash, never returned (the code goes to WhatsApp)',
    trusted_device: 'a trusted browser keyed by user and the hash of its cookie token, never returned (only a count is) (Brick R2)',
    webhook_event: 'one row per delivered provider event so a redelivery is ignored, never returned (used by brick P2)',
    system_runtime_setting: 'the settings vault, one row per setting key (the key is the identity), served only to platform admins as a masked list',
    rent_reminder_log: 'one row per tenancy and IST day (unique on both), the idempotency record of the reminder job, never returned',
    rent_reminder_slot: 'one row per tenancy, due date and reminder slot (unique on the three), the idempotency record of the reminder schedule and when the tenant wrote back, never returned',
    whatsapp_last_inbound: 'when each phone last wrote to the business number (the phone is the key), only read by the ticket alert code to pick free text over a template',
    room_asset_event: 'a line of the compact hand off history of a shared item, returned only inside the item (latest 5)',
    room_member_status: 'one row per roommate (keyed by room and tenant), returned only as their coarse status inside the room',
    room_post_seen: 'a read receipt (keyed by post and tenant), returned only as the count and first names in "3 of 4 seen"',
    whatsapp_bot_session: 'one row per tenant phone, the multi step state of the WhatsApp bot (the phone is the key), never returned',
    statement_send_log: 'one row per account, statement month and trigger, the idempotency record of the monthly statement job, never returned',
    unit_monthly_charge_item: 'the itemised amount, paid mark and paid date of one tenancy, month and charge column (unique on the three), rebuilt from the ledger by the Master Sheet and never returned as a record of its own',
    px_analytics_event: 'raw product analytics events, written in batches and only ever read as counts by the analytics endpoints, pruned after 180 days',
  };

  it('every table has a public_id CHAR(36) NOT NULL with a UNIQUE key, except the listed internal ones', async () => {
    const [tables] = await f.fx.query("SELECT `table_name` AS name FROM `information_schema`.`tables` WHERE `table_schema` = DATABASE() AND `table_type` = 'BASE TABLE'");
    const names = tables.map((t) => t.name || t.TABLE_NAME);
    for (const internal of Object.keys(INTERNAL)) assert.ok(names.includes(internal), `${internal} is on the allowlist but is not a table any more`);
    const problems = [];
    for (const name of names) {
      if (INTERNAL[name]) continue;
      const [cols] = await f.fx.query("SELECT `column_type` AS type, `is_nullable` AS nullable FROM `information_schema`.`columns` WHERE `table_schema` = DATABASE() AND `table_name` = ? AND `column_name` = 'public_id'", [name]);
      if (cols.length === 0) { problems.push(`${name}: no public_id`); continue; }
      const col = cols[0];
      if (String(col.type || col.COLUMN_TYPE).toLowerCase() !== 'char(36)') problems.push(`${name}: public_id is ${col.type}`);
      if ((col.nullable || col.IS_NULLABLE) !== 'NO') problems.push(`${name}: public_id is nullable`);
      const [idx] = await f.fx.query(
        `SELECT \`index_name\` AS idx FROM \`information_schema\`.\`statistics\` WHERE \`table_schema\` = DATABASE() AND \`table_name\` = ? AND \`non_unique\` = 0
          GROUP BY \`index_name\` HAVING COUNT(*) = 1 AND MAX(\`column_name\`) = 'public_id'`,
        [name]
      );
      if (idx.length === 0) problems.push(`${name}: no UNIQUE key on public_id alone`);
    }
    assert.deepEqual(problems, []);
  });

  it('every table keyed by account_id (Sprint 3 onboarding forms and WhatsApp hub included) is removed by the platform account delete', async () => {
    const { ACCOUNT_ID_TABLES } = require('../src/modules/platform/accountPurge.service');
    const [rows] = await f.fx.query("SELECT DISTINCT `table_name` AS name FROM `information_schema`.`columns` WHERE `table_schema` = DATABASE() AND `column_name` = 'account_id'");
    const keyed = rows.map((r) => r.name || r.TABLE_NAME).filter((n) => !['owner_notification', 'platform_impersonation'].includes(n));
    for (const t of ['onboarding_form', 'onboarding_submission', 'whatsapp_custom_template', 'whatsapp_broadcast_log', 'whatsapp_bot_custom_item', 'whatsapp_connected_account', 'whatsapp_api_key', 'whatsapp_message_log']) assert.ok(keyed.includes(t), `${t} exists`);
    const missing = keyed.filter((n) => !ACCOUNT_ID_TABLES.includes(n));
    assert.deepEqual(missing, [], 'a table keyed by account_id that the account delete would leave behind');
  });

  it('the notification bell and the omnisearch (Sprint 2) answer only for their own account and carry no internal id', async () => {
    const a = await buildWorld('Hn');
    const b = await buildWorld('Hm');
    const notify = require('../src/modules/notifications/notifications.service').notify;
    await notify(a.owner.accountId, { category: 'ticket', title: 'Private to A', targetUrl: '/requests' });
    await notify(a.owner.accountId, { category: 'ticket', title: 'Bad link', targetUrl: 'https://evil.example/x' });
    const mine = must(await a.o.get('/notifications'), 200).body;
    assert.equal(mine.items.length, 2);
    assert.equal(mine.items.find((i) => i.title === 'Bad link').target_url, null, 'a link that leaves the app is dropped');
    assert.deepEqual(must(await b.o.get('/notifications'), 200).body, { items: [], unread_count: 0 });
    const [[row]] = await f.fx.query('SELECT `account_id` FROM `owner_notification` WHERE `title` = ? LIMIT 1', ['Private to A']);
    assert.equal(Number(row.account_id), a.owner.accountId);
    assert.ok(!JSON.stringify(mine).includes(String(a.owner.accountId)) || String(a.owner.accountId).length < 4);
    assert.equal(must(await b.o.get('/search?q=Hn'), 200).body.total, 0, 'the other account finds nothing of ours');
    assert.ok(must(await a.o.get('/search?q=Hn'), 200).body.total > 0);
  });

  it('no audit row or error message of a busy session holds an internal numeric id', async () => {
    clock('2026-03-15');
    const w = await buildWorld('Tr');
    const t = await makeTenant(w.o);
    const tn = await makeTenancy(w.o, t.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01', deposit_expected_paise: 100000 });
    const pay = must(await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'rent', amount_paise: 7000, method: 'upi', reference: 'U1' })).body.payment;
    must(await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1900000, effective_from: '2026-05-01' }), 200);
    must(await w.o.post(`/payments/${pay.public_id}/reverse`, { reason: 'test' }), 200);
    must(await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10' }), 200);
    must(await w.o.patch(`/rooms/${w.pg.roomId}`, { name: '101A' }), 200);
    must(await w.o.del(`/beds/${w.pg.bedB}`), 200);
    const [rows] = await f.fx.query('SELECT `summary`, `changes`, `entity_public_id`, `property_public_id` FROM `activity_log` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.ok(rows.length > 10);
    const idKey = /"(id|[a-z_]*_id|[a-zA-Z]*Id)"\s*:\s*(\d+|"\d+")/;
    for (const r of rows) {
      const changes = r.changes === null ? '' : JSON.stringify(r.changes);
      assert.ok(!idKey.test(changes), `a numeric id in the changes of "${r.summary}"`);
      for (const pid of [r.entity_public_id, r.property_public_id]) assert.ok(pid === null || /^[0-9a-f-]{36}$/.test(pid));
    }
    // the internal ids of this account never appear in any error text the API gives for bad requests
    const internal = [w.owner.accountId, w.owner.userId].map(String).filter((s) => s.length >= 4);
    const errors = [];
    for (const [method, path, body] of [['get', `/tenants/${randomUUID()}`], ['post', '/tenancies', { tenant_id: randomUUID(), room_id: randomUUID(), start_date: '2026-03-01' }],
      ['patch', `/rooms/${randomUUID()}`, { name: 'x' }], ['get', '/dues?property_id=zzz'], ['post', '/tenants', { name: 'x', phone: '1' }]]) {
      const res = await w.o[method === 'delete' ? 'del' : method](path, body);
      errors.push(JSON.stringify(res.body));
    }
    for (const text of errors) for (const n of internal) assert.ok(!text.includes(n), `error text "${text}" holds the internal id ${n}`);
  });
});
