'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
// The helper sets the test environment, so it must load before the app code does.
const { f } = require('./helpers/world');
const request = require('supertest');

after(async () => { await f.closeAll(); });

// A cached /api answer replays its old X-Refreshed-Token on a 304 and signs the person out, so every /api answer is no-store.
describe('api caching', () => {
  it('api answers carry Cache-Control: no-store', async () => {
    const res = await request(require('../src/app')).get('/api/v1/auth/config');
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
  });
});
