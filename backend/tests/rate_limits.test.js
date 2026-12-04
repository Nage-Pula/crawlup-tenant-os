'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
// The helper sets the test environment, so it must load before the app code does.
const { f } = require('./helpers/world');
const express = require('express');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { signToken } = require('../src/modules/auth/token.service');
const { createApiLimiter, createAuthLimiters } = require('../src/http/rateLimits');

after(async () => { await f.closeAll(); });

const tokenFor = (id) => signToken({ public_id: id, role: 'tenant' }, { public_id: randomUUID() });
const WINDOW = 15 * 60 * 1000;

// The app as nginx sees it: one proxy hop, so req.ip is the first X-Forwarded-For address.
function appWith({ userMax, ipMax, authMax, ipCeiling }) {
  const app = express();
  app.set('trust proxy', 1);
  app.use('/api', createApiLimiter({ userMax, ipMax, windowMs: WINDOW }));
  app.use(['/api/v1/auth/login-password'], express.json(), ...createAuthLimiters({ authMax, ipCeiling, windowMs: WINDOW }));
  app.get('/api/v1/ping', (req, res) => res.json({ ip: req.ip }));
  app.get('/api/v1/auth/config', (req, res) => res.json({ ok: true }));
  app.post('/api/v1/auth/login-password', (req, res) => res.json({ ok: true }));
  return app;
}

describe('rate limits behind the proxy', () => {
  it('uses the client address from X-Forwarded-For, never the proxy address', async () => {
    const res = await request(appWith({ userMax: 100, ipMax: 100 })).get('/api/v1/ping').set('X-Forwarded-For', '203.0.113.7');
    assert.equal(res.body.ip, '203.0.113.7');
  });

  it('unsigned calls are counted per IP: one address is limited, another is not', async () => {
    const app = appWith({ userMax: 100, ipMax: 3 });
    for (let i = 0; i < 3; i += 1) assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '198.51.100.1')).status, 200);
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '198.51.100.1')).status, 429);
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '198.51.100.2')).status, 200);
  });

  it('signed in people on one shared WiFi address do not share a bucket, and one person keeps theirs across addresses', async () => {
    const app = appWith({ userMax: 3, ipMax: 3 });
    const a = tokenFor(randomUUID());
    const b = tokenFor(randomUUID());
    for (let i = 0; i < 3; i += 1) assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.10').set('Authorization', `Bearer ${a}`)).status, 200);
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.10').set('Authorization', `Bearer ${a}`)).status, 429);
    // Same address, another person: still fine.
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.10').set('Authorization', `Bearer ${b}`)).status, 200);
    // The first person on a new address is still limited: the key is the user.
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.99').set('Authorization', `Bearer ${a}`)).status, 429);
  });

  it('a garbage token is counted as unsigned (by IP), not given a bucket of its own', async () => {
    const app = appWith({ userMax: 100, ipMax: 2 });
    for (let i = 0; i < 2; i += 1) await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.50').set('Authorization', `Bearer junk${i}`);
    assert.equal((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.50').set('Authorization', 'Bearer junk9')).status, 429);
  });

  it('a signed in person can make 900 reads in one window with the production defaults', async () => {
    const { RATE_LIMIT } = require('../src/config/env');
    const app = express();
    app.set('trust proxy', 1);
    app.use('/api', createApiLimiter({ userMax: 1000, ipMax: RATE_LIMIT.apiMax, windowMs: WINDOW }));
    app.get('/api/v1/ping', (req, res) => res.json({}));
    const token = tokenFor(randomUUID());
    let limited = 0;
    for (let i = 0; i < 900; i += 1) if ((await request(app).get('/api/v1/ping').set('X-Forwarded-For', '192.0.2.77').set('Authorization', `Bearer ${token}`)).status === 429) limited += 1;
    assert.equal(limited, 0);
  });

  it('login attempts: per IP and phone, /auth/config never counted, a wider per IP ceiling', async () => {
    const app = appWith({ userMax: 1000, ipMax: 1000, authMax: 3, ipCeiling: 4 });
    const ip = '192.0.2.200';
    for (let i = 0; i < 20; i += 1) assert.equal((await request(app).get('/api/v1/auth/config').set('X-Forwarded-For', ip)).status, 200);
    const login = (phone) => request(app).post('/api/v1/auth/login-password').set('X-Forwarded-For', ip).send({ phone, password: 'x' });
    for (let i = 0; i < 3; i += 1) assert.equal((await login('+911111111111')).status, 200);
    assert.equal((await login('+911111111111')).status, 429);
    // A flatmate on the same address with another phone is not locked out...
    assert.equal((await login('+922222222222')).status, 200);
    // ...until the whole address passes its ceiling (4 attempts counted so far).
    assert.equal((await login('+933333333333')).status, 429);
  });
});
