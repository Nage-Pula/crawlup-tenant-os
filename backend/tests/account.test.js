'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { parseUpiVpa } = require('../src/utils/upiVpa');

const API = '/api/v1';

after(f.closeAll);

const DEFAULT_REMINDERS = { enabled: true, pre_days: [3, 1], due_count: 4, after_daily: false };

describe('the shared VPA rule', () => {
  const fail = (message) => new Error(message);
  it('trims, accepts name@bank up to 100 characters, and clears on null or empty', () => {
    assert.equal(parseUpiVpa('  owner.name-1_x@okaxis ', 'v', fail), 'owner.name-1_x@okaxis');
    assert.equal(parseUpiVpa(`${'a'.repeat(94)}@upi`, 'v', fail).length, 98);
    assert.equal(parseUpiVpa(null, 'v', fail), null);
    assert.equal(parseUpiVpa('   ', 'v', fail), null);
    for (const bad of ['nobank', 'a@b', 'x@@upi', `${'a'.repeat(98)}@upi`, 'with space@upi', 5, [], {}]) {
      assert.throws(() => parseUpiVpa(bad, 'v', fail), Error, String(bad));
    }
  });
});

describe('account me: read and change the default UPI details', () => {
  let owner;
  let staff;
  let tenant;
  let h;
  let staffH;
  let tenantH;
  let other;
  let otherH;

  before(async () => {
    owner = await f.createAccount({ name: 'Upi Co' });
    h = f.auth(f.tokenFor(owner));
    staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'A Staff' });
    tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'A Tenant' });
    for (const u of [staff, tenant]) {
      u.accountId = owner.accountId;
      u.accountPublicId = owner.accountPublicId;
    }
    staffH = f.auth(f.tokenFor(staff));
    tenantH = f.auth(f.tokenFor(tenant));
    other = await f.createAccount({ name: 'Other Upi Co' });
    otherH = f.auth(f.tokenFor(other));
  });
  after(f.cleanup);

  const get = (headers = h) => f.http().get(`${API}/account/me`).set(headers);
  const patch = (body, headers = h) => f.http().patch(`${API}/account/me`).set(headers).send(body);
  const rows = async (accountId = owner.accountId) => {
    const [r] = await f.fx.query("SELECT `action`, `entity_type`, `entity_public_id`, `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'account.update' ORDER BY `id`", [accountId]);
    return r;
  };

  it('the owner gets the basics plus both UPI fields, null until set', async () => {
    const res = await get();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { account: { public_id: owner.accountPublicId, name: 'Upi Co', plan: 'trial', status: 'active', default_upi_vpa: null, payee_name: null, allow_tenant_edit: false, reminders: DEFAULT_REMINDERS } });
  });

  it('staff and tenants get the basics only, never the UPI fields', async () => {
    for (const headers of [staffH, tenantH]) {
      const res = await get(headers);
      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.body.account).sort(), ['name', 'plan', 'public_id', 'status']);
    }
    await patch({ default_upi_vpa: 'visible.owner@okaxis', payee_name: 'Owner Payee' });
    for (const headers of [staffH, tenantH]) {
      const text = JSON.stringify((await get(headers)).body);
      assert.ok(!text.includes('visible.owner') && !text.includes('Owner Payee'), 'not for staff or tenants');
    }
    await patch({ default_upi_vpa: null, payee_name: null });
  });

  it('PATCH stores trimmed values, returns the account and GET agrees', async () => {
    const res = await patch({ default_upi_vpa: '  rent.owner@okicici ', payee_name: '  Sri Lakshmi PG  ' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { account: { public_id: owner.accountPublicId, name: 'Upi Co', plan: 'trial', status: 'active', default_upi_vpa: 'rent.owner@okicici', payee_name: 'Sri Lakshmi PG', allow_tenant_edit: false, reminders: DEFAULT_REMINDERS } });
    assert.deepEqual((await get()).body, res.body);
    const one = await patch({ payee_name: 'Only The Payee' });
    assert.equal(one.body.account.default_upi_vpa, 'rent.owner@okicici', 'a field that is not sent stays');
    assert.equal(one.body.account.payee_name, 'Only The Payee');
  });

  it('null or an empty string clears a value, and an empty body changes nothing', async () => {
    await patch({ default_upi_vpa: 'clear.me@okaxis', payee_name: 'Clear Me' });
    const cleared = await patch({ default_upi_vpa: '   ', payee_name: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.account.default_upi_vpa, null);
    assert.equal(cleared.body.account.payee_name, null);
    await patch({ payee_name: 'Stays' });
    const same = await patch({});
    assert.equal(same.status, 200);
    assert.equal(same.body.account.payee_name, 'Stays');
    await patch({ payee_name: null });
  });

  it('validation: the VPA pattern and length, the payee name length and type', async () => {
    const bads = [
      { default_upi_vpa: 'nobank' }, { default_upi_vpa: 'a@b' }, { default_upi_vpa: 'x@@upi' }, { default_upi_vpa: `${'a'.repeat(98)}@upi` },
      { default_upi_vpa: 'with space@upi' }, { default_upi_vpa: 5 }, { default_upi_vpa: ['a@upi'] }, { default_upi_vpa: {} },
      { payee_name: 'P'.repeat(101) }, { payee_name: 7 }, { payee_name: ['x'] }, { payee_name: true },
    ];
    for (const body of bads) assert.equal((await patch(body)).status, 400, JSON.stringify(body));
    assert.equal((await patch([])).status, 400, 'an array is not a body');
    assert.equal((await patch({ payee_name: 'P'.repeat(100), default_upi_vpa: `${'a'.repeat(94)}@upi` })).status, 200);
    await patch({ payee_name: null, default_upi_vpa: null });
  });

  it('mass assignment: only the two fields can change, everything else is a 400 and nothing is written', async () => {
    const before = await get();
    for (const key of ['name', 'plan', 'status', 'public_id', 'id', 'owner_account_id', 'trial_ends_at', 'created_at', 'updated_at', 'role', 'default_upi_vpa_x']) {
      const res = await patch({ [key]: 'x', payee_name: 'Should Not Land' });
      assert.equal(res.status, 400, key);
      assert.equal(res.body.error, `field not allowed: ${key}`);
    }
    assert.deepEqual((await get()).body, before.body, 'a refused patch changes nothing, not even the allowed field next to it');
    const [[acc]] = await f.fx.query('SELECT `name`, `plan`, `status` FROM `owner_account` WHERE `id` = ?', [owner.accountId]);
    assert.deepEqual([acc.name, acc.plan, acc.status], ['Upi Co', 'trial', 'active']);
  });

  it('staff and tenants cannot change anything: 403, and nothing is written', async () => {
    const before = await get();
    for (const headers of [staffH, tenantH]) {
      const res = await patch({ default_upi_vpa: 'thief@upi', payee_name: 'Thief' }, headers);
      assert.equal(res.status, 403);
    }
    assert.deepEqual((await get()).body, before.body);
    assert.equal((await f.http().patch(`${API}/account/me`).send({ payee_name: 'x' })).status, 401, 'no token');
  });

  it('another account sees and changes only its own UPI details', async () => {
    await patch({ default_upi_vpa: 'only.mine@okaxis', payee_name: 'Mine' });
    const theirs = await get(otherH);
    assert.equal(theirs.body.account.public_id, other.accountPublicId);
    assert.equal(theirs.body.account.default_upi_vpa, null);
    assert.equal(theirs.body.account.payee_name, null);
    assert.ok(!JSON.stringify(theirs.body).includes('only.mine'));
    const changed = await patch({ default_upi_vpa: 'theirs.only@okicici' }, otherH);
    assert.equal(changed.body.account.default_upi_vpa, 'theirs.only@okicici');
    assert.equal((await get()).body.account.default_upi_vpa, 'only.mine@okaxis', 'account A is untouched');
    await patch({ default_upi_vpa: null, payee_name: null });
    await patch({ default_upi_vpa: null }, otherH);
  });

  it('the audit trail: account.update lists the changed keys, the VPA value is redacted, the payee name is not', async () => {
    const acct = await f.createAccount({ name: 'Audit Upi Co' });
    const headers = f.auth(f.tokenFor(acct));
    const res = await f.http().patch(`${API}/account/me`).set(headers).send({ default_upi_vpa: 'audit.secret@okaxis', payee_name: 'Audit Payee' });
    assert.equal(res.status, 200);
    let list = await rows(acct.accountId);
    assert.equal(list.length, 1);
    const row = list[0];
    assert.equal(row.entity_type, 'owner_account');
    assert.equal(row.entity_public_id, acct.accountPublicId);
    assert.deepEqual(Object.keys(row.changes).sort(), ['default_upi_vpa', 'payee_name']);
    assert.deepEqual(row.changes.default_upi_vpa, { from: '[redacted]', to: '[redacted]' });
    assert.deepEqual(row.changes.payee_name, { from: null, to: 'Audit Payee' });
    assert.equal(row.summary, 'Updated account settings: default_upi_vpa, payee_name');

    await f.http().patch(`${API}/account/me`).set(headers).send({ default_upi_vpa: 'audit.second@okicici' });
    await f.http().patch(`${API}/account/me`).set(headers).send({ payee_name: 'Audit Payee' });
    await f.http().patch(`${API}/account/me`).set(headers).send({});
    await f.http().patch(`${API}/account/me`).set(headers).send({ default_upi_vpa: 'bad' });
    list = await rows(acct.accountId);
    assert.equal(list.length, 2, 'no row for an unchanged value, an empty body or a refused patch');
    assert.deepEqual(Object.keys(list[1].changes), ['default_upi_vpa']);

    const [all] = await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ?', [acct.accountId]);
    const text = JSON.stringify(all);
    for (const secret of ['audit.secret', 'audit.second', 'okaxis', 'okicici']) assert.ok(!text.includes(secret), `${secret} is nowhere in the trail`);
    const activity = await f.http().get(`${API}/activity?limit=100`).set(headers);
    assert.ok(!JSON.stringify(activity.body).includes('audit.secret'));
    assert.ok(activity.body.items.some((i) => i.action === 'account.update' && i.entity_type === 'owner_account'));
  });

  it('the owner sets the days before, the count in the 72 hours and the daily nudge, and bad values are refused', async () => {
    const ok = await patch({ reminder_pre_days: [5, 2], reminder_due_count: 6, reminder_after_daily: true, reminder_enabled: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.account.reminders, { enabled: true, pre_days: [5, 2], due_count: 6, after_daily: true });
    assert.deepEqual((await patch({ reminder_pre_days: [] })).body.account.reminders.pre_days, []);
    for (const bad of [{ reminder_pre_days: [1, 3] }, { reminder_pre_days: [3, 3] }, { reminder_pre_days: [0] }, { reminder_pre_days: [31] }, { reminder_pre_days: [4, 3, 2, 1] }, { reminder_pre_days: '3,1' }, { reminder_due_count: 7 }, { reminder_due_count: -1 }, { reminder_due_count: 2.5 }, { reminder_enabled: 'yes' }]) {
      assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
    }
    await patch({ reminder_pre_days: [3, 1], reminder_due_count: 4, reminder_after_daily: false });
  });
});
