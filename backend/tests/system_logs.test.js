'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { logSystemEvent } = require('../src/modules/syslog/systemLog.service');
const { scrub } = require('../src/observability/scrub');

after(f.closeAll);
const wait = () => new Promise((r) => setTimeout(r, 150));

describe('system logs', () => {
  let a; let b;
  before(async () => {
    a = await f.createAccount({ name: 'Log A', password: 'log password 1' });
    b = await f.createAccount({ name: 'Log B', password: 'log password 2' });
    logSystemEvent({ ownerAccountId: a.ownerAccountId || a.accountId }, { source: 'ocr', level: 'warn', code: 'ocr.test', message: 'scan failed 1234 5678 9012', metadata: { password: 'x', utr_last4: '1234' } });
    logSystemEvent({ ownerAccountId: b.ownerAccountId || b.accountId }, { source: 'api', level: 'error', code: 'only.b', message: 'b only' });
    await wait();
  });

  it('is owner scoped, filterable, and scrubbed', async () => {
    const res = await f.http().get('/api/v1/system-logs?source=ocr').set(f.auth(f.tokenFor(a)));
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].event_code, 'ocr.test');
    assert.match(res.body.items[0].message, /\[aadhaar\]/);
    assert.equal(res.body.items[0].metadata.password, '[redacted]');
    assert.equal(res.body.counts.warn, 1);
    assert.equal(res.body.counts.error, 0);
    const none = await f.http().get('/api/v1/system-logs?search=only.b').set(f.auth(f.tokenFor(a)));
    assert.equal(none.body.total, 0);
  });

  it('scrub removes secrets', () => {
    const s = scrub({ totp_secret: 's', note: 'Bearer abcdefgh12345', nested: { pincode: '560001', token: 't' } });
    assert.equal(s.totp_secret, '[redacted]');
    assert.equal(s.nested.pincode, '560001');
    assert.equal(s.nested.token, '[redacted]');
    assert.equal(s.note, 'Bearer [token]');
  });
});
