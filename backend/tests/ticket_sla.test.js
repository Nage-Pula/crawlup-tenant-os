'use strict';

// Ticket engine: TKT codes, summary + description, priority and SLA clock, the zero waste WhatsApp rules (24 hour window check, 15 minute host cooldown,
// 30 minute tenant cooldown) and the sla_notifier worker (P1 hourly, P2 3 hourly, P3 6 hourly, stops when resolved). WhatsApp itself is stubbed.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy } = require('./helpers/world');
const sender = require('../src/modules/auth/whatsapp.sender');
const tickets = require('../src/modules/tenantapp/ticket.service');
const job = require('../src/jobs/sla_notifier');

const real = { configured: sender.whatsappConfigured, text: sender.sendBotText, template: sender.sendTicketAlert };
let sent = [];
let w; let t1; let ten1; let tok1; let ownerPhone;
const TENANT_PW = 'tenant-pass-123';
const digits = (p) => String(p).replace(/\D/g, '');

async function tenantToken(phone) {
  await f.fx.query("UPDATE `user` SET `password_hash` = ?, `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(TENANT_PW, 4), phone]);
  require('../src/middleware/authCache').clear();
  const r = await f.http().post(`${API}/auth/login-password`).send({ phone, password: TENANT_PW, audience: 'tenant' });
  return r.body.token;
}
const ago = (minutes) => `DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${minutes} MINUTE)`;
const row = async (code) => (await f.fx.query('SELECT * FROM `tenant_request` WHERE `ticket_code` = ?', [code]))[0][0];
const to = (phone) => sent.filter((m) => digits(m.phone) === digits(phone));
async function hostTicket(extra = {}) {
  return must(await w.o.post('/requests', { tenancy_id: ten1.public_id, summary: 'Tap is leaking', description: 'The bathroom tap drips all night.', priority: 'P2', ...extra }), 201).body.request;
}
async function inbound(phone, minutesAgo) {
  await f.fx.query(`INSERT INTO \`whatsapp_last_inbound\` (\`phone\`, \`last_inbound_at\`) VALUES (?, ${ago(minutesAgo)}) ON DUPLICATE KEY UPDATE \`last_inbound_at\` = VALUES(\`last_inbound_at\`)`, [digits(phone)]);
}

before(async () => {
  w = await buildWorld('Tk');
  t1 = await makeTenant(w.o);
  ten1 = await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
  tok1 = await tenantToken(t1.phone);
  const [[o]] = await f.fx.query("SELECT u.phone FROM `user` u JOIN `tenancy` ty ON ty.owner_account_id = u.owner_account_id WHERE ty.public_id = ? AND u.role = 'owner' LIMIT 1", [ten1.public_id]);
  ownerPhone = o.phone;
  sender.whatsappConfigured = () => true;
  sender.sendBotText = async (phone, text) => { sent.push({ phone, text, mode: 'free' }); return { sent: true }; };
  sender.sendTicketAlert = async (phone, text) => { sent.push({ phone, text, mode: 'template' }); return { sent: true }; };
});

beforeEach(() => { sent = []; });

after(async () => {
  Object.assign(sender, { whatsappConfigured: real.configured, sendBotText: real.text, sendTicketAlert: real.template });
  await f.closeAll();
});

describe('ticket fields', () => {
  it('gives every ticket a unique TKT code, a summary with the description below it, and a priority with its SLA clock', async () => {
    const a = await hostTicket({ priority: 'P1' });
    const b = await hostTicket({ summary: 'Wifi down', description: undefined });
    assert.match(a.ticket_code, /^TKT-\d{4,}$/);
    assert.notEqual(a.ticket_code, b.ticket_code);
    assert.equal(a.summary, 'Tap is leaking');
    assert.equal(a.description, 'The bathroom tap drips all night.');
    assert.equal(b.description, null);
    assert.equal(a.priority, 'P1');
    assert.equal(b.priority, 'P2', 'P2 is the default');
    assert.equal(a.sla.target_hours, 2);
    assert.equal(b.sla.target_hours, 6);
    assert.equal(a.sla.state, 'ok');
    const hoursLeft = (new Date(a.sla.due_at) - Date.now()) / 3600000;
    assert.ok(hoursLeft > 1.9 && hoursLeft <= 2, `P1 is due in about 2 hours, got ${hoursLeft}`);
  });

  it('refuses a bad priority, a missing summary and a field that is not allowed', async () => {
    assert.equal((await w.o.post('/requests', { tenancy_id: ten1.public_id, summary: 'x', priority: 'P9' })).status, 400);
    assert.equal((await w.o.post('/requests', { tenancy_id: ten1.public_id, summary: '  ' })).status, 400);
    assert.equal((await w.o.post('/requests', { tenancy_id: ten1.public_id, summary: 'x', status: 'resolved' })).status, 400);
    assert.equal((await w.o.post('/requests', { tenancy_id: 'nope', summary: 'x' })).status, 400);
  });

  it('keeps the one field form working for tenants (text becomes the description, its first line the summary)', async () => {
    const r = must(await call(tok1).post('/me/requests', { type: 'complaint', text: 'Geyser not working\nSince morning' }), 201).body.request;
    assert.equal(r.summary, 'Geyser not working');
    assert.equal(r.description, 'Geyser not working\nSince morning');
    assert.match(r.ticket_code, /^TKT-/);
    await tickets.settle();
  });

  it('computes the SLA pill: ok, due soon, breached, done', () => {
    const now = new Date();
    const at = (min) => new Date(now.getTime() + min * 60000);
    assert.equal(tickets.slaView({ priority: 'P1', status: 'open', sla_due_at: at(90) }, now).state, 'ok');
    assert.equal(tickets.slaView({ priority: 'P1', status: 'open', sla_due_at: at(20) }, now).state, 'due_soon');
    assert.equal(tickets.slaView({ priority: 'P1', status: 'in_progress', sla_due_at: at(-5) }, now).state, 'breached');
    assert.equal(tickets.slaView({ priority: 'P3', status: 'resolved', sla_due_at: at(-500) }, now).state, 'done');
  });
});

describe('the free 24 hour window', () => {
  it('knows a phone that wrote within 24 hours and one that did not', async () => {
    await inbound('+919000000001', 23 * 60);
    await inbound('+919000000002', 25 * 60);
    assert.equal(await tickets.inWindow('+919000000001'), true);
    assert.equal(await tickets.inWindow('+919000000002'), false);
    assert.equal(await tickets.inWindow('+919000000003'), false);
  });
});

describe('host alert on a new ticket or tenant message', () => {
  it('sends one utility template when the host has not written lately, in the agreed words', async () => {
    await f.fx.query('DELETE FROM `whatsapp_last_inbound` WHERE `phone` = ?', [digits(ownerPhone)]);
    const r = must(await call(tok1).post('/me/requests', { type: 'maintenance', summary: 'Fan is noisy', description: 'Makes a loud sound', priority: 'P1' }), 201).body.request;
    await tickets.settle();
    const m = to(ownerPhone);
    assert.equal(m.length, 1);
    assert.equal(m[0].mode, 'template');
    assert.ok(m[0].text.startsWith(`🎫 [${r.ticket_code} | P1] Fan is noisy — ${t1.name} (`) && m[0].text.endsWith('). Open app to reply.'), m[0].text);
  });

  it('sends free form text, no template, when the host wrote within 24 hours', async () => {
    await inbound(ownerPhone, 60);
    const r = must(await call(tok1).post('/me/requests', { type: 'maintenance', summary: 'Door lock stuck' }), 201).body.request;
    await tickets.settle();
    const m = to(ownerPhone);
    assert.equal(m.length, 1);
    assert.equal(m[0].mode, 'free');
    assert.ok(m[0].text.includes(r.ticket_code));
  });

  it('sends nothing more for rapid follow ups inside 15 minutes, then one again after the cooldown', async () => {
    await inbound(ownerPhone, 60);
    const r = must(await call(tok1).post('/me/requests', { type: 'other', summary: 'Chat test' }), 201).body.request;
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 1);
    for (const text of ['Hello?', 'Anyone there?', 'Please reply']) must(await call(tok1).post(`/me/requests/${r.public_id}/reply`, { text }), 200);
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 1, 'three quick messages cost no extra alert');
    await f.fx.query(`UPDATE \`tenant_request\` SET \`last_host_wa_notified_at\` = ${ago(16)} WHERE \`public_id\` = ?`, [r.public_id]);
    must(await call(tok1).post(`/me/requests/${r.public_id}/reply`, { text: 'Still waiting' }), 200);
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 2);
    assert.equal((await hostMessages(r.public_id)).length, 5, 'every message is in the in app thread');
  });
});

async function hostMessages(id) {
  return must(await w.o.get(`/requests/${id}`), 200).body.messages;
}

describe('in app chat and the 30 minute tenant alert', () => {
  it('lets the host chat in the app (POST /requests/:id/messages) and alerts the tenant once per 30 minutes', async () => {
    await inbound(t1.phone, 10);
    const r = await hostTicket({ summary: 'Chat with tenant' });
    await tickets.settle();
    assert.equal(to(t1.phone).length, 1, 'raising a ticket for the tenant tells them once');
    assert.equal(to(t1.phone)[0].text, `Host updated ${r.ticket_code}. Open app to view & reply`);
    assert.equal(to(t1.phone)[0].mode, 'free');
    for (const text of ['On my way', 'Plumber at 5pm']) must(await w.o.post(`/requests/${r.public_id}/messages`, { text }), 200);
    await tickets.settle();
    assert.equal(to(t1.phone).length, 1, 'rapid chatting adds no WhatsApp cost');
    await f.fx.query(`UPDATE \`tenant_request\` SET \`last_tenant_wa_notified_at\` = ${ago(31)} WHERE \`public_id\` = ?`, [r.public_id]);
    must(await w.o.post(`/requests/${r.public_id}/messages`, { text: 'Fixed?' }), 200);
    await tickets.settle();
    assert.equal(to(t1.phone).length, 2);
    const thread = await hostMessages(r.public_id);
    assert.equal(thread.filter((m) => m.from === 'owner').length, 4);
    assert.equal((await w.s.post(`/requests/${r.public_id}/messages`, { text: 'Staff here' })).status, 200, 'staff can answer too');
    assert.equal((await w.o.post(`/requests/${r.public_id}/messages`, { text: '  ' })).status, 400);
  });

  it('uses a template for the tenant when they have not written for over 24 hours', async () => {
    await inbound(t1.phone, 30 * 60);
    const r = await hostTicket({ summary: 'Outside the window' });
    await tickets.settle();
    assert.equal(to(t1.phone)[0].mode, 'template');
    assert.ok(r.ticket_code);
  });
});

describe('sla_notifier', () => {
  async function made(priority, ageMinutes) {
    await f.fx.query('DELETE FROM `whatsapp_last_inbound`');
    const r = await hostTicket({ summary: `SLA ${priority}`, priority });
    await tickets.settle();
    await f.fx.query(`UPDATE \`tenant_request\` SET \`created_at\` = ${ago(ageMinutes)}, \`last_notified_at\` = NULL, \`sla_due_at\` = DATE_ADD(${ago(ageMinutes)}, INTERVAL ${tickets.PRIORITIES[priority].slaMinutes} MINUTE) WHERE \`public_id\` = ?`, [r.public_id]);
    sent = [];
    return r;
  }

  it('nudges a P1 ticket after an hour, host and tenant, and not again until another hour has passed', async () => {
    const r = await made('P1', 61);
    await tickets.runSlaNotifier();
    assert.equal(to(ownerPhone).filter((m) => m.text.includes(r.ticket_code)).length, 1);
    assert.equal(to(t1.phone).filter((m) => m.text.includes(r.ticket_code)).length, 1);
    assert.match(to(ownerPhone).find((m) => m.text.includes(r.ticket_code)).text, /left of the 2h target/);
    const after1 = await row(r.ticket_code);
    assert.equal(after1.notify_count, 1);
    assert.ok(after1.last_notified_at);
    assert.equal(after1.sla_breached_at, null);
    sent = [];
    await tickets.runSlaNotifier();
    assert.equal(sent.filter((m) => m.text.includes(r.ticket_code)).length, 0, 'a second run right away sends nothing');
    await f.fx.query(`UPDATE \`tenant_request\` SET \`last_notified_at\` = ${ago(61)} WHERE \`public_id\` = ?`, [r.public_id]);
    await tickets.runSlaNotifier();
    assert.equal((await row(r.ticket_code)).notify_count, 2);
  });

  it('uses 3 hours for P2 and 6 hours for P3', async () => {
    const p2 = await made('P2', 150);
    const p3 = await made('P3', 300);
    await tickets.runSlaNotifier();
    assert.equal((await row(p2.ticket_code)).notify_count, 0, 'P2 at 2.5 hours is not due');
    assert.equal((await row(p3.ticket_code)).notify_count, 0, 'P3 at 5 hours is not due');
    await f.fx.query(`UPDATE \`tenant_request\` SET \`created_at\` = ${ago(181)} WHERE \`public_id\` = ?`, [p2.public_id]);
    await f.fx.query(`UPDATE \`tenant_request\` SET \`created_at\` = ${ago(361)} WHERE \`public_id\` = ?`, [p3.public_id]);
    await tickets.runSlaNotifier();
    assert.equal((await row(p2.ticket_code)).notify_count, 1);
    assert.equal((await row(p3.ticket_code)).notify_count, 1);
  });

  it('flags a ticket past its SLA as breached and says so', async () => {
    const r = await made('P1', 200);
    await tickets.runSlaNotifier();
    assert.ok((await row(r.ticket_code)).sla_breached_at, 'sla_breached_at is set');
    assert.match(to(ownerPhone).find((m) => m.text.includes(r.ticket_code)).text, /SLA breached by 1h 20m/);
    assert.equal(must(await w.o.get(`/requests/${r.public_id}`), 200).body.request.sla.state, 'breached');
  });

  it('stops by itself once the ticket is resolved or closed, and restarts the clock on a reopen', async () => {
    const r = await made('P1', 200);
    must(await w.o.post(`/requests/${r.public_id}/status`, { status: 'resolved' }), 200);
    await tickets.runSlaNotifier();
    assert.equal((await row(r.ticket_code)).notify_count, 0);
    assert.equal(sent.filter((m) => m.text.includes(r.ticket_code)).length, 0);
    assert.equal(must(await w.o.get(`/requests/${r.public_id}`), 200).body.request.sla.state, 'done');
    must(await w.o.post(`/requests/${r.public_id}/status`, { status: 'open' }), 200);
    const reopened = await row(r.ticket_code);
    assert.equal(reopened.sla_breached_at, null);
    assert.ok(new Date(reopened.sla_due_at) > new Date(), 'a reopened ticket gets a fresh SLA');
  });

  it('runs as a job and reports its summary', async () => {
    const r = await made('P3', 400);
    const out = await job.run({ deadline: Date.now() + 60000 });
    assert.ok(out.rows >= 1);
    assert.equal((await row(r.ticket_code)).notify_count, 1);
  });

  it('sends nothing, and still records the nudge, when WhatsApp is not set up', async () => {
    const r = await made('P1', 90);
    sender.whatsappConfigured = () => false;
    try { await tickets.runSlaNotifier(); } finally { sender.whatsappConfigured = () => true; }
    assert.equal(sent.length, 0);
    assert.equal((await row(r.ticket_code)).notify_count, 1);
  });
});
