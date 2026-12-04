'use strict';

// Sprint 2: Activity server side totals, the host omnisearch, the notification bell (read and unread), the Rent "Remind" to every unpaid flatmate with a
// kept timestamp, the WhatsApp login link (free form inside the 24 hour window, template outside it), a host who is also a tenant, and a tenant with
// several stays. WhatsApp itself is stubbed at fetch: nothing here reaches Meta.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const config = require('../src/config/env');
const notifications = require('../src/modules/notifications/notifications.service');
const tickets = require('../src/modules/tenantapp/ticket.service');

const TENANT_PW = 'tenant-pass-123';
const AUTH = `${API}/auth`;
const digits = (p) => String(p).replace(/\D/g, '');

async function tenantLogin(phone, extra = {}) {
  await f.fx.query("UPDATE `user` SET `password_hash` = ?, `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(TENANT_PW, 4), phone]);
  require('../src/middleware/authCache').clear();
  return f.http().post(`${AUTH}/login-password`).send({ phone, password: TENANT_PW, audience: 'tenant', ...extra });
}

// ---- WhatsApp stub (fetch) ----
const saved = {};
let wire = [];
function whatsappOn() {
  saved.fetch = global.fetch;
  saved.tok = process.env.WHATSAPP_ACCESS_TOKEN;
  saved.id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  saved.url = config.TENANT_APP_URL;
  process.env.WHATSAPP_ACCESS_TOKEN = 'x';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '1';
  config.TENANT_APP_URL = 'https://tenant.test.example/my';
  wire = [];
  global.fetch = async (_url, init) => { wire.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({}) }; };
}
function whatsappOff() {
  global.fetch = saved.fetch;
  process.env.WHATSAPP_ACCESS_TOKEN = saved.tok || '';
  process.env.WHATSAPP_PHONE_NUMBER_ID = saved.id || '';
  config.TENANT_APP_URL = saved.url;
}
const sentTo = (phone) => wire.filter((m) => m.to === digits(phone));

after(async () => { clock(null); await f.closeAll(); });

describe('Activity summary comes from the server', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2a');
    const t = await makeTenant(w.o);
    const ten = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    must(await pay(w.o, ten.public_id, { amount_paise: 1000 }));
  });

  it('counts every matching event, not only the loaded page, and follows the filters', async () => {
    const small = must(await w.o.get('/activity?limit=2'), 200).body;
    assert.equal(small.items.length, 2);
    assert.ok(small.next_cursor, 'there is more than one page');
    const s = small.summary;
    assert.ok(s.total > small.items.length, `the total ${s.total} counts past the page`);
    const all = must(await w.o.get('/activity?limit=100'), 200).body;
    assert.equal(s.total, all.items.length, 'the same total from a small page and a big one');
    assert.equal(s.payments, all.items.filter((a) => a.entity_type === 'payment').length);
    assert.equal(s.tenants, all.items.filter((a) => a.entity_type === 'tenant' || a.entity_type === 'tenancy').length);
    assert.ok(s.people >= 1);
    const paid = must(await w.o.get('/activity?limit=1&category=payments'), 200).body.summary;
    assert.ok(paid.total >= 1 && paid.total < s.total, 'a category narrows the total');
    // a page after the cursor still reports the same totals
    const next = must(await w.o.get(`/activity?limit=2&before=${small.next_cursor}`), 200).body;
    assert.equal(next.summary.total, s.total);
  });
});

describe('omnisearch', () => {
  let w; let other; let t1; let ten1; let tokT;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2s');
    other = await buildWorld('S2x');
    t1 = await makeTenant(w.o, { name: 'Ravi Kumar' });
    ten1 = await makeTenancy(w.o, t1.public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-01' });
    await makeTenant(other.o, { name: 'Ravi Outsider' });
    must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
    tokT = (await tenantLogin(t1.phone)).body.token;
  });

  it('finds rooms by number, floor and property from one or two characters', async () => {
    const byRoom = must(await w.o.get('/search?q=30'), 200).body;
    assert.ok(byRoom.groups.rooms.some((r) => r.title === '301') && byRoom.groups.rooms.some((r) => r.title === '302'));
    const hit = must(await w.o.get('/search?q=302'), 200).body.groups.rooms[0];
    assert.equal(hit.title, '302');
    assert.equal(hit.url, `/rooms/${hit.id}/edit`);
    assert.ok(hit.subtitle.includes('S2s Apartments'));
    const byProp = must(await w.o.get('/search?q=S2s%20Complex'), 200).body.groups.rooms;
    assert.ok(byProp.length >= 1 && byProp.every((r) => r.subtitle.includes('S2s Complex')));
    const byFloor = must(await w.o.get('/search?q=Ground'), 200).body.groups.rooms;
    assert.ok(byFloor.length >= 1, 'a floor label finds its rooms');
    assert.equal((await w.o.get('/search?q=3')).status, 200, 'one character is enough');
  });

  it('finds tenants by name and phone, and never another account\'s tenant', async () => {
    const byName = must(await w.o.get('/search?q=ravi'), 200).body.groups.tenants;
    assert.deepEqual(byName.map((t) => t.title), ['Ravi Kumar']);
    assert.equal(byName[0].url, `/tenants/${t1.public_id}`);
    const byPhone = must(await w.o.get(`/search?q=${t1.phone.slice(-6)}`), 200).body.groups.tenants;
    assert.ok(byPhone.some((t) => t.id === t1.public_id));
    const theirs = must(await other.o.get('/search?q=ravi'), 200).body.groups.tenants;
    assert.deepEqual(theirs.map((t) => t.title), ['Ravi Outsider']);
  });

  it('finds payments waiting to be verified by UTR, amount, name or the words verify / pending, and tickets by code or words', async () => {
    const sub = must(await call(tokT).post('/me/payment-submissions', { utr: '402211334455', amount_paise: 1234500 }), 201).body;
    assert.ok(sub);
    const byUtr = must(await w.o.get('/search?q=334455'), 200).body.groups.payments;
    assert.equal(byUtr.length, 1);
    assert.equal(byUtr[0].url, '/verify');
    assert.ok(byUtr[0].title.includes('12345.00') && byUtr[0].title.includes('Ravi Kumar'));
    assert.equal(must(await w.o.get('/search?q=12345'), 200).body.groups.payments.length, 1, 'by the amount in rupees');
    assert.equal(must(await w.o.get('/search?q=verify'), 200).body.groups.payments.length, 1);
    assert.equal(must(await w.o.get('/search?q=pe'), 200).body.groups.payments.length, 1, 'two characters of "pending"');
    assert.equal(must(await other.o.get('/search?q=verify'), 200).body.groups.payments.length, 0, 'another account sees nothing');

    const tk = must(await call(tokT).post('/me/requests', { type: 'maintenance', summary: 'Geyser is dead', description: 'No hot water' }), 201).body.request;
    const byCode = must(await w.o.get(`/search?q=${tk.ticket_code}`), 200).body.groups.tickets;
    assert.equal(byCode.length, 1);
    assert.ok(byCode[0].title.startsWith(tk.ticket_code));
    assert.equal(must(await w.o.get(`/search?q=${tk.ticket_code.replace('TKT-', '')}`), 200).body.groups.tickets.length, 1, 'just the number');
    assert.equal(must(await w.o.get('/search?q=geyser'), 200).body.groups.tickets.length, 1);
    assert.equal(must(await other.o.get('/search?q=geyser'), 200).body.groups.tickets.length, 0);
  });

  it('is for owner and staff only, and refuses a missing or oversized query', async () => {
    assert.equal((await call(tokT).get('/search?q=a')).status, 403);
    assert.equal((await f.http().get(`${API}/search?q=a`)).status, 401);
    assert.equal((await w.s.get('/search?q=ravi')).status, 200);
    assert.equal((await w.o.get('/search')).status, 400);
    assert.equal((await w.o.get('/search?q=%20%20')).status, 400);
    assert.equal((await w.o.get(`/search?q=${'a'.repeat(61)}`)).status, 400);
    assert.equal((await w.o.get('/search?q=%25%5C_')).status, 200, 'LIKE wildcards are plain characters');
  });
});

describe('notification bell', () => {
  let w; let other; let t1; let tokT;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2n');
    other = await buildWorld('S2o');
    t1 = await makeTenant(w.o);
    await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
    tokT = (await tenantLogin(t1.phone)).body.token;
  });

  it('is filled by a payment to verify, a new ticket and a tenant reply', async () => {
    must(await call(tokT).post('/me/payment-submissions', { utr: '500100200300', amount_paise: 500000 }), 201);
    const tk = must(await call(tokT).post('/me/requests', { type: 'maintenance', summary: 'Fan is noisy' }), 201).body.request;
    must(await call(tokT).post(`/me/requests/${tk.public_id}/reply`, { text: 'Please come today' }), 200);
    await tickets.settle();
    const r = must(await w.o.get('/notifications'), 200).body;
    const titles = r.items.map((i) => i.title);
    assert.ok(titles.includes('Payment to verify'));
    assert.ok(titles.includes(`New ticket ${tk.ticket_code}`));
    assert.ok(titles.includes(`Tenant replied on ${tk.ticket_code}`));
    assert.equal(r.unread_count, 3);
    assert.ok(r.items.every((i) => i.is_read === false && /^\//.test(i.target_url)));
    assert.equal(r.items.find((i) => i.title === 'Payment to verify').target_url, '/verify');
    assert.deepEqual((await w.o.get('/notifications')).body.items.map((i) => i.public_id), r.items.map((i) => i.public_id), 'newest first, stable');
  });

  it('records an SLA breach once, a vacate notice and a critical room alert', async () => {
    const tk = must(await call(tokT).post('/me/requests', { type: 'maintenance', summary: 'Door lock stuck', priority: 'P1' }), 201).body.request;
    await tickets.settle();
    const later = new Date(Date.now() + 5 * 3600 * 1000);
    await tickets.runSlaNotifier({ now: later });
    await tickets.runSlaNotifier({ now: new Date(later.getTime() + 2 * 3600 * 1000) });
    await tickets.settle();
    const sla = (await w.o.get('/notifications?limit=100')).body.items.filter((i) => i.category === 'sla' && i.title === `SLA breached: ${tk.ticket_code}`);
    assert.equal(sla.length, 1, 'the breach is announced once, not on every nudge');

    await notifications.vacateNotice(w.owner.accountId, 'Test Tenant', '2026-04-30');
    await notifications.roomAlert(w.owner.accountId, '101', 'Asha', 'Locked out');
    const cats = (await w.o.get('/notifications?limit=100')).body.items.map((i) => i.category);
    for (const c of ['payment', 'ticket', 'sla', 'vacate', 'room_alert']) assert.ok(cats.includes(c), c);
  });

  it('toggles read and unread, filters, marks all read, and stays inside the account', async () => {
    const all = (await w.o.get('/notifications')).body;
    const first = all.items[0];
    const before = all.unread_count;
    const read = must(await w.o.patch(`/notifications/${first.public_id}`, { is_read: true }), 200).body;
    assert.equal(read.notification.is_read, true);
    assert.ok(read.notification.read_at);
    assert.equal(read.unread_count, before - 1);
    const unread = must(await w.o.get('/notifications?filter=unread'), 200).body;
    assert.ok(!unread.items.some((i) => i.public_id === first.public_id));
    assert.equal(unread.unread_count, before - 1);
    const back = must(await w.o.patch(`/notifications/${first.public_id}`, { is_read: false }), 200).body;
    assert.equal(back.notification.is_read, false);
    assert.equal(back.notification.read_at, null, 'unread clears the read time');
    assert.equal(back.unread_count, before);
    assert.equal((await w.s.patch(`/notifications/${first.public_id}`, { is_read: true })).status, 200, 'staff share the bell');

    assert.equal((await other.o.patch(`/notifications/${first.public_id}`, { is_read: true })).status, 404);
    assert.equal((await other.o.get('/notifications')).body.items.length, 0);
    assert.equal((await w.o.patch(`/notifications/${first.public_id}`, { is_read: 'yes' })).status, 400);
    assert.equal((await w.o.patch(`/notifications/${first.public_id}`, { is_read: true, title: 'x' })).status, 400);
    assert.equal((await w.o.get('/notifications?filter=bogus')).status, 400);
    assert.equal((await w.o.get('/notifications?limit=0')).status, 400);
    assert.equal((await w.o.get('/notifications?limit=2')).body.items.length, 2);

    const done = must(await w.o.post('/notifications/mark-all-read', {}), 200).body;
    assert.equal(done.unread_count, 0);
    assert.equal((await w.o.get('/notifications?filter=unread')).body.items.length, 0);
    assert.equal((await w.o.get('/notifications')).body.items.length > 0, true, 'read ones stay in All');
    assert.equal((await call(tokT).get('/notifications')).status, 403, 'a tenant has no host bell');
  });
});

describe('rent Remind goes to every unpaid flatmate', () => {
  let w; let a; let b; let c; let tenA; let tenB; let tenC;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2r');
    [a, b, c] = [await makeTenant(w.o), await makeTenant(w.o), await makeTenant(w.o)];
    tenA = await makeTenancy(w.o, a.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    tenB = await makeTenancy(w.o, b.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    tenC = await makeTenancy(w.o, c.public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    whatsappOn();
  });
  after(whatsappOff);

  it('reminds the clicked tenancy and the other unpaid bed in the room, not another room, and keeps the time', async () => {
    const dues = must(await w.o.get('/dues'), 200).body.dues;
    const rowA = dues.find((d) => d.tenancy.public_id === tenA.public_id);
    assert.equal(rowA.last_reminded_at, null);
    assert.equal(rowA.room_unpaid_count, 2, 'two unpaid in room 101');
    const r = must(await w.o.post(`/tenancies/${tenA.public_id}/send-reminder`, {}), 200).body;
    assert.equal(r.sent, true);
    assert.equal(r.notified, 2);
    assert.equal(r.targeted, 2);
    assert.ok(r.last_reminded_at);
    assert.equal(sentTo(a.phone).length, 1);
    assert.equal(sentTo(b.phone).length, 1);
    assert.equal(sentTo(c.phone).length, 0, 'the other room is not reminded');
    const after = must(await w.o.get('/dues'), 200).body.dues;
    assert.equal(after.find((d) => d.tenancy.public_id === tenA.public_id).last_reminded_at, r.last_reminded_at, 'kept over a refresh');
    assert.ok(after.find((d) => d.tenancy.public_id === tenB.public_id).last_reminded_at, 'the flatmate has it too');
    assert.equal(after.find((d) => d.tenancy.public_id === tenC.public_id).last_reminded_at, null);
  });

  it('skips a flatmate who has paid in full and reports the reason when nothing can be sent', async () => {
    const [[charge]] = await f.fx.query('SELECT SUM(`amount_paise`) AS due FROM `rent_charge` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tenB.public_id]);
    must(await pay(w.o, tenB.public_id, { amount_paise: Number(charge.due) }));
    wire = [];
    const r = must(await w.o.post(`/tenancies/${tenA.public_id}/send-reminder`, {}), 200).body;
    assert.equal(r.notified, 1);
    assert.equal(sentTo(b.phone).length, 0, 'a paid up flatmate is left alone');
    const paidOut = must(await w.o.post(`/tenancies/${tenB.public_id}/send-reminder`, {}), 200).body;
    assert.deepEqual([paidOut.sent, paidOut.reason], [false, 'nothing_due'], 'a row that owes nothing reminds nobody');
    whatsappOff();
    const off = must(await w.o.post(`/tenancies/${tenA.public_id}/send-reminder`, {}), 200).body;
    assert.deepEqual([off.sent, off.reason], [false, 'not_configured']);
    whatsappOn();
  });

  it('is refused for a tenancy of another account', async () => {
    const other = await buildWorld('S2r2');
    assert.equal((await other.o.post(`/tenancies/${tenA.public_id}/send-reminder`, {})).status, 404);
  });
});

describe('send the login link on WhatsApp', () => {
  let w; let t1; let t2; let tokT1;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2l');
    t1 = await makeTenant(w.o);
    t2 = await makeTenant(w.o);
    await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
    must(await w.o.post(`/tenants/${t2.public_id}/app-access/disable`, {}), 200); // a stay now switches the app on by itself: t2 stands for "not switched on"
    tokT1 = (await tenantLogin(t1.phone)).body.token;
    whatsappOn();
  });
  after(whatsappOff);

  it('sends the template outside the 24 hour window and a free message with a button inside it, and remembers when', async () => {
    assert.equal(must(await w.o.get('/tenants'), 200).body.tenants.find((t) => t.public_id === t1.public_id).login_link_sent_at, null);
    const cold = must(await w.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(cold.sent, true);
    assert.equal(cold.mode, 'template');
    const tpl = sentTo(t1.phone)[0];
    assert.equal(tpl.type, 'template');
    assert.ok(JSON.stringify(tpl).includes('tenant.test.example'));
    assert.ok(!JSON.stringify(tpl).toLowerCase().includes('password'), 'the template carries no password');
    assert.ok(cold.tenant_app.login_link_sent_at);

    wire = [];
    await f.fx.query('INSERT INTO `whatsapp_last_inbound` (`phone`, `last_inbound_at`) VALUES (?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `last_inbound_at` = UTC_TIMESTAMP()', [digits(t1.phone)]);
    const warm = must(await w.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(warm.mode, 'free');
    const msg = sentTo(t1.phone)[0];
    assert.equal(msg.type, 'interactive');
    assert.equal(msg.interactive.action.parameters.url, `https://tenant.test.example/login-tenant?phone=${digits(t1.phone).slice(-10)}`);
    const listed = must(await w.o.get('/tenants'), 200).body.tenants.find((t) => t.public_id === t1.public_id);
    assert.ok(listed.login_link_sent_at, 'the list shows when it was last sent');
    assert.equal(listed.app_access, 'active', 'the tenant signed in once');
    const act = (await w.o.get('/activity?limit=10')).body.items.find((i) => i.action === 'tenant_app.login_link');
    assert.ok(act, 'audited');
  });

  it('is owner only, needs the app switched on, and reports an unconfigured server as a normal answer', async () => {
    assert.equal((await w.s.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {})).status, 403);
    assert.equal((await w.o.post(`/tenants/${t2.public_id}/app-access/send-login-link`, {})).status, 409, 'switch the app on first');
    assert.equal((await call(tokT1).post(`/tenants/${t1.public_id}/app-access/send-login-link`, {})).status, 403);
    whatsappOff();
    const r = must(await w.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(r.sent, false);
    whatsappOn();
  });

  it('falls back to the template when Meta refuses the free message', async () => {
    wire = [];
    global.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      wire.push(body);
      if (body.type === 'interactive') return { ok: false, status: 400, json: async () => ({ error: { code: 131047, message: 'window closed' } }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const r = must(await w.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(r.sent, true);
    assert.equal(r.mode, 'template');
    assert.deepEqual(wire.map((m) => m.type), ['interactive', 'template']);
  });
});

describe('a host who is also a tenant', () => {
  let hostA; let landlordB; let tenantB; let tenB;
  const HOST_PW = 'host-pass-12345';
  before(async () => {
    clock('2026-03-15');
    hostA = await f.createAccount({ name: 'Host Who Rents', password: HOST_PW });
    landlordB = await buildWorld('S2h');
    // the host's own phone is also a renter of somebody else's flat
    tenantB = await makeTenant(landlordB.o, { name: 'Host As Renter', phone: hostA.e164 });
    tenB = await makeTenancy(landlordB.o, tenantB.public_id, { room_id: landlordB.apt.flatId, start_date: '2026-03-01' });
    must(await landlordB.o.post(`/tenants/${tenantB.public_id}/app-access/enable`, {}), 200);
  });

  it('signs in on each side with its own password and lands in the right account', async () => {
    const hostLogin = await f.http().post(`${AUTH}/login-password`).send({ phone: hostA.phone, password: HOST_PW });
    assert.equal(hostLogin.status, 200, JSON.stringify(hostLogin.body));
    assert.equal(hostLogin.body.user.role, 'owner');
    assert.equal(hostLogin.body.account.public_id, hostA.accountPublicId);

    const asTenant = await tenantLogin(hostA.e164);
    assert.equal(asTenant.status, 200, JSON.stringify(asTenant.body));
    assert.equal(asTenant.body.user.role, 'tenant');
    assert.equal(asTenant.body.account.public_id, landlordB.owner.accountPublicId);
    const home = must(await call(asTenant.body.token).get('/me/home'), 200).body;
    assert.equal(home.tenancies.length, 1);
    assert.equal(home.selected.public_id, tenB.public_id);

    // the tenant password does not open the host side, and the host password does not open the tenant side
    const mix1 = await f.http().post(`${AUTH}/login-password`).send({ phone: hostA.phone, password: TENANT_PW });
    assert.equal(mix1.status, 401);
    const mix2 = await f.http().post(`${AUTH}/login-password`).send({ phone: hostA.phone, password: HOST_PW, audience: 'tenant' });
    assert.equal(mix2.status, 401);
  });

  it('each app is told about the other side, and a plain host or plain tenant is told nothing', async () => {
    const hostToken = (await f.http().post(`${AUTH}/login-password`).send({ phone: hostA.phone, password: HOST_PW })).body.token;
    const hostMe = must(await call(hostToken).get('/auth/me'), 200).body;
    assert.deepEqual(hostMe.linked, { host: false, tenant: true });
    const tenantToken = (await tenantLogin(hostA.e164)).body.token;
    const tenantMe = must(await call(tenantToken).get('/auth/me'), 200).body;
    assert.deepEqual(tenantMe.linked, { host: true, tenant: false });
    const plain = await f.createAccount({ name: 'Plain Host' });
    assert.deepEqual(must(await call(f.tokenFor(plain)).get('/auth/me'), 200).body.linked, { host: false, tenant: false });
    assert.deepEqual(must(await call(landlordB.ownerToken).get('/auth/me'), 200).body.linked, { host: false, tenant: false });
  });

  it('stops pointing at the tenant view once the stay is over or the app is switched off', async () => {
    const hostToken = (await f.http().post(`${AUTH}/login-password`).send({ phone: hostA.phone, password: HOST_PW })).body.token;
    must(await landlordB.o.post(`/tenants/${tenantB.public_id}/app-access/disable`, {}), 200);
    assert.equal(must(await call(hostToken).get('/auth/me'), 200).body.linked.tenant, false);
  });
});

describe('a tenant with several stays', () => {
  let w; let t1; let stayA; let stayB; let tok; let t2; let stayOther; let tokOther;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S2m');
    t1 = await makeTenant(w.o, { name: 'Two Stays' });
    stayA = await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    stayB = await makeTenancy(w.o, t1.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    t2 = await makeTenant(w.o);
    stayOther = await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
    must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200);
    tok = (await tenantLogin(t1.phone)).body.token;
    tokOther = (await tenantLogin(t2.phone)).body.token;
  });

  const withStay = (token, id) => ({
    get: (path) => f.http().get(`${API}${path}`).set(f.auth(token)).set('X-Tenancy-Id', id),
    post: (path, body) => f.http().post(`${API}${path}`).set(f.auth(token)).set('X-Tenancy-Id', id).send(body),
  });

  it('lists every stay with its property and scopes each screen to the stay named in X-Tenancy-Id', async () => {
    const home = must(await call(tok).get('/me/home'), 200).body;
    assert.equal(home.tenancies.length, 2);
    assert.deepEqual(new Set(home.tenancies.map((t) => t.property.name)), new Set(['S2m PG', 'S2m Apartments']));
    const a = must(await withStay(tok, stayA.public_id).get('/me/home'), 200).body;
    assert.equal(a.selected.public_id, stayA.public_id);
    const b = must(await withStay(tok, stayB.public_id).get('/me/home'), 200).body;
    assert.equal(b.selected.public_id, stayB.public_id);
    assert.equal(b.selected.property.name, 'S2m Apartments');
    const duesA = must(await withStay(tok, stayA.public_id).get('/me/dues'), 200).body;
    const duesB = must(await withStay(tok, stayB.public_id).get('/me/dues'), 200).body;
    assert.notDeepEqual(JSON.stringify(duesA), JSON.stringify(duesB), 'different stays, different dues');
    // the query parameter still works and wins over the header
    const q = must(await withStay(tok, stayA.public_id).get(`/me/home?tenancy_id=${stayB.public_id}`), 200).body;
    assert.equal(q.selected.public_id, stayB.public_id);
  });

  it('scopes tickets and the room to the chosen stay', async () => {
    const mk = must(await withStay(tok, stayB.public_id).post('/me/requests', { type: 'maintenance', summary: 'Flat B only' }), 201).body.request;
    const inB = must(await withStay(tok, stayB.public_id).get('/me/requests'), 200).body.items;
    const inA = must(await withStay(tok, stayA.public_id).get('/me/requests'), 200).body.items;
    assert.ok(inB.some((r) => r.public_id === mk.public_id));
    assert.ok(!inA.some((r) => r.public_id === mk.public_id), 'the other stay does not show it');
    const roomA = must(await withStay(tok, stayA.public_id).get('/me/room'), 200).body;
    const roomB = must(await withStay(tok, stayB.public_id).get('/me/room'), 200).body;
    assert.notEqual(JSON.stringify(roomA), JSON.stringify(roomB));
  });

  it('refuses a stay that is not theirs, or not an id, and the same 404 for both', async () => {
    const theirs = await withStay(tok, stayOther.public_id).get('/me/home');
    assert.equal(theirs.status, 404);
    assert.equal((await withStay(tok, 'not-an-id').get('/me/home')).status, 404);
    assert.equal((await withStay(tokOther, stayA.public_id).get('/me/dues')).status, 404);
    assert.equal((await withStay(tokOther, stayA.public_id).post('/me/requests', { type: 'other', summary: 'sneaky' })).status, 404);
  });
});
