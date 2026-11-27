'use strict';

// Brick U6: the owner's team (staff users) and the one list of what staff can and cannot do.

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const registry = require('./route_registry');
const { STAFF_CAN, STAFF_CANNOT } = require('../src/modules/team/abilities');

after(f.closeAll);

const API = '/api/v1';
const call = (token) => ({
  get: (path) => f.http().get(`${API}${path}`).set(f.auth(token)),
  post: (path, body = {}) => f.http().post(`${API}${path}`).set(f.auth(token)).send(body),
  patch: (path, body = {}) => f.http().patch(`${API}${path}`).set(f.auth(token)).send(body),
});

async function logs(accountId, action) {
  const [rows] = await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ? ORDER BY `id`', [accountId, action]);
  return rows;
}

describe('team: create, list, update', () => {
  let owner;
  let other;
  let o;
  let ob;
  before(async () => {
    owner = await f.createAccount({ name: 'Team Co', userName: 'The Owner' });
    other = await f.createAccount({ name: 'Other Team Co' });
    o = call(f.tokenFor(owner));
    ob = call(f.tokenFor(other));
  });
  after(f.cleanup);

  it('the owner adds a staff member: role is staff, status active, the phone is stored in full, nothing internal is returned', async () => {
    const phone = f.randomPhone();
    const res = await o.post('/staff', { name: '  Ravi Kumar ', phone });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const s = res.body.staff;
    assert.equal(s.name, 'Ravi Kumar');
    assert.equal(s.phone, `+91${phone}`);
    assert.equal(s.role, 'staff');
    assert.equal(s.status, 'active');
    assert.equal(s.has_password, false);
    assert.match(s.public_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(Object.keys(s).sort(), ['created_at', 'has_authenticator', 'has_password', 'name', 'phone', 'public_id', 'role', 'status']);
    const [[row]] = await f.fx.query('SELECT `role`, `owner_account_id`, `password_hash` FROM `user` WHERE `public_id` = ?', [s.public_id]);
    assert.equal(row.role, 'staff');
    assert.equal(row.owner_account_id, owner.accountId);
    assert.equal(row.password_hash, null);
  });

  it('GET lists only this account\'s staff, newest first, with the plain words of what staff can and cannot do', async () => {
    await o.post('/staff', { name: 'Second Staff', phone: f.randomPhone() });
    const res = await o.get('/staff');
    assert.equal(res.status, 200);
    assert.ok(res.body.staff.length >= 2);
    assert.ok(res.body.staff.every((s) => s.role === 'staff'), 'the owner is not in the staff list');
    assert.equal(res.body.staff[0].name, 'Second Staff');
    assert.deepEqual(res.body.abilities.can, STAFF_CAN.map((a) => a.text));
    assert.deepEqual(res.body.abilities.cannot, STAFF_CANNOT.map((a) => a.text));
    assert.equal((await ob.get('/staff')).body.staff.length, 0, 'the other owner sees nobody');
  });

  it('validates the body: name, phone, and no field outside name and phone', async () => {
    const bad = [
      [{ phone: f.randomPhone() }, /name/], [{ name: '', phone: f.randomPhone() }, /name/], [{ name: 5, phone: f.randomPhone() }, /name/],
      [{ name: 'x'.repeat(101), phone: f.randomPhone() }, /at most 100/],
      [{ name: 'A' }, /phone/], [{ name: 'A', phone: '12345' }, /phone/], [{ name: 'A', phone: 12345678901 }, /phone/], [{ name: 'A', phone: '5123456789' }, /phone/],
      [{ name: 'A', phone: f.randomPhone(), role: 'owner' }, /field not allowed: role/],
      [{ name: 'A', phone: f.randomPhone(), owner_account_id: 1 }, /field not allowed: owner_account_id/],
      [{ name: 'A', phone: f.randomPhone(), status: 'inactive' }, /field not allowed: status/],
      [{ name: 'A', phone: f.randomPhone(), password: 'secret123' }, /field not allowed: password/],
      [{ name: 'A', phone: f.randomPhone(), password_hash: 'x' }, /field not allowed: password_hash/],
    ];
    for (const [body, pattern] of bad) {
      const res = await o.post('/staff', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern, JSON.stringify(body));
    }
    assert.equal((await f.http().post(`${API}/staff`).set(f.auth(f.tokenFor(owner))).send('[1]').set('Content-Type', 'application/json')).status, 400);
  });

  it('a phone already used in the account is a 409: another staff member, the owner, or a deactivated staff member (with the hint)', async () => {
    const phone = f.randomPhone();
    const first = await o.post('/staff', { name: 'Dup One', phone });
    assert.equal(first.status, 201);
    for (const formatted of [phone, `+91${phone}`, `${phone.slice(0, 5)} ${phone.slice(5)}`]) {
      const again = await o.post('/staff', { name: 'Dup Two', phone: formatted });
      assert.equal(again.status, 409, formatted);
      assert.equal(again.body.error, 'this phone number is already used in this account');
    }
    const asOwner = await o.post('/staff', { name: 'Same as owner', phone: owner.phone });
    assert.equal(asOwner.status, 409);
    assert.equal((await o.patch(`/staff/${first.body.staff.public_id}`, { status: 'inactive' })).status, 200);
    const afterOff = await o.post('/staff', { name: 'Dup Three', phone });
    assert.equal(afterOff.status, 409);
    assert.match(afterOff.body.error, /deactivated, reactivate them instead/);
    // The same phone in another account is a different person's business: allowed.
    assert.equal((await ob.post('/staff', { name: 'Elsewhere', phone })).status, 201);
  });

  it('a second owner gets 404 on someone else\'s staff member and nothing changes', async () => {
    const made = (await o.post('/staff', { name: 'Isolated', phone: f.randomPhone() })).body.staff;
    for (const body of [{ name: 'Hijack' }, { status: 'inactive' }]) {
      const res = await ob.patch(`/staff/${made.public_id}`, body);
      assert.equal(res.status, 404);
      assert.equal(res.body.error, 'staff not found');
    }
    const [[row]] = await f.fx.query('SELECT `name`, `status` FROM `user` WHERE `public_id` = ?', [made.public_id]);
    assert.deepEqual({ name: row.name, status: row.status }, { name: 'Isolated', status: 'active' });
    // an unknown id and a malformed id read the same
    assert.equal((await o.patch('/staff/nope', { name: 'x' })).status, 404);
  });

  it('PATCH changes the name and the status, refuses other fields, an empty body and bad values', async () => {
    const made = (await o.post('/staff', { name: 'Patchable', phone: f.randomPhone() })).body.staff;
    const path = `/staff/${made.public_id}`;
    const renamed = await o.patch(path, { name: 'Patched Name' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.staff.name, 'Patched Name');
    for (const [body, pattern] of [
      [{}, /nothing to change/], [{ phone: '9876500000' }, /field not allowed: phone/], [{ role: 'owner' }, /field not allowed: role/],
      [{ status: 'suspended' }, /status must be one of/], [{ name: '' }, /name/], [{ owner_account_id: 2 }, /field not allowed/],
    ]) {
      const res = await o.patch(path, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    const same = await o.patch(path, { status: 'active', name: 'Patched Name' });
    assert.equal(same.status, 200, 'saying what is already true is not an error');
  });

  it('the owner can not edit or deactivate their own account here, and a tenant row is not a staff member', async () => {
    const self = await o.patch(`/staff/${owner.userPublicId}`, { status: 'inactive' });
    assert.equal(self.status, 409);
    assert.equal(self.body.error, 'you can not change your own account here');
    assert.equal((await o.patch(`/staff/${owner.userPublicId}`, { name: 'Me' })).status, 409);
    const [[row]] = await f.fx.query('SELECT `name`, `status` FROM `user` WHERE `id` = ?', [owner.userId]);
    assert.deepEqual({ name: row.name, status: row.status }, { name: 'The Owner', status: 'active' });
    const tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'A Tenant' });
    assert.equal((await o.patch(`/staff/${tenant.userPublicId}`, { status: 'inactive' })).status, 404);
  });

  it('staff and tenants get 403 on every /staff route, nobody signed in gets 401', async () => {
    const staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Peeking Staff' });
    staff.accountId = owner.accountId;
    staff.accountPublicId = owner.accountPublicId;
    const tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'Peeking Tenant' });
    tenant.accountId = owner.accountId;
    tenant.accountPublicId = owner.accountPublicId;
    const target = (await o.post('/staff', { name: 'Target', phone: f.randomPhone() })).body.staff.public_id;
    for (const who of [staff, tenant]) {
      const c = call(f.tokenFor(who));
      assert.equal((await c.get('/staff')).status, 403);
      assert.equal((await c.post('/staff', { name: 'X', phone: f.randomPhone() })).status, 403);
      assert.equal((await c.patch(`/staff/${target}`, { status: 'inactive' })).status, 403);
    }
    assert.equal((await f.http().get(`${API}/staff`)).status, 401);
    const [[row]] = await f.fx.query('SELECT `status` FROM `user` WHERE `public_id` = ?', [target]);
    assert.equal(row.status, 'active');
  });

  it('writes audit rows in the same transaction, with only the last 4 digits of the phone', async () => {
    const phone = f.randomPhone();
    const made = (await o.post('/staff', { name: 'Audited Person', phone })).body.staff;
    await o.patch(`/staff/${made.public_id}`, { name: 'Audited Renamed' });
    await o.patch(`/staff/${made.public_id}`, { status: 'inactive' });
    await o.patch(`/staff/${made.public_id}`, { status: 'active' });
    const created = (await logs(owner.accountId, 'staff.create')).filter((r) => r.entity_public_id === made.public_id);
    const updated = (await logs(owner.accountId, 'staff.update')).filter((r) => r.entity_public_id === made.public_id);
    const off = (await logs(owner.accountId, 'staff.deactivate')).filter((r) => r.entity_public_id === made.public_id);
    assert.equal(created.length, 1);
    assert.equal(updated.length, 2, 'the rename and the reactivation');
    assert.equal(off.length, 1);
    for (const row of [...created, ...updated, ...off]) {
      assert.equal(row.entity_type, 'user');
      assert.equal(row.actor_role, 'owner');
      assert.equal(row.actor_user_id, owner.userId);
      const text = `${row.summary} ${JSON.stringify(row.changes)}`;
      assert.ok(!text.includes(phone), `the full phone must not be logged: ${text}`);
      assert.ok(!text.includes(`+91${phone}`));
    }
    assert.match(created[0].summary, new RegExp(`phone ending ${phone.slice(-4)}`));
    assert.match(off[0].summary, /Deactivated staff member/);
    assert.deepEqual(off[0].changes.status, { from: 'active', to: 'inactive' });
  });

  it('an audit failure rolls the change back (the row is written in the same transaction)', async () => {
    const pool = require('../src/db/pool');
    const original = pool.getConnection.bind(pool);
    pool.getConnection = async () => {
      const conn = await original();
      const query = conn.query.bind(conn);
      conn.query = (sql, ...rest) => {
        if (typeof sql === 'string' && /INSERT INTO `activity_log`/.test(sql)) return Promise.reject(Object.assign(new Error('boom'), { code: 'ER_FAKE_AUDIT' }));
        return query(sql, ...rest);
      };
      return conn;
    };
    const phone = f.randomPhone();
    try {
      const res = await o.post('/staff', { name: 'Never Saved', phone });
      assert.equal(res.status, 500);
    } finally {
      pool.getConnection = original;
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `user` WHERE `phone` = ?', [`+91${phone}`]), 0);
  });
});

describe('team: what deactivation does', () => {
  let owner;
  let o;
  before(async () => {
    owner = await f.createAccount({ name: 'Deactivation Co' });
    o = call(f.tokenFor(owner));
  });
  after(f.cleanup);

  it('a deactivated staff token stops working on the very next request, a reactivated one works at once', async () => {
    const made = (await o.post('/staff', { name: 'Leaving', phone: f.randomPhone() })).body.staff;
    const [[row]] = await f.fx.query('SELECT `id` FROM `user` WHERE `public_id` = ?', [made.public_id]);
    const token = f.tokenFor({ userId: row.id, userPublicId: made.public_id, role: 'staff', accountId: owner.accountId, accountPublicId: owner.accountPublicId });
    const s = call(token);
    assert.equal((await s.get('/properties')).status, 200, 'works, and is now in the 60 second cache');
    assert.equal((await o.patch(`/staff/${made.public_id}`, { status: 'inactive' })).status, 200);
    const refused = await s.get('/properties');
    assert.equal(refused.status, 401, 'no waiting for the cache to expire');
    assert.deepEqual(refused.body, { error: 'unauthorized' });
    assert.equal((await s.get('/auth/me')).status, 401);
    assert.equal((await o.patch(`/staff/${made.public_id}`, { status: 'active' })).status, 200);
    assert.equal((await s.get('/properties')).status, 200, 'the same token works again after reactivation');
  });

  it('a deactivated staff member can not sign in, with a password or with a one time code, and can again after reactivation', async () => {
    const phone = f.randomPhone();
    const created = (await o.post('/staff', { name: 'Sign In Test', phone })).body;
    const made = created.staff;
    // first sign in with the code of the authenticator app (the QR the owner was shown), then set a password
    const otp = await f.http().post(`${API}/auth/request-otp`).send({ phone });
    assert.equal(otp.status, 200);
    assert.equal(otp.body.method, 'authenticator');
    const appCode = require('../src/modules/platform/totp').codeAt(created.authenticator.secret, require('../src/modules/platform/totp').stepNow());
    const verified = await f.http().post(`${API}/auth/verify-otp`).send({ phone, code: appCode });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.user.role, 'staff');
    assert.equal(verified.body.user.public_id, made.public_id);
    const set = await call(verified.body.token).post('/auth/set-password', { password: 'staff-pass-123' });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone, password: 'staff-pass-123' })).status, 200);

    assert.equal((await o.patch(`/staff/${made.public_id}`, { status: 'inactive' })).status, 200);
    assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone, password: 'staff-pass-123' })).status, 401);
    const otp2 = await f.http().post(`${API}/auth/request-otp`).send({ phone });
    const refused = await f.http().post(`${API}/auth/verify-otp`).send({ phone, code: otp2.body.devCode });
    assert.equal(refused.status, 401);

    assert.equal((await o.patch(`/staff/${made.public_id}`, { status: 'active' })).status, 200);
    assert.equal((await f.http().post(`${API}/auth/login-password`).send({ phone, password: 'staff-pass-123' })).status, 200);
  });
});

describe('the list of what staff can and cannot do matches the real rules', () => {
  const find = (line) => {
    const [method, path] = line.split(' ');
    return registry.find((r) => r.method === method && r.path === `${API}${path}`);
  };

  it('every "can" route allows staff in the route registry', () => {
    for (const ability of STAFF_CAN) {
      assert.ok(ability.routes.length > 0, ability.text);
      for (const line of ability.routes) {
        const route = find(line);
        assert.ok(route, `${line} (${ability.text}) is not in the route registry`);
        assert.ok(route.roles.includes('staff'), `${ability.text}: ${line} does not allow staff`);
      }
    }
  });

  it('every "cannot" route refuses staff in the route registry', () => {
    for (const ability of STAFF_CANNOT) {
      assert.ok(ability.routes.length > 0, ability.text);
      for (const line of ability.routes) {
        const route = find(line);
        assert.ok(route, `${line} (${ability.text}) is not in the route registry`);
        assert.ok(!route.roles.includes('staff'), `${ability.text}: ${line} allows staff`);
      }
    }
  });

  it('every route that is owner only is covered by a "cannot" line or is a known owner screen route', () => {
    const covered = new Set(STAFF_CANNOT.flatMap((a) => a.routes.map((l) => `${API}${l.split(' ')[1]}|${l.split(' ')[0]}`)));
    // owner only for reasons that are not a staff ability the Team screen lists (the screens and the pay link are shared)
    const other = new Set([`${API}/auth/set-password|POST`, `${API}/auth/2fa-method|PUT`]);
    for (const route of registry.filter((r) => r.roles.length === 1 && r.roles[0] === 'owner')) {
      const id = `${route.path}|${route.method}`;
      assert.ok(covered.has(id) || other.has(id), `${route.method} ${route.path} is owner only but the Team screen does not say so`);
    }
  });

  it('staff really get 403 on the "cannot" routes and are let in on the "can" routes (live check)', async () => {
    const owner = await f.createAccount({ name: 'Ability Co' });
    const staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Ability Staff' });
    staff.accountId = owner.accountId;
    staff.accountPublicId = owner.accountPublicId;
    const token = f.tokenFor(staff);
    try {
      for (const ability of STAFF_CANNOT) {
        for (const line of ability.routes) {
          const [method, path] = line.split(' ');
          const url = `${API}${path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000')}`;
          const res = await f.http()[method.toLowerCase()](url).set(f.auth(token)).send({});
          assert.equal(res.status, 403, `${line} gave ${res.status}`);
        }
      }
      for (const ability of STAFF_CAN) {
        for (const line of ability.routes) {
          const [method, path] = line.split(' ');
          const url = `${API}${path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000')}`;
          const res = await f.http()[method.toLowerCase()](url).set(f.auth(token)).send({});
          assert.ok(res.status !== 401 && res.status !== 403, `${line} gave ${res.status}`);
        }
      }
    } finally {
      await f.cleanup();
    }
  });
});

describe('/auth/me tells the Account screen whether a password is set', () => {
  after(f.cleanup);
  it('has_password is false until a password is set, true after, and never carries the hash', async () => {
    const acct = await f.createAccount({ name: 'Me Co' });
    const before = await f.http().get(`${API}/auth/me`).set(f.auth(f.tokenFor(acct)));
    assert.equal(before.status, 200);
    assert.equal(before.body.user.has_password, false);
    const set = await f.http().post(`${API}/auth/set-password`).set(f.auth(f.tokenFor(acct))).send({ password: 'long-enough-1' });
    assert.equal(set.status, 200);
    const after = await f.http().get(`${API}/auth/me`).set(f.auth(set.body.token));
    assert.equal(after.body.user.has_password, true);
    assert.ok(!JSON.stringify(after.body).includes('hash'));
  });
});
