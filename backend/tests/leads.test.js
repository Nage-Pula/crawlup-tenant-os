'use strict';

// Brick L1: the public lead endpoint of the company site.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { f, API } = require('./helpers/world');
const { createPublicRouter } = require('../src/modules/payments_p1/public.routes');

after(async () => {
  await f.fx.query("DELETE FROM `lead` WHERE `email` LIKE '%@leads-test.example'");
  await f.closeAll();
});

const good = (over = {}) => ({ name: 'Asha Rao', email: 'asha@leads-test.example', phone: '+91 98765 43210', message: 'We run a 40 bed PG and want a demo.', service: 'rental_saas', consent: true, website: '', ...over });
const post = (body) => f.http().post(`${API}/public/leads`).send(body);
const stored = (email) => f.count('SELECT COUNT(*) FROM `lead` WHERE `email` = ?', [email]);

describe('POST /public/leads', () => {
  it('stores a valid lead without a login and answers 201, with no IP or secret kept', async () => {
    const res = await post(good());
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { ok: true });
    const [[row]] = await f.fx.query("SELECT * FROM `lead` WHERE `email` = 'asha@leads-test.example'");
    assert.equal(row.service, 'rental_saas');
    assert.equal(row.source, 'site');
    assert.equal(row.consent, 1);
    assert.ok(!Object.keys(row).some((k) => /ip|agent/i.test(k)), 'no IP address or user agent column');
    assert.equal(res.headers['cache-control'], 'no-store');
  });

  it('validates every field: consent, email, name, message, phone, service and unknown fields', async () => {
    const before = await f.count('SELECT COUNT(*) FROM `lead`');
    for (const [label, body] of [
      ['no consent', good({ consent: false })], ['consent as text', good({ consent: 'true' })], ['bad email', good({ email: 'not-an-email' })], ['short name', good({ name: 'A' })],
      ['no message', good({ message: '' })], ['long message', good({ message: 'x'.repeat(2001) })], ['bad phone', good({ phone: 'abc' })], ['bad service', good({ service: 'hacking' })],
      ['unknown field', good({ owner_account_id: 1 })], ['array body', [good()]],
    ]) {
      const res = await post(body);
      assert.equal(res.status, 400, `${label} gave ${res.status}`);
      assert.ok(typeof res.body.error === 'string');
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `lead`'), before, 'nothing was stored');
    assert.equal((await post(good({ email: 'nophone@leads-test.example', phone: undefined, service: undefined }))).status, 201, 'phone and service are optional');
  });

  it('a bot that fills the hidden field is answered like a person and nothing is stored', async () => {
    const res = await post(good({ email: 'bot@leads-test.example', website: 'http://spam.example' }));
    assert.equal(res.status, 201);
    assert.equal(await stored('bot@leads-test.example'), 0);
  });

  it('logs nothing about the person', async () => {
    const seen = [];
    const keep = { log: console.log, error: console.error, warn: console.warn };
    for (const k of Object.keys(keep)) console[k] = (...a) => seen.push(a.join(' '));
    try {
      await post(good({ email: 'quiet@leads-test.example', name: 'Quiet Person' }));
      await post(good({ email: 'broken', name: 'Quiet Person' }));
    } finally { Object.assign(console, keep); }
    assert.ok(!seen.join('\n').match(/quiet|Quiet/), 'the log holds a name or an email');
  });

  it('is limited per IP, far below the login limit, on its own small app', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/public', createPublicRouter({ leadIpMax: 3, leadWindowMs: 60000 }));
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await request(app).post('/api/v1/public/leads').send(good({ email: `limit${i}@leads-test.example` }))).status);
    assert.deepEqual(codes, [201, 201, 201, 429, 429]);
    assert.equal(await stored('limit3@leads-test.example'), 0, 'a limited try stores nothing');
  });
});

describe('lead alert email (fail safe)', () => {
  const nodemailer = require('nodemailer');
  const realCreate = nodemailer.createTransport;
  const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'LEAD_ALERT_TO'];
  const saved = {};
  let sent; let behaviour;
  const settle = () => new Promise((r) => setTimeout(r, 200));
  const setEnv = (o) => { for (const k of keys) { if (o[k] === undefined) delete process.env[k]; else process.env[k] = o[k]; } };
  const logged = async (code) => (await f.fx.query('SELECT COUNT(*) AS n FROM `system_event_log` WHERE `event_code` = ?', [code]))[0][0].n;

  before(() => {
    for (const k of keys) saved[k] = process.env[k];
    nodemailer.createTransport = (opts) => ({ sendMail: async (m) => { sent.push({ opts, m }); if (behaviour === 'fail') { const e = new Error('smtp down smtp.secret.example'); e.code = 'ECONNECTION'; throw e; } return { messageId: 'x' }; } });
  });
  after(() => { nodemailer.createTransport = realCreate; setEnv(saved); });

  it('still stores the lead and skips quietly (one info log, no secret) when SMTP is not set', async () => {
    setEnv({}); sent = []; behaviour = 'ok';
    const before = await logged('email.lead_alert_skipped');
    const res = await post(good({ email: 'nosmtp@leads-test.example' }));
    assert.equal(res.status, 201);
    assert.equal(await stored('nosmtp@leads-test.example'), 1);
    await settle();
    assert.equal(sent.length, 0);
    assert.equal(await logged('email.lead_alert_skipped'), before + 1);
  });

  it('sends the alert through the SMTP transport when set, to LEAD_ALERT_TO, with the lead details', async () => {
    setEnv({ SMTP_HOST: 'smtp.test.example', SMTP_PORT: '465', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'CrawlUP <no-reply@test.example>', LEAD_ALERT_TO: 'sales@test.example' });
    sent = []; behaviour = 'ok';
    const res = await post(good({ email: 'smtp@leads-test.example' }));
    assert.equal(res.status, 201);
    await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].m.to, 'sales@test.example');
    assert.equal(sent[0].m.replyTo, 'smtp@leads-test.example');
    for (const part of ['Asha Rao', 'smtp@leads-test.example', '+91 98765 43210', 'rental_saas', '40 bed PG']) assert.ok(sent[0].m.text.includes(part), part);
    assert.equal(sent[0].opts.secure, true);
    assert.equal(sent[0].opts.host, 'smtp.test.example');
  });

  it('falls back to SMTP_FROM when LEAD_ALERT_TO is empty, and a honeypot or invalid lead sends nothing', async () => {
    setEnv({ SMTP_HOST: 'smtp.test.example', SMTP_FROM: 'no-reply@test.example' });
    sent = []; behaviour = 'ok';
    await post(good({ email: 'fallback@leads-test.example' }));
    await post(good({ email: 'bot@leads-test.example', website: 'http://spam' }));
    await post(good({ email: 'bad@leads-test.example', consent: false }));
    await settle();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].m.to, 'no-reply@test.example');
  });

  it('an SMTP error never fails the lead: it is logged with the error code only', async () => {
    setEnv({ SMTP_HOST: 'smtp.test.example', SMTP_FROM: 'no-reply@test.example' });
    sent = []; behaviour = 'fail';
    const before = await logged('email.send_failed');
    const res = await post(good({ email: 'smtpfail@leads-test.example' }));
    assert.equal(res.status, 201);
    assert.equal(await stored('smtpfail@leads-test.example'), 1);
    await settle();
    assert.equal(await logged('email.send_failed'), before + 1);
    const [[ev]] = await f.fx.query("SELECT `message` FROM `system_event_log` WHERE `event_code` = 'email.send_failed' ORDER BY `id` DESC LIMIT 1");
    assert.ok(!ev.message.includes('smtp.secret.example'));
  });
});
