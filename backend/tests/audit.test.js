'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const audit = require('../src/modules/audit/audit.service');
const { ACTIONS } = require('../src/modules/audit/actions');

const API = '/api/v1';
const UA = 'audit-test-agent';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

after(f.closeAll);

const logRows = async (accountId, where = '', params = []) => {
  const [rows] = await f.fx.query(`SELECT * FROM \`activity_log\` WHERE \`owner_account_id\` = ? ${where} ORDER BY \`id\``, [accountId, ...params]);
  return rows;
};
const logCount = async (accountId) => f.count('SELECT COUNT(*) FROM `activity_log` WHERE `owner_account_id` = ?', [accountId]);
const withHeaders = (token, extra = {}) => ({ ...f.auth(token), 'User-Agent': UA, ...extra });

describe('one audit row per successful write', () => {
  let acct;
  let rows;
  let ids;
  const requestId = randomUUID();

  before(async () => {
    acct = await f.createAccount({ name: 'Audit Co', password: 'audit password 1' });
    const h = withHeaders(f.tokenFor(acct));
    const call = (method, url, body, headers = h) => f.http()[method](`${API}${url}`).set(headers).send(body);
    ids = {};

    const bad = await call('post', '/properties', {});
    assert.equal(bad.status, 400);
    assert.equal((await call('patch', `/properties/${randomUUID()}`, { name: 'x' })).status, 404);

    const created = await call('post', '/properties', { name: 'Audit House', type: 'pg', amenities: ['wifi'] }, { ...h, 'X-Request-Id': requestId });
    assert.equal(created.status, 201);
    assert.equal(created.headers['x-request-id'], requestId);
    ids.property = created.body.property.public_id;
    ids.defaultBuilding = created.body.default_building.public_id;

    assert.equal((await call('patch', `/properties/${ids.property}`, { name: 'Audit House 2', description: 'first note' })).status, 200);
    assert.equal((await call('patch', `/properties/${ids.property}`, { description: 'first note' })).status, 200, 'no change');
    assert.equal((await call('patch', `/properties/${ids.property}`, { latitude: 12.5 })).status, 200);
    assert.equal((await call('patch', `/properties/${ids.property}`, { latitude: 12.5 })).status, 200, 'same decimal again, no change');
    assert.equal((await call('patch', `/properties/${ids.property}`, { amenities: ['wifi', 'ac'] })).status, 200);

    const building = await call('post', `/properties/${ids.property}/buildings`, { name: 'Annex' });
    ids.building = building.body.building.public_id;
    assert.equal((await call('post', `/properties/${ids.property}/buildings`, { name: 'Annex' })).status, 409);
    assert.equal((await call('patch', `/buildings/${ids.building}`, { name: 'Annex 2' })).status, 200);

    const floor = await call('post', `/buildings/${ids.defaultBuilding}/floors`, { label: 'Ground', sort_order: 0 });
    ids.floor = floor.body.floor.public_id;
    assert.equal((await call('patch', `/floors/${ids.floor}`, { label: 'Ground floor' })).status, 200);
    assert.equal((await call('post', `/buildings/${ids.defaultBuilding}/floors`, { label: 'Ground floor' })).status, 409);

    const meter = await call('post', `/properties/${ids.property}/meter-groups`, { name: 'Main meter', meter_number: 'M-1' });
    ids.meter = meter.body.meter_group.public_id;
    assert.equal((await call('patch', `/meter-groups/${ids.meter}`, { split_method: 'sub_meter' })).status, 200);

    const room = await call('post', `/floors/${ids.floor}/rooms`, { name: '101', sharing_type: 'double', capacity: 2, base_rent_paise: 450000, meter_group_id: ids.meter });
    assert.equal(room.status, 201);
    ids.room = room.body.room.public_id;
    assert.equal((await call('patch', `/rooms/${ids.room}`, { capacity: 3, base_rent_paise: 500000, meter_group_id: null })).status, 200);
    assert.equal((await call('patch', `/rooms/${ids.room}`, { capacity: 1 })).status, 409, 'below the bed count');

    const bed = await call('post', `/rooms/${ids.room}/beds`, { label: 'C' });
    assert.equal(bed.status, 201);
    ids.bed = bed.body.bed.public_id;
    assert.equal((await call('patch', `/beds/${ids.bed}`, { status: 'reserved' })).status, 200);
    assert.equal((await call('delete', `/beds/${ids.bed}`)).status, 200);
    assert.equal((await call('delete', `/rooms/${ids.room}`)).status, 200);
    assert.equal((await call('delete', `/meter-groups/${ids.meter}`)).status, 200);
    assert.equal((await call('delete', `/floors/${ids.floor}`)).status, 200);
    assert.equal((await call('delete', `/buildings/${ids.building}`)).status, 200);
    assert.equal((await call('delete', `/properties/${ids.property}`)).status, 200);

    rows = await logRows(acct.accountId);
  });
  after(f.cleanup);

  it('exactly one row per successful action, in order, and none for failed or unchanged requests', () => {
    assert.deepEqual(rows.map((r) => r.action), [
      'property.create', 'property.update', 'property.update', 'property.update',
      'building.create', 'building.update',
      'floor.create', 'floor.update',
      'meter_group.create', 'meter_group.update',
      'room.create', 'room.update',
      'bed.create', 'bed.update', 'bed.delete',
      'room.delete', 'meter_group.delete', 'floor.delete', 'building.delete', 'property.delete',
    ]);
  });

  it('every row has the right actor, request context and a UTC time', async () => {
    for (const r of rows) {
      assert.equal(r.actor_user_id, acct.userId);
      assert.equal(r.actor_role, 'owner');
      assert.equal(r.owner_account_id, acct.accountId);
      assert.match(r.request_id, UUID_RE);
      assert.equal(r.user_agent, UA);
      assert.ok(r.ip && r.ip.length <= 45);
      assert.match(r.public_id, UUID_RE);
      assert.ok(r.summary.length > 0 && r.summary.length <= 255);
    }
    assert.equal(rows[0].request_id, requestId, 'the incoming x-request-id is used');
    assert.notEqual(rows[1].request_id, requestId);
    const [[age]] = await f.fx.query('SELECT MIN(TIMESTAMPDIFF(SECOND, `created_at`, UTC_TIMESTAMP(3))) AS lo, MAX(TIMESTAMPDIFF(SECOND, `created_at`, UTC_TIMESTAMP(3))) AS hi FROM `activity_log` WHERE `owner_account_id` = ?', [acct.accountId]);
    assert.ok(Number(age.lo) >= 0 && Number(age.hi) < 120, 'created_at is the UTC time of the write');
  });

  it('entity type and public id point at the right record', () => {
    const expect = [
      ['property', ids.property], ['property', ids.property], ['property', ids.property], ['property', ids.property],
      ['building', ids.building], ['building', ids.building],
      ['floor', ids.floor], ['floor', ids.floor],
      ['meter_group', ids.meter], ['meter_group', ids.meter],
      ['room', ids.room], ['room', ids.room],
      ['bed', ids.bed], ['bed', ids.bed], ['bed', ids.bed],
      ['room', ids.room], ['meter_group', ids.meter], ['floor', ids.floor], ['building', ids.building], ['property', ids.property],
    ];
    rows.forEach((r, i) => assert.deepEqual([r.entity_type, r.entity_public_id], expect[i], `row ${i} ${r.action}`));
  });

  it('changes hold only the whitelisted fields as {field: {from, to}}, with money in paise', () => {
    const [propCreate, propName, propLat, propAmenities, , , , , , , roomCreate, roomUpdate, , bedUpdate] = rows.map((r) => r.changes);

    assert.deepEqual(propCreate.name, { from: null, to: 'Audit House' });
    assert.deepEqual(propCreate.amenities, { from: null, to: ['wifi'] });
    assert.deepEqual(propName, { name: { from: 'Audit House', to: 'Audit House 2' }, description: { from: null, to: 'first note' } });
    assert.deepEqual(propLat, { latitude: { from: null, to: 12.5 } });
    assert.deepEqual(propAmenities, { amenities: { from: ['wifi'], to: ['wifi', 'ac'] } });

    assert.deepEqual(roomCreate.name, { from: null, to: '101' });
    assert.deepEqual(roomCreate.capacity, { from: null, to: 2 });
    assert.deepEqual(roomCreate.base_rent_paise, { from: null, to: 450000 });
    assert.deepEqual(roomCreate.meter_group_id, { from: null, to: ids.meter });
    assert.deepEqual(roomUpdate, {
      capacity: { from: 2, to: 3 },
      base_rent_paise: { from: 450000, to: 500000 },
      meter_group_id: { from: ids.meter, to: null },
    });
    assert.deepEqual(bedUpdate, { status: { from: 'vacant', to: 'reserved' } });

    for (const i of [15, 16, 17, 18, 19]) assert.ok(rows[i].changes.name || rows[i].changes.label, `delete row ${i} names what was removed`);
    assert.deepEqual(rows[19].changes.name, { from: 'Audit House 2', to: null });

    const allowed = new Set(['name', 'type', 'gender_policy', 'address_line', 'area', 'city', 'state', 'pincode', 'latitude', 'longitude', 'description', 'amenities', 'status',
      'label', 'sort_order', 'meter_number', 'split_method', 'sharing_type', 'capacity', 'base_rent_paise', 'meter_group_id',
      'unit_category', 'rent_basis', 'bhk', 'area_sqft', 'furnishing', 'gst_override', 'gst_rate_bps_override', 'rent_paise']);
    for (const r of rows) {
      for (const [field, change] of Object.entries(r.changes || {})) {
        assert.ok(allowed.has(field), `unexpected field ${field} in ${r.action}`);
        assert.deepEqual(Object.keys(change).sort(), ['from', 'to']);
      }
    }
  });

  it('the summaries read as plain text and mention the beds that were created or removed', () => {
    assert.equal(rows[10].summary, 'Added room "101" with 2 beds');
    assert.match(rows[0].summary, /^Created property "Audit House"/);
    assert.match(rows[11].summary, /^Updated room "101": capacity, base_rent_paise, meter_group_id$/);
    assert.match(rows[15].summary, /^Deleted room "101" and its 2 beds$/, 'bed C was removed before the room');
  });

  it('no secrets, tokens, hashes or phone numbers end up in any row', () => {
    const text = JSON.stringify(rows);
    for (const needle of [acct.phone, acct.e164, 'audit password 1', '$2a$', '$2b$', 'eyJ', 'password_hash', 'devCode']) {
      assert.ok(!text.includes(needle), `found ${needle}`);
    }
  });
});

describe('auth events', () => {
  after(f.cleanup);

  const requestCode = async (phone) => (await f.http().post(`${API}/auth/request-otp`).send({ phone })).body.devCode;
  const noSecrets = (rows, acct, extra = []) => {
    const text = JSON.stringify(rows);
    for (const needle of [acct.phone, acct.e164, '$2a$', '$2b$', 'eyJ', 'password_hash', ...extra]) assert.ok(!text.includes(needle), `found ${needle}`);
  };

  it('a one time code login records the user, not the phone, and a wrong code records nothing', async () => {
    const acct = await f.createAccount({ name: 'Otp Audit' });
    const code = await requestCode(acct.phone);
    const wrong = code === '000000' ? '111111' : '000000';
    assert.equal((await f.http().post(`${API}/auth/verify-otp`).send({ phone: acct.phone, code: wrong })).status, 401);
    assert.equal(await logCount(acct.accountId), 0);

    const ok = await f.http().post(`${API}/auth/verify-otp`).set('User-Agent', UA).send({ phone: acct.phone, code });
    assert.equal(ok.status, 200);
    const rows = await logRows(acct.accountId);
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.action, 'auth.login_otp');
    assert.equal(r.entity_type, 'user');
    assert.equal(r.entity_public_id, acct.userPublicId);
    assert.equal(r.actor_user_id, acct.userId);
    assert.equal(r.actor_role, 'owner');
    assert.equal(r.changes, null);
    assert.equal(r.user_agent, UA);
    assert.match(r.request_id, UUID_RE);
    noSecrets(rows, acct, [code]);
  });

  it('several accounts: the 409 records nothing, the chosen login records one row in that account only', async () => {
    const first = await f.createAccount({ name: 'Multi One' });
    const second = await f.createAccountWithPhone(first.phone, { name: 'Multi Two', role: 'staff' });
    const code = await requestCode(first.phone);
    assert.equal((await f.http().post(`${API}/auth/verify-otp`).send({ phone: first.phone, code })).status, 409);
    assert.equal(await logCount(first.accountId) + await logCount(second.accountId), 0);

    const ok = await f.http().post(`${API}/auth/verify-otp`).send({ phone: first.phone, code, ownerAccountPublicId: second.accountPublicId });
    assert.equal(ok.status, 200);
    assert.equal(await logCount(first.accountId), 0);
    const rows = await logRows(second.accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_role, 'staff');
    assert.equal(rows[0].actor_user_id, second.userId);
  });

  it('a password login records one row, and failed or locked attempts record none', async () => {
    const acct = await f.createAccount({ name: 'Pw Audit', password: 'login audit pw 1' });
    for (let i = 0; i < 5; i += 1) assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone: acct.phone, password: 'wrong wrong 1' })).status, 401);
    assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone: acct.phone, password: 'login audit pw 1' })).status, 429);
    assert.equal(await logCount(acct.accountId), 0, 'failures and lockouts are not in the audit trail');

    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` = ?', [acct.e164]);
    assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone: acct.phone, password: 'login audit pw 1' })).status, 200);
    const rows = await logRows(acct.accountId);
    assert.deepEqual(rows.map((r) => r.action), ['auth.login_password']);
    assert.equal(rows[0].entity_public_id, acct.userPublicId);
    noSecrets(rows, acct, ['login audit pw 1']);
  });

  it('setting or changing a password records one row, a wrong current password records none', async () => {
    const fresh = await f.createAccount({ name: 'Set Audit' });
    const token = f.tokenFor(fresh);
    const first = await f.http().post(`${API}/auth/set-password`).set(f.auth(token)).send({ password: 'brand new pw 1' });
    assert.equal(first.status, 200);
    let rows = await logRows(fresh.accountId);
    assert.deepEqual(rows.map((r) => [r.action, r.summary]), [['auth.password_set', 'Set a password']]);

    const wrong = await f.http().post(`${API}/auth/set-password`).set(f.auth(first.body.token)).send({ password: 'another new pw 2', currentPassword: 'not the password 1' });
    assert.equal(wrong.status, 403);
    assert.equal(await logCount(fresh.accountId), 1);

    const changed = await f.http().post(`${API}/auth/set-password`).set(f.auth(first.body.token)).send({ password: 'another new pw 2', currentPassword: 'brand new pw 1' });
    assert.equal(changed.status, 200);
    rows = await logRows(fresh.accountId);
    assert.deepEqual(rows.map((r) => r.summary), ['Set a password', 'Changed own password']);
    noSecrets(rows, fresh, ['brand new pw 1', 'another new pw 2', first.body.token, changed.body.token]);
  });
});

describe('request id', () => {
  it('a valid incoming id is kept, anything else is replaced, and every response carries one', async () => {
    const mine = randomUUID();
    const kept = await f.http().get('/health').set('X-Request-Id', mine.toUpperCase());
    assert.equal(kept.headers['x-request-id'], mine, 'lower cased');
    for (const bad of ['not-a-uuid', 'x'.repeat(100), '12345678-1234-1234-1234-12345678901g', `${mine}-extra`]) {
      const res = await f.http().get('/health').set('X-Request-Id', bad);
      assert.match(res.headers['x-request-id'], UUID_RE);
      assert.notEqual(res.headers['x-request-id'], bad);
    }
    const none = await f.http().get('/health');
    assert.match(none.headers['x-request-id'], UUID_RE);
    const other = await f.http().get('/health');
    assert.notEqual(none.headers['x-request-id'], other.headers['x-request-id']);
    const notFound = await f.http().get('/nope');
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers['x-request-id'], UUID_RE);
  });

  it('browsers may read the header across origins', async () => {
    const res = await f.http().get('/health').set('Origin', 'http://localhost:5173');
    assert.match(res.headers['access-control-expose-headers'] || '', /X-Request-Id/i);
  });
});

describe('audit failures and atomicity', () => {
  let acct;
  let h;
  let floorId;
  let propertyId;

  before(async () => {
    acct = await f.createAccount({ name: 'Failure Co' });
    const s = await f.buildStructure(acct, 'F');
    h = withHeaders(s.token);
    floorId = s.floorId;
    propertyId = s.propertyId;
  });
  after(f.cleanup);

  function breakAuditInsert(target) {
    const real = target.query.bind(target);
    mock.method(target, 'query', async (sql, ...rest) => {
      if (typeof sql === 'string' && /INSERT INTO `activity_log`/.test(sql)) throw Object.assign(new Error('secret value inside message'), { code: 'ER_FAKE_AUDIT' });
      return real(sql, ...rest);
    });
  }

  it('a failing audit insert never fails the request, on the pool path and the transaction path', async () => {
    const errors = [];
    mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
    try {
      // pool path: deleting a meter group (a floor delete is a transaction since Brick T1, which protects tenancy history)
      const extra = await f.http().post(`${API}/properties/${propertyId}/meter-groups`).set(h).send({ name: 'Temp meter' });
      const before = await logCount(acct.accountId);
      breakAuditInsert(f.appPool);
      const del = await f.http().delete(`${API}/meter-groups/${extra.body.meter_group.public_id}`).set(h);
      assert.equal(del.status, 200);
      mock.restoreAll();
      mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
      assert.equal(await logCount(acct.accountId), before, 'no audit row was written');
      assert.equal(await f.count('SELECT COUNT(*) FROM `meter_group` WHERE `public_id` = ?', [extra.body.meter_group.public_id]), 0, 'the delete itself happened');

      // transaction path: creating a room
      const realGet = f.appPool.getConnection.bind(f.appPool);
      mock.method(f.appPool, 'getConnection', async () => {
        const conn = await realGet();
        const real = conn.query.bind(conn);
        conn.query = async (sql, ...rest) => {
          if (typeof sql === 'string' && /INSERT INTO `activity_log`/.test(sql)) throw Object.assign(new Error('secret value inside message'), { code: 'ER_FAKE_AUDIT' });
          return real(sql, ...rest);
        };
        return conn;
      });
      const room = await f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send({ name: 'NO-AUDIT', sharing_type: 'single', capacity: 1, base_rent_paise: 100 });
      assert.equal(room.status, 201, 'the room is still created');
      assert.equal(await f.count('SELECT COUNT(*) FROM `room` WHERE `name` = ?', ['NO-AUDIT']), 1);
      assert.equal((await logRows(acct.accountId, 'AND `entity_public_id` = ?', [room.body.room.public_id])).length, 0);
    } finally {
      mock.restoreAll();
    }
    assert.ok(errors.some((e) => /audit record failed action=meter_group.delete code=ER_FAKE_AUDIT/.test(e)));
    assert.ok(errors.some((e) => /audit record failed action=room.create code=ER_FAKE_AUDIT/.test(e)));
    assert.ok(errors.every((e) => !e.includes('secret value')), 'only the error code is logged, never its message');
  });

  it('inside a transaction the audit row commits with the data and rolls back with it', async () => {
    const created = await f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send({ name: 'WITH-AUDIT', sharing_type: 'double', capacity: 2, base_rent_paise: 100 });
    assert.equal(created.status, 201);
    assert.equal((await logRows(acct.accountId, "AND `action` = 'room.create' AND `entity_public_id` = ?", [created.body.room.public_id])).length, 1, 'committed with the room');

    const realGet = f.appPool.getConnection.bind(f.appPool);
    let beds = 0;
    mock.method(f.appPool, 'getConnection', async () => {
      const conn = await realGet();
      const real = conn.query.bind(conn);
      conn.query = async (sql, ...rest) => {
        if (typeof sql === 'string' && /INSERT INTO `bed`/.test(sql)) {
          beds += 1;
          if (beds === 2) throw new Error('forced failure for the test');
        }
        return real(sql, ...rest);
      };
      return conn;
    });
    const before = await logCount(acct.accountId);
    try {
      const failed = await f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send({ name: 'ROLLED-BACK', sharing_type: 'double', capacity: 2, base_rent_paise: 100 });
      assert.equal(failed.status, 500);
    } finally {
      mock.restoreAll();
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `room` WHERE `name` = ?', ['ROLLED-BACK']), 0);
    assert.equal(await logCount(acct.accountId), before, 'no audit row for a rolled back room');
  });

  it('a property created in a transaction has its row, and a failed property leaves no row', async () => {
    const before = await logCount(acct.accountId);
    const realGet = f.appPool.getConnection.bind(f.appPool);
    mock.method(f.appPool, 'getConnection', async () => {
      const conn = await realGet();
      const real = conn.query.bind(conn);
      conn.query = async (sql, ...rest) => {
        if (typeof sql === 'string' && /INSERT INTO `building`/.test(sql)) throw new Error('forced failure for the test');
        return real(sql, ...rest);
      };
      return conn;
    });
    try {
      assert.equal((await f.http().post(`${API}/properties`).set(h).send({ name: 'Never Saved', type: 'pg' })).status, 500);
    } finally {
      mock.restoreAll();
    }
    assert.equal(await logCount(acct.accountId), before);
    assert.ok(propertyId);
  });
});

describe('redaction and limits in record()', () => {
  let acct;
  before(async () => { acct = await f.createAccount({ name: 'Redact Co' }); });
  after(f.cleanup);
  const ctx = () => ({ ownerAccountId: acct.accountId, actorUserId: acct.userId, actorRole: 'owner', ip: '203.0.113.9', userAgent: UA, requestId: randomUUID() });

  it('recognises sensitive keys by word, so pincode survives but password_hash does not', () => {
    for (const key of ['password', 'password_hash', 'code_hash', 'devCode', 'currentPassword', 'OTP', 'token', 'Authorization', 'client_secret']) assert.equal(audit.isSensitiveKey(key), true, key);
    for (const key of ['pincode', 'name', 'base_rent_paise', 'encoded', 'tokenless'.slice(0, 0) || 'label', 'description']) assert.equal(audit.isSensitiveKey(key), false, key);
  });

  it('redacts sensitive fields, nested values and truncates long text', async () => {
    const long = 'x'.repeat(5000);
    const ok = await audit.record(ctx(), {
      action: ACTIONS.PROPERTY_UPDATE, entityType: 'property', entityPublicId: randomUUID(),
      summary: 's'.repeat(400),
      changes: {
        password: { from: 'old secret', to: 'new secret' },
        password_hash: { from: '$2b$10$abc', to: '$2b$10$def' },
        code: { from: '123456', to: '654321' },
        token: { from: 'eyJabc', to: 'eyJdef' },
        pincode: { from: '560001', to: '560002' },
        description: { from: long, to: { note: 'fine', access_token: 'eyJnested' } },
      },
    });
    assert.equal(ok, true);
    const [row] = await logRows(acct.accountId);
    assert.equal(row.summary.length, 255);
    for (const key of ['password', 'password_hash', 'code', 'token']) assert.deepEqual(row.changes[key], { from: '[redacted]', to: '[redacted]' }, key);
    assert.deepEqual(row.changes.pincode, { from: '560001', to: '560002' });
    assert.ok(row.changes.description.from.length <= 1003);
    assert.deepEqual(row.changes.description.to, { note: 'fine', access_token: '[redacted]' });
    const text = JSON.stringify(row);
    for (const needle of ['old secret', 'new secret', '$2b$10$', '123456', '654321', 'eyJ']) assert.ok(!text.includes(needle), needle);
  });

  it('refuses unknown actions and a missing account, without throwing', async () => {
    const errors = [];
    mock.method(console, 'error', (...args) => errors.push(args.join(' ')));
    try {
      assert.equal(await audit.record(ctx(), { action: 'agreement.change', entityType: 'tenancy', summary: 'reserved name' }), false);
      assert.equal(await audit.record({}, { action: ACTIONS.PROPERTY_CREATE, entityType: 'property', summary: 'x' }), false);
      assert.equal(await audit.record(undefined, { action: ACTIONS.PROPERTY_CREATE, entityType: 'property', summary: 'x' }), false);
    } finally {
      mock.restoreAll();
    }
    assert.equal(errors.length, 3);
    assert.equal((await logRows(acct.accountId, "AND `action` = 'tenant.create'")).length, 0);
  });
});

describe('tenant isolation of the audit trail', () => {
  let a;
  let b;
  let aStructure;
  let bStructure;

  before(async () => {
    a = await f.createAccount({ name: 'Iso A' });
    b = await f.createAccount({ name: 'Iso B' });
    aStructure = await f.buildStructure(a, 'A');
    bStructure = await f.buildStructure(b, 'B');
  });
  after(f.cleanup);

  const list = (token, query = '') => f.http().get(`${API}/activity${query}`).set(f.auth(token));

  it('each owner sees only their own rows', async () => {
    const resA = await list(aStructure.token, '?limit=100');
    const resB = await list(bStructure.token, '?limit=100');
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.equal(resA.body.items.length, 4, 'property, floor, meter group and room (the default building is part of property.create)');
    assert.equal(resB.body.items.length, 4);
    const idsA = new Set(resA.body.items.map((i) => i.public_id));
    const idsB = new Set(resB.body.items.map((i) => i.public_id));
    for (const id of idsA) assert.ok(!idsB.has(id));
    const entitiesA = new Set(resA.body.items.map((i) => i.entity_public_id));
    for (const key of ['propertyId', 'buildingId', 'floorId', 'meterGroupId', 'roomId']) {
      assert.ok(entitiesA.has(aStructure[key]) || key === 'buildingId', `A sees its ${key}`);
      assert.ok(!resB.body.items.some((i) => i.entity_public_id === aStructure[key]), `B must not see A ${key}`);
      assert.ok(!resA.body.items.some((i) => i.entity_public_id === bStructure[key]), `A must not see B ${key}`);
    }
    for (const item of [...resA.body.items, ...resB.body.items]) assert.equal(item.actor.public_id, item.actor.role === 'owner' ? item.actor.public_id : null);
    assert.ok(resA.body.items.every((i) => i.actor.public_id === a.userPublicId));
    assert.ok(resB.body.items.every((i) => i.actor.public_id === b.userPublicId));
  });

  it('filters never reach across accounts', async () => {
    const res = await list(bStructure.token, '?entity_type=property&limit=100');
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 1);
    assert.ok(res.body.items.every((i) => i.entity_type === 'property' && i.entity_public_id === bStructure.propertyId));
  });

  it('another account cannot use a cursor from this account', async () => {
    const resA = await list(aStructure.token, '?limit=100');
    const foreignCursor = resA.body.items[0].public_id;
    const res = await list(bStructure.token, `?before=${foreignCursor}`);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'before is not a valid cursor');
    const unknown = await list(bStructure.token, `?before=${randomUUID()}`);
    assert.deepEqual([unknown.status, unknown.body.error], [400, res.body.error], 'same answer as for an unknown cursor');
  });

  it('a staff member of account A is refused, and the rows belong to account A only in the database', async () => {
    const staff = await f.addUser(a.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Staff A' });
    staff.accountId = a.accountId;
    staff.accountPublicId = a.accountPublicId;
    assert.equal((await list(f.tokenFor(staff))).status, 403);
    const [[wrong]] = await f.fx.query('SELECT COUNT(*) AS n FROM `activity_log` WHERE `owner_account_id` = ? AND `entity_public_id` IN (?, ?)', [b.accountId, aStructure.propertyId, aStructure.roomId]);
    assert.equal(Number(wrong.n), 0);
  });

  it('deleting an account removes its own trail and leaves other accounts untouched', async () => {
    const temp = await f.createAccount({ name: 'Temp Iso' });
    const t = await f.buildStructure(temp, 'T');
    assert.equal(await logCount(temp.accountId), 4);
    const beforeB = await logCount(b.accountId);
    await f.fx.query('DELETE FROM `owner_account` WHERE `id` = ?', [temp.accountId]);
    assert.equal(await logCount(temp.accountId), 0);
    assert.equal(await logCount(b.accountId), beforeB);
    assert.ok(t.token);
  });
});

describe('GET /activity is owner only and well shaped', () => {
  let owner;
  let staff;
  let tenant;
  let token;
  const get = (t, query = '') => f.http().get(`${API}/activity${query}`).set(f.auth(t));

  before(async () => {
    owner = await f.createAccount({ name: 'List Co' });
    token = f.tokenFor(owner);
    staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Sita Staff' });
    tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'A Tenant' });
    for (const u of [staff, tenant]) { u.accountId = owner.accountId; u.accountPublicId = owner.accountPublicId; }
    const prop = await f.http().post(`${API}/properties`).set(f.auth(token)).send({ name: 'List House', type: 'pg' });
    const building = prop.body.default_building.public_id;
    const staffH = f.auth(f.tokenFor(staff));
    for (let i = 0; i < 6; i += 1) {
      const res = await f.http().post(`${API}/buildings/${building}/floors`).set(staffH).send({ label: `F${i}`, sort_order: i });
      assert.equal(res.status, 201);
    }
  });
  after(f.cleanup);

  it('401 without a token, 403 for tenant and staff, 200 for the owner', async () => {
    assert.equal((await f.http().get(`${API}/activity`)).status, 401);
    assert.equal((await get(f.tokenFor(tenant))).status, 403);
    assert.equal((await get(f.tokenFor(staff))).status, 403);
    assert.equal((await get('not.a.token')).status, 401);
    const ok = await get(token);
    assert.equal(ok.status, 200);
    assert.deepEqual(Object.keys(ok.body).sort(), ['items', 'next_cursor']);
  });

  it('items have exactly the agreed fields and no ip, user agent, changes or numeric id', async () => {
    const res = await get(token);
    assert.ok(res.body.items.length >= 7);
    for (const item of res.body.items) {
      assert.deepEqual(Object.keys(item).sort(), ['action', 'actor', 'created_at', 'entity_public_id', 'entity_type', 'public_id', 'summary']);
      assert.deepEqual(Object.keys(item.actor).sort(), ['name', 'public_id', 'role']);
      assert.match(item.public_id, UUID_RE);
      assert.match(item.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const text = JSON.stringify(res.body);
    for (const key of ['"ip"', '"user_agent"', '"changes"', '"id"', 'owner_account_id', 'actor_user_id', 'request_id']) assert.ok(!text.includes(key), key);
    assert.ok(!text.includes(UA));
  });

  it('shows who did it, newest first, including a staff member by name and role', async () => {
    const res = await get(token);
    const ids = res.body.items.map((i) => i.created_at);
    assert.deepEqual(ids, [...ids].sort().reverse());
    const staffItems = res.body.items.filter((i) => i.actor.role === 'staff');
    assert.equal(staffItems.length, 6);
    assert.ok(staffItems.every((i) => i.actor.name === 'Sita Staff' && i.actor.public_id === staff.userPublicId && i.action === 'floor.create'));
    const ownerItem = res.body.items.find((i) => i.action === 'property.create');
    assert.equal(ownerItem.actor.role, 'owner');
  });

  it('pages with an opaque cursor: no gaps, no repeats, and the last page has no cursor', async () => {
    const seen = [];
    let cursor = null;
    let pages = 0;
    do {
      const res = await get(token, `?limit=3${cursor ? `&before=${cursor}` : ''}`);
      assert.equal(res.status, 200);
      assert.ok(res.body.items.length <= 3);
      seen.push(...res.body.items.map((i) => i.public_id));
      cursor = res.body.next_cursor;
      if (cursor) assert.match(cursor, UUID_RE, 'the cursor is a public id, never a number');
      pages += 1;
    } while (cursor && pages < 20);
    const all = await get(token, '?limit=100');
    assert.deepEqual(seen, all.body.items.map((i) => i.public_id));
    assert.equal(new Set(seen).size, seen.length);
    assert.equal(all.body.next_cursor, null);
    assert.ok(pages >= 3);
  });

  it('limit defaults to 25, is capped at 100 and rejects nonsense', async () => {
    const big = await f.createAccount({ name: 'Big Log' });
    const rows = [];
    for (let i = 0; i < 130; i += 1) rows.push([randomUUID(), big.accountId, big.userId, 'owner', 'floor.create', 'floor', randomUUID(), `Bulk ${i}`]);
    await f.fx.query(
      'INSERT INTO `activity_log` (`public_id`, `owner_account_id`, `actor_user_id`, `actor_role`, `action`, `entity_type`, `entity_public_id`, `summary`, `created_at`) VALUES ' +
      rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))').join(','),
      rows.flat()
    );
    const t = f.tokenFor(big);
    const def = await get(t);
    assert.equal(def.body.items.length, 25);
    assert.ok(def.body.next_cursor);
    const capped = await get(t, '?limit=500');
    assert.equal(capped.status, 200);
    assert.equal(capped.body.items.length, 100);
    assert.ok(capped.body.next_cursor);
    assert.equal((await get(t, '?limit=100')).body.items.length, 100);
    assert.equal((await get(t, '?limit=1')).body.items.length, 1);
    for (const bad of ['0', '-1', 'abc', '2.5', '1e3', '']) {
      const res = await get(t, `?limit=${bad}`);
      if (bad === '') assert.equal(res.status, 200, 'an empty limit means the default');
      else assert.equal(res.status, 400, `limit=${bad}`);
    }
    assert.equal((await get(t, '?limit=1&limit=2')).status, 400);
  });

  it('filters by entity type and action', async () => {
    const floors = await get(token, '?entity_type=floor&limit=100');
    assert.equal(floors.body.items.length, 6);
    assert.ok(floors.body.items.every((i) => i.entity_type === 'floor'));
    const created = await get(token, '?action=property.create');
    assert.equal(created.body.items.length, 1);
    const both = await get(token, '?entity_type=floor&action=floor.create&limit=100');
    assert.equal(both.body.items.length, 6);
    const none = await get(token, '?entity_type=floor&action=property.create');
    assert.deepEqual(none.body, { items: [], next_cursor: null });
    assert.deepEqual((await get(token, '?action=nothing.here')).body.items, []);
    for (const bad of ['Bad Value!', 'a b', "x';DROP", 'A'.repeat(70)]) {
      assert.equal((await get(token, `?action=${encodeURIComponent(bad)}`)).status, 400, bad);
      assert.equal((await get(token, `?entity_type=${encodeURIComponent(bad)}`)).status, 400, bad);
    }
  });

  it('filters by from and to as ISO 8601 UTC times', async () => {
    const minuteAgo = new Date(Date.now() - 60000).toISOString();
    const inAMinute = new Date(Date.now() + 60000).toISOString();
    assert.ok((await get(token, `?from=${minuteAgo}`)).body.items.length >= 7);
    assert.equal((await get(token, `?from=${inAMinute}`)).body.items.length, 0);
    assert.equal((await get(token, '?to=2000-01-01')).body.items.length, 0);
    assert.ok((await get(token, `?to=${inAMinute}`)).body.items.length >= 7);
    assert.ok((await get(token, `?from=${minuteAgo}&to=${inAMinute}`)).body.items.length >= 7);
    assert.ok((await get(token, '?from=2000-01-01')).body.items.length >= 7);
    const plusFive = new Date(Date.now() + 60000);
    const offset = `${plusFive.getUTCFullYear()}-${String(plusFive.getUTCMonth() + 1).padStart(2, '0')}-${String(plusFive.getUTCDate()).padStart(2, '0')}T${String(plusFive.getUTCHours()).padStart(2, '0')}:${String(plusFive.getUTCMinutes()).padStart(2, '0')}:00%2B00:00`;
    assert.equal((await get(token, `?from=${offset}`)).status, 200);
    for (const bad of ['yesterday', '2026-13-45', '12/31/2026', 'now']) {
      assert.equal((await get(token, `?from=${encodeURIComponent(bad)}`)).status, 400, bad);
      assert.equal((await get(token, `?to=${encodeURIComponent(bad)}`)).status, 400, bad);
    }
  });

  it('rejects a malformed cursor', async () => {
    for (const bad of ['abc', '12', "1' OR '1'='1", `${randomUUID()}x`]) {
      const res = await get(token, `?before=${encodeURIComponent(bad)}`);
      assert.equal(res.status, 400, bad);
      assert.equal(res.body.error, 'before is not a valid cursor');
    }
  });
});

describe('the audit trail is append only', () => {
  const srcDir = path.join(__dirname, '..', 'src');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const files = walk(srcDir).filter((p) => p.endsWith('.js'));

  it('only the audit service touches the table, and only with INSERT and SELECT', () => {
    const sqlUse = /(INSERT\s+INTO|UPDATE|DELETE\s+FROM|FROM|JOIN|TRUNCATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE)\s+\\?`?activity_log/i;
    const touching = files.filter((p) => sqlUse.test(fs.readFileSync(p, 'utf8')));
    assert.deepEqual(touching.map((p) => path.relative(srcDir, p)), [path.join('modules', 'audit', 'audit.service.js')]);

    const text = fs.readFileSync(touching[0], 'utf8');
    assert.ok(!/UPDATE\s+`?activity_log/i.test(text), 'no UPDATE');
    assert.ok(!/DELETE\s+FROM\s+`?activity_log/i.test(text), 'no DELETE');
    assert.ok(!/TRUNCATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE/i.test(text), 'no DDL');
    assert.ok(/INSERT INTO \\`activity_log\\`/.test(text) || /INSERT INTO `activity_log`/.test(text), 'inserts');
  });

  it('no code anywhere builds table names dynamically from user input for this table', () => {
    for (const p of files) {
      const text = fs.readFileSync(p, 'utf8');
      assert.ok(!/(UPDATE|DELETE FROM)\s+\$\{/i.test(text) || p.endsWith('scopedRepo.js'), `${path.basename(p)} builds a write on a variable table`);
    }
  });

  it('the repo helpers that do write generically are fixed to the property tables', () => {
    const repo = fs.readFileSync(path.join(srcDir, 'modules', 'properties', 'properties.repo.js'), 'utf8');
    assert.ok(!repo.includes('activity_log'));
    const tables = [...repo.matchAll(/table: '([a-z_]+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(tables, ['bed', 'building', 'floor', 'meter_group', 'property', 'property_config', 'room']);
  });
});
