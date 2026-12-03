'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scrubSentryLog, scrubSentryTransaction } = require('../src/observability/scrub');
const rt = require('../src/config/runtimeSettings');

test('log scrub redacts secrets and keeps status_code', () => {
  const l = scrubSentryLog({ level: 'info', message: 'otp sent Bearer abcdefghijkl aadhaar 1234 5678 9012', attributes: { password: 'x', otp_code: '123456', status_code: 500, 'http.response.status_code': 200, request_id: 'r1' } });
  assert.ok(!/abcdefghijkl|1234 5678/.test(l.message));
  assert.equal(l.attributes.password, '[redacted]');
  assert.equal(l.attributes.otp_code, '[redacted]');
  assert.equal(l.attributes.status_code, 500);
  assert.equal(l.attributes['http.response.status_code'], 200);
  assert.equal(l.attributes.request_id, 'r1');
});

test('transaction scrub drops bodies, headers and queries, keeps all spans', () => {
  const spans = Array.from({ length: 150 }, (_, i) => ({ description: `GET /x?token=abc${i}`, data: { 'http.query': 'token=abc', 'url.full': 'https://a/b?otp=1', 'http.response.status_code': 200, authorization: 'z' } }));
  const t = scrubSentryTransaction({ transaction: 'GET /api/v1/x', request: { url: 'https://a/b?token=1', headers: { cookie: 'c' }, data: { password: 'p' }, cookies: {} }, user: { id: 7, email: 'a@b.c' }, spans });
  assert.equal(t.spans.length, 150);
  assert.equal(t.spans[0].description, 'GET /x');
  assert.deepEqual(Object.keys(t.spans[0].data).sort(), ['http.response.status_code', 'url.full']);
  assert.equal(t.spans[0].data['url.full'], 'https://a/b');
  assert.equal(t.request.headers, undefined);
  assert.equal(t.request.data, undefined);
  assert.equal(t.request.url, 'https://a/b');
  assert.deepEqual(t.user, { id: 7 });
});

test('trace sample rate setting validates 0 to 1', () => {
  const def = rt.DEFS.find((d) => d.key === 'SENTRY_TRACES_SAMPLE_RATE');
  for (const ok of ['0', '1', '0.2', '.5', '0.05']) assert.equal(rt.validate(def, ok), ok);
  for (const bad of ['2', '-1', 'abc', '1.5', '']) assert.throws(() => rt.validate(def, bad), /0 to 1/);
});
