'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const otpCleanup = require('../src/jobs/otp_cleanup');

const API = '/api/v1';
const nowSeconds = () => Math.floor(Date.now() / 1000);

after(f.closeAll);

const setPw = (token, body) => f.http().post(`${API}/auth/set-password`).set(f.auth(token)).send(body);
const loginPw = (body) => f.http().post(`${API}/auth/login-password`).send(body);
const userRow = async (userId) => {
  const [[row]] = await f.fx.query('SELECT `password_hash`, `password_changed_at` FROM `user` WHERE `id` = ?', [userId]);
  return row;
};
const failuresFor = async (e164) => {
  const [[row]] = await f.fx.query('SELECT `failures` FROM `login_throttle` WHERE `phone` = ?', [e164]);
  return row ? Number(row.failures) : 0;
};

describe('set-password', () => {
  after(f.cleanup);

  it('a user with no password yet can set one with the normal token', async () => {
    const acct = await f.createAccount();
    assert.equal((await userRow(acct.userId)).password_hash, null);
    const res = await setPw(f.tokenFor(acct), { password: 'first password 1' });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, true);
    assert.ok(res.body.token);
    const row = await userRow(acct.userId);
    assert.match(row.password_hash, /^\$2[aby]\$/);
    assert.ok(row.password_changed_at, 'password_changed_at is set');
    assert.equal((await loginPw({ phone: acct.phone, password: 'first password 1' })).status, 200);
  });

  it('with an existing password, currentPassword is required and must match', async () => {
    const acct = await f.createAccount({ password: 'old password 1' });
    const token = f.tokenFor(acct);

    const missing = await setPw(token, { password: 'new password 1' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error, 'current password is required');
    for (const bad of [123, null, ['x'], { a: 1 }, '']) {
      const res = await setPw(token, { password: 'new password 1', currentPassword: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }

    const wrong = await setPw(token, { password: 'new password 1', currentPassword: 'not the one 1' });
    assert.equal(wrong.status, 403, 'a wrong current password must not be a 401, the client signs out on 401');
    assert.equal(wrong.body.error, 'current password is incorrect');
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(token))).status, 200, 'the session is untouched');
    assert.equal((await loginPw({ phone: acct.phone, password: 'old password 1' })).status, 200, 'the password did not change');

    const ok = await setPw(token, { password: 'new password 1', currentPassword: 'old password 1' });
    assert.equal(ok.status, 200);
    assert.equal((await loginPw({ phone: acct.phone, password: 'new password 1' })).status, 200);
    assert.equal((await loginPw({ phone: acct.phone, password: 'old password 1' })).status, 401);
  });

  it('wrong current passwords count in the same lockout as password login', async () => {
    const acct = await f.createAccount({ password: 'lock password 1' });
    const token = f.tokenFor(acct);
    for (let i = 0; i < 5; i += 1) {
      const res = await setPw(token, { password: 'new password 2', currentPassword: 'wrong wrong 1' });
      assert.equal(res.status, 403, `failure ${i + 1}`);
    }
    assert.equal(await failuresFor(acct.e164), 5);

    const locked = await setPw(token, { password: 'new password 2', currentPassword: 'lock password 1' });
    assert.equal(locked.status, 429, 'locked even with the right current password');
    assert.equal(locked.body.error, 'too many attempts, try again later');
    const login = await loginPw({ phone: acct.phone, password: 'lock password 1' });
    assert.equal(login.status, 429, 'the password login is locked by the same counter');
    assert.equal((await userRow(acct.userId)).password_changed_at, null, 'nothing changed');
  });

  it('failed password logins also lock set-password', async () => {
    const acct = await f.createAccount({ password: 'shared lock 1' });
    for (let i = 0; i < 5; i += 1) await loginPw({ phone: acct.phone, password: 'wrong wrong 2' });
    const res = await setPw(f.tokenFor(acct), { password: 'new password 3', currentPassword: 'shared lock 1' });
    assert.equal(res.status, 429);
  });

  it('a correct current password resets the failure counter', async () => {
    const acct = await f.createAccount({ password: 'reset count 1' });
    const token = f.tokenFor(acct);
    for (let i = 0; i < 4; i += 1) await setPw(token, { password: 'new password 4', currentPassword: 'wrong wrong 3' });
    assert.equal(await failuresFor(acct.e164), 4);
    const ok = await setPw(token, { password: 'next password 4', currentPassword: 'reset count 1' });
    assert.equal(ok.status, 200);
    assert.equal(await failuresFor(acct.e164), 0);
  });

  it('the new password is validated', async () => {
    const acct = await f.createAccount({ password: 'valid check 1' });
    const token = f.tokenFor(acct);
    const base = { currentPassword: 'valid check 1' };
    for (const password of [undefined, null, 12345678, 'short', 'x'.repeat(73)]) {
      const res = await setPw(token, { ...base, password });
      assert.equal(res.status, 400, String(password).slice(0, 10));
    }
    const arr = await f.http().post(`${API}/auth/set-password`).set(f.auth(token)).set('Content-Type', 'application/json').send('[1]');
    assert.equal(arr.status, 400);
  });

  it('a tenant token is refused and no token is refused', async () => {
    const owner = await f.createAccount();
    const tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant' });
    tenant.accountId = owner.accountId;
    tenant.accountPublicId = owner.accountPublicId;
    assert.equal((await setPw(f.tokenFor(tenant), { password: 'tenant pass 1' })).status, 403);
    assert.equal((await f.http().post(`${API}/auth/set-password`).send({ password: 'whatever 12' })).status, 401);
  });
});

describe('password_changed_at ends older sessions', () => {
  after(f.cleanup);

  it('a new user has no password_changed_at, and existing tokens work', async () => {
    const acct = await f.createAccount();
    assert.equal((await userRow(acct.userId)).password_changed_at, null);
    const old = f.tokenWithIat(acct, nowSeconds() - 100000);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(old))).status, 200);
  });

  it('set-password ends every older session at once and returns a token that works', async () => {
    const acct = await f.createAccount({ password: 'session pass 1' });
    const older = f.tokenWithIat(acct, nowSeconds() - 60);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(older))).status, 200, 'cached as valid');

    const res = await setPw(f.tokenFor(acct), { password: 'session pass 2', currentPassword: 'session pass 1' });
    assert.equal(res.status, 200);

    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(older))).status, 401, 'the older token is refused immediately in this process');
    assert.equal((await f.http().get(`${API}/properties`).set(f.auth(older))).status, 401);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(res.body.token))).status, 200, 'the returned token works');
    const login = await loginPw({ phone: acct.phone, password: 'session pass 2' });
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(login.body.token))).status, 200, 'a new login works');
  });

  it('a change made outside this process (CLI reset) applies when the cache window ends', async () => {
    const acct = await f.createAccount();
    const older = f.tokenWithIat(acct, nowSeconds() - 60);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(older))).status, 200);

    await f.fx.query('UPDATE `user` SET `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ?', [acct.userId]);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(older))).status, 200, 'still inside the cache window');
    await f.sleep(1300);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(older))).status, 401, 'refused once the cache expired');
    assert.equal((await f.http().get(`${API}/properties`).set(f.auth(older))).status, 401);

    const fresh = f.tokenWithIat(acct, nowSeconds());
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(fresh))).status, 200, 'a token issued after the change works');
  });

  it('a token with a password change in the future of its issue time is refused, one at the same second is accepted', async () => {
    const acct = await f.createAccount();
    await f.fx.query('UPDATE `user` SET `password_changed_at` = UTC_TIMESTAMP() - INTERVAL 30 SECOND WHERE `id` = ?', [acct.userId]);
    const before = f.tokenWithIat(acct, nowSeconds() - 31);
    const after = f.tokenWithIat(acct, nowSeconds() - 29);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(before))).status, 401);
    assert.equal((await f.http().get(`${API}/auth/me`).set(f.auth(after))).status, 200);
  });
});

describe('bed capacity', () => {
  let a;
  let h;
  before(async () => {
    a = await f.buildStructure(await f.createAccount({ name: 'Capacity Co' }), 'A');
    h = f.auth(a.token);
  });
  after(f.cleanup);

  let n = 0;
  async function room(capacity, autoCreateBeds) {
    n += 1;
    const res = await f.http().post(`${API}/floors/${a.floorId}/rooms`).set(h)
      .send({ name: `CAP-${n}-${capacity}`, sharing_type: 'custom', capacity, base_rent_paise: 100, autoCreateBeds });
    assert.equal(res.status, 201);
    return res.body.room.public_id;
  }
  const addBed = (roomId, label) => f.http().post(`${API}/rooms/${roomId}/beds`).set(h).send({ label });
  const bedCount = (roomId) => f.count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id WHERE r.public_id = ?', [roomId]);
  const capacityOf = (roomId) => f.count('SELECT capacity FROM `room` WHERE public_id = ?', [roomId]);

  it('refuses a bed with 409 when the room already has capacity beds', async () => {
    const full = a.roomId;
    assert.equal(await bedCount(full), 2);
    const res = await addBed(full, 'Z');
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'room already has all 2 of its beds');
    assert.equal(await bedCount(full), 2);
  });

  it('beds can be added up to capacity, a freed place can be refilled, and a bed in another room does not count', async () => {
    const r = await room(2, false);
    assert.equal((await addBed(r, 'A')).status, 201);
    assert.equal((await addBed(r, 'B')).status, 201);
    assert.equal((await addBed(r, 'C')).status, 409);
    const beds = await f.http().get(`${API}/rooms/${r}/beds`).set(h);
    const del = await f.http().delete(`${API}/beds/${beds.body.beds[0].public_id}`).set(h);
    assert.equal(del.status, 200);
    assert.equal((await addBed(r, 'C')).status, 201);
    assert.equal(await bedCount(r), 2);
  });

  it('five requests at once for the last two places create exactly two beds', async () => {
    const r = await room(2, false);
    const results = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((label) => addBed(r, label)));
    assert.deepEqual(results.map((x) => x.status).sort(), [201, 201, 409, 409, 409]);
    assert.equal(await bedCount(r), 2);
  });

  it('PATCH capacity below the current bed count is 409 and changes nothing, and beds are never added or removed', async () => {
    const r = await room(3, true);
    assert.equal(await bedCount(r), 3);
    const res = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 2 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'capacity cannot be lower than the 3 beds already in this room');
    assert.equal(await capacityOf(r), 3);
    assert.equal(await bedCount(r), 3);

    const same = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 3 });
    assert.equal(same.status, 200);
    const more = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 5 });
    assert.equal(more.status, 200);
    assert.equal(more.body.room.capacity, 5);
    assert.equal(await bedCount(r), 3, 'raising capacity does not add beds');

    assert.equal((await addBed(r, 'X1')).status, 201);
    assert.equal((await addBed(r, 'X2')).status, 201);
    assert.equal((await addBed(r, 'X3')).status, 409);
    const lower = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 4 });
    assert.equal(lower.status, 409);
    assert.equal(lower.body.error, 'capacity cannot be lower than the 5 beds already in this room');
    assert.equal(await bedCount(r), 5, 'lowering capacity does not remove beds');
  });

  it('a one bed message reads correctly, and other fields can still change on a room that is over capacity', async () => {
    const r = await room(3, false);
    await addBed(r, 'A');
    const one = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 1, name: 'CAP-RENAMED-OK' });
    assert.equal(one.status, 200, 'capacity 1 with one bed is fine');
    await f.fx.query('INSERT INTO `bed` (`public_id`, `owner_account_id`, `room_id`, `label`, `status`) SELECT UUID(), `owner_account_id`, `id`, "LEGACY", "vacant" FROM `room` WHERE `public_id` = ?', [r]);
    assert.equal(await bedCount(r), 2, 'an over capacity room created outside the API');
    const blocked = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 1 });
    assert.equal(blocked.status, 200, 'unchanged capacity is not a reduction');
    const lower = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 2 });
    assert.equal(lower.status, 200);
    await f.fx.query('UPDATE `room` SET `capacity` = 5 WHERE `public_id` = ?', [r]);
    await addBed(r, 'B');
    const message = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 2 });
    assert.equal(message.status, 409);
    assert.equal(message.body.error, 'capacity cannot be lower than the 3 beds already in this room');
    const rename = await f.http().patch(`${API}/rooms/${r}`).set(h).send({ name: 'CAP-RENAMED-2' });
    assert.equal(rename.status, 200);
  });

  it('adding a bed and lowering capacity at the same moment never leaves more beds than capacity', async () => {
    const r = await room(3, false);
    await addBed(r, 'A');
    await addBed(r, 'B');
    const [bedRes, patchRes] = await Promise.all([addBed(r, 'C'), f.http().patch(`${API}/rooms/${r}`).set(h).send({ capacity: 2 })]);
    assert.ok([bedRes.status, patchRes.status].includes(409), 'one of the two must lose');
    assert.ok((await bedCount(r)) <= (await capacityOf(r)));
  });
});

describe('login_throttle purge in otp_cleanup', () => {
  const prefix = '+9190001';
  const phones = [];
  const rowPhone = (i) => {
    const p = `${prefix}${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}${i}`.slice(0, 13);
    phones.push(p);
    return p;
  };
  const ctx = (extra = {}) => ({ batchSize: 500, maxRows: 10000, deadline: Date.now() + 30000, ...extra });
  const exists = async (phone) => (await f.count('SELECT COUNT(*) FROM `login_throttle` WHERE `phone` = ?', [phone])) === 1;
  const insert = (phone, windowHoursAgo, lock) => f.fx.query(
    `INSERT INTO \`login_throttle\` (\`phone\`, \`failures\`, \`window_started_at\`, \`locked_until\`)
     VALUES (?, 3, UTC_TIMESTAMP() - INTERVAL ? MINUTE, ${lock})`,
    [phone, Math.round(windowHoursAgo * 60)]
  );

  after(async () => {
    for (const p of phones) await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` = ?', [p]);
    await f.cleanup();
  });

  it('deletes rows with no active lock and a window older than 24 hours, and keeps everything else', async () => {
    const oldNoLock = rowPhone(1);
    const oldExpiredLock = rowPhone(2);
    const oldActiveLock = rowPhone(3);
    const recent = rowPhone(4);
    const almostOld = rowPhone(5);
    await insert(oldNoLock, 25, 'NULL');
    await insert(oldExpiredLock, 25, 'UTC_TIMESTAMP() - INTERVAL 1 HOUR');
    await insert(oldActiveLock, 25, 'UTC_TIMESTAMP() + INTERVAL 10 MINUTE');
    await insert(recent, 1, 'NULL');
    await insert(almostOld, 23, 'NULL');

    const first = await otpCleanup.run(ctx());
    assert.ok(first.rows >= 2);
    assert.equal(first.truncated, false);
    assert.equal(await exists(oldNoLock), false);
    assert.equal(await exists(oldExpiredLock), false);
    assert.equal(await exists(oldActiveLock), true, 'an active lock is never purged');
    assert.equal(await exists(recent), true);
    assert.equal(await exists(almostOld), true);

    const second = await otpCleanup.run(ctx());
    assert.equal(second.rows, 0, 'idempotent: nothing left to delete');
    assert.equal(await exists(oldActiveLock), true);
    assert.equal(await exists(recent), true);
  });

  it('works in batches and respects the row limit, then finishes on the next run', async () => {
    const batch = [];
    for (let i = 0; i < 7; i += 1) {
      const p = rowPhone(i);
      batch.push(p);
      await insert(p, 30, 'NULL');
    }
    const remaining = async () => {
      let n = 0;
      for (const p of batch) if (await exists(p)) n += 1;
      return n;
    };

    const limited = await otpCleanup.run(ctx({ batchSize: 3, maxRows: 4 }));
    assert.equal(limited.rows, 4);
    assert.equal(limited.truncated, true);
    assert.equal(await remaining(), 3);

    const rest = await otpCleanup.run(ctx({ batchSize: 2 }));
    assert.equal(rest.rows, 3);
    assert.equal(rest.truncated, false);
    assert.equal(await remaining(), 0);
  });

  it('the cron command line removes them too and logs one line without phone numbers', async () => {
    const p = rowPhone(9);
    await insert(p, 48, 'NULL');
    const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'jobs', 'run.js'), 'otp_cleanup'], {
      cwd: path.join(__dirname, '..'),
      env: process.env,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /^job=otp_cleanup status=ok rows=\d+ truncated=0 /);
    assert.ok(!res.stdout.includes(p), 'no phone number in the log line');
    assert.equal(res.stdout.trim().split('\n').length, 1);
    assert.equal(await exists(p), false);
  });
});
