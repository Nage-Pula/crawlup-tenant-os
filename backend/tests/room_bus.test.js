'use strict';

// Phase 5, the Room Bus: membership from the active tenancy (move in / move out), rent privacy, the shared electricity scoreboard, asset hand offs,
// shift aware status, the delivery ladder (free routine, critical with the 3 per room per day cap), read receipts, the owner's building megaphone
// and the WhatsApp bot (@room and Room Sync). WhatsApp itself is stubbed: nothing leaves the machine.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, pay } = require('./helpers/world');
const sender = require('../src/modules/auth/whatsapp.sender');
const tickets = require('../src/modules/tenantapp/ticket.service');
const { processPayload } = require('../src/modules/whatsapp_webhook/webhook.service');

const real = { configured: sender.whatsappConfigured, text: sender.sendBotText, menu: sender.sendBotMenu, roomAlert: sender.sendRoomAlert };
const TENANT_PW = 'tenant-pass-123';
const digits = (p) => String(p).replace(/\D/g, '');
const ist = require('../src/utils/ist');
const today = ist.istDateOf(new Date());
const ym = today.slice(0, 7);
const monthFirst = `${ym}-01`;

let sent = [];
let w; let other; let roomId; let roomInternalId;
let ravi; let sam; let anu;
let tRavi; let tSam; let tnRavi; let tnSam; let tnAnu;
let ravTok; let samTok; let ownerPhone;
let bedA; let bedB; let bedC;

async function login(tenant) {
  await f.fx.query("UPDATE `user` SET `password_hash` = ?, `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(TENANT_PW, 4), tenant.phone]);
  require('../src/middleware/authCache').clear();
  const r = await f.http().post(`${API}/auth/login-password`).send({ phone: tenant.phone, password: TENANT_PW, audience: 'tenant' });
  return r.body.token;
}
const to = (phone) => sent.filter((m) => digits(m.phone) === digits(phone));
const window = async (phone, open = true) => {
  if (!open) { await f.fx.query('DELETE FROM `whatsapp_last_inbound` WHERE `phone` = ?', [digits(phone)]); return; }
  await f.fx.query('INSERT INTO `whatsapp_last_inbound` (`phone`, `last_inbound_at`) VALUES (?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `last_inbound_at` = UTC_TIMESTAMP()', [digits(phone)]);
};
const resetPings = () => f.fx.query("UPDATE `room_post` SET `created_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 DAY) WHERE `kind` = 'critical' AND `owner_account_id` = ?", [w.owner.accountId]);
const home = async (tok) => must(await call(tok).get('/me/room'), 200).body;

before(async () => {
  w = await buildWorld('Rb');
  other = await buildWorld('Rc');
  const room = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: '201', sharing_type: 'triple', capacity: 3, base_rent_paise: 800000 }));
  roomId = room.body.room.public_id;
  [bedA, bedB, bedC] = room.body.beds.map((b) => b.public_id);
  [[{ id: roomInternalId }]] = await f.fx.query('SELECT `id` FROM `room` WHERE `public_id` = ?', [roomId]);

  ravi = await makeTenant(w.o, { name: 'Ravi Kumar' });
  sam = await makeTenant(w.o, { name: 'Sam Joseph' });
  anu = await makeTenant(w.o, { name: 'Anu Nair' });
  // Ravi pays a rent of 12,345 rupees, the number that must never reach a roommate.
  tnRavi = await makeTenancy(w.o, ravi.public_id, { bed_id: bedA, start_date: monthFirst }, { rent_paise: 1234500 });
  tnSam = await makeTenancy(w.o, sam.public_id, { bed_id: bedB, start_date: monthFirst }, { rent_paise: 700000 });
  for (const t of [ravi, sam]) must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200);
  ravTok = await login(ravi);
  samTok = await login(sam);
  [[{ phone: ownerPhone }]] = await f.fx.query("SELECT `phone` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' LIMIT 1", [w.owner.accountId]);
  must(await w.o.put('/account/whatsapp-bot', { enabled: true }), 200);

  sender.whatsappConfigured = () => true;
  sender.sendBotText = async (phone, text) => { sent.push({ phone, text, mode: 'free' }); return { sent: true }; };
  sender.sendBotMenu = async (phone, d) => { sent.push({ phone, text: d.body, rows: d.rows.map((r) => r.id), mode: 'menu' }); return { sent: true }; };
  sender.sendRoomAlert = async (phone, text) => { sent.push({ phone, text, mode: 'template' }); return { sent: true }; };
});

beforeEach(() => { sent = []; });

after(async () => {
  Object.assign(sender, { whatsappConfigured: real.configured, sendBotText: real.text, sendBotMenu: real.menu, sendRoomAlert: real.roomAlert });
  await f.closeAll();
});

describe('membership follows the active tenancy', () => {
  it('a room has its two tenants now, and both can open it', async () => {
    const r = await home(ravTok);
    assert.equal(r.room.name, '201');
    assert.deepEqual(r.members.map((x) => x.name), ['Ravi', 'Sam']);
    assert.equal(r.members.find((x) => x.is_me).name, 'Ravi');
    assert.equal((await home(samTok)).members.find((x) => x.is_me).name, 'Sam');
  });

  it('seeds the three default shared items on first use', async () => {
    const r = await home(ravTok);
    assert.deepEqual(r.assets.map((a) => a.label), ['Room Key', 'Water Can', 'Gas/WiFi']);
    assert.deepEqual(r.assets.map((a) => a.icon), ['🔑', '💧', '🔥']);
    assert.equal((await home(samTok)).assets.length, 3, 'no second seeding');
  });

  it('move in gives access at once and a newcomer does not read what earlier tenants wrote', async () => {
    must(await call(ravTok).post('/me/room/messages', { body: 'private note before Anu' }), 201);
    await f.fx.query("UPDATE `room_post` SET `created_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR) WHERE `room_id` = ? AND `kind` = 'message'", [roomInternalId]);
    // Ravi and Sam have lived there since before the note.
    await f.fx.query('UPDATE `tenancy` SET `created_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY) WHERE `public_id` IN (?, ?)', [tnRavi.public_id, tnSam.public_id]);
    tnAnu = await makeTenancy(w.o, anu.public_id, { bed_id: bedC, start_date: monthFirst });
    must(await w.o.post(`/tenants/${anu.public_id}/app-access/enable`, {}), 200);
    const anuTok = await login(anu);
    anu.token = anuTok;
    const r = await home(anuTok);
    assert.equal(r.members.length, 3);
    assert.ok(!r.feed.some((p) => p.body.includes('private note')), 'the older feed stays with the older tenants');
    assert.ok((await home(ravTok)).feed.some((p) => p.body.includes('private note')));
  });

  it('move out takes the live room away at once, keeps the own ledger readable, and the room forgets them', async () => {
    must(await w.o.post(`/tenancies/${tnAnu.public_id}/end`, { end_date: today }), 200);
    const gone = await call(anu.token).get('/me/room');
    assert.equal(gone.status, 403, JSON.stringify(gone.body));
    assert.equal((await call(anu.token).put('/me/room/status', { status: 'at_room' })).status, 403);
    assert.equal((await call(anu.token).post('/me/room/pings', { message: 'let me in' })).status, 403);
    assert.equal((await call(anu.token).post('/me/room/messages', { body: 'hello' })).status, 403);
    // the past is read only and still there
    assert.equal((await call(anu.token).get(`/me/rent-history?tenancy_id=${tnAnu.public_id}`)).status, 200);
    assert.deepEqual((await home(ravTok)).members.map((x) => x.name), ['Ravi', 'Sam']);
  });

  it('a person who never lived in the room, or an owner of another account, learns nothing about it', async () => {
    assert.equal((await other.o.get(`/room-bus/rooms/${roomId}`)).status, 404);
    assert.equal((await w.o.get(`/room-bus/rooms/${randomUUID()}`)).status, 404);
    assert.equal((await w.o.get('/room-bus/rooms/nope')).status, 404);
  });
});

describe('financial privacy', () => {
  it('never shows one roommate the rent or the UTR of another', async () => {
    const link = must(await w.o.post(`/tenancies/${tnRavi.public_id}/pay-links`, {}), 201).body.pay_link.url;
    const sub = await f.http().post(`${API}/public/pay/${link.split('/pay/')[1]}/submissions`).send({ utr: '210987654321', amount_paise: 1234500 });
    assert.equal(sub.status, 201, JSON.stringify(sub.body));
    must(await pay(w.o, tnRavi.public_id, { amount_paise: 1234500, reference: 'UTR4455667788' }), 201);
    const asSam = JSON.stringify(await home(samTok));
    // Short digit strings (4321, 12345) can appear by chance inside a UUID or a timestamp's milliseconds, which made this test flaky on CI. Ids and timestamps are
    // removed before the short secrets are looked for; the long ones are checked on the raw payload.
    const noise = asSam.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '').replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '').replace(/"[0-9a-f]{16,}"/gi, '');
    for (const secret of ['1234500', '210987654321', '4455667788']) assert.ok(!asSam.includes(secret), `Sam must not see ${secret}`);
    for (const secret of ['12345', '12,345', '4321', '700000']) assert.ok(!noise.includes(secret), `Sam must not see ${secret}`);
    assert.ok(!/utr|upi|rent_paise|amount_paise/i.test(asSam.replace(/total_paise/g, '')), 'no payment field names in the room payload');
    const asOwnerView = JSON.stringify(must(await w.o.get(`/room-bus/rooms/${roomId}`), 200).body);
    assert.ok(!asOwnerView.includes('210987654321'), 'the host room card carries no UTR either');
  });

  it('shows the shared electricity pool as a live scoreboard, without any per person amount', async () => {
    const util = must(await w.o.patch(`/properties/${w.pg.propertyId}/utilities`, { accounts: [
      { utility_type: 'electricity', room_id: roomId, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' },
    ] }), 200);
    const account = util.body.utility_accounts.find((u) => u.utility_type === 'electricity').public_id;
    const bill = must(await w.o.post(`/utility-accounts/${account}/readings`, { period_ym: ym, curr_reading: 80, prev_reading: 0 })).body.bill.public_id;
    must(await w.o.post(`/utility-bills/${bill}/distribute`, {}), 200);
    await tickets.settle();
    let r = await home(samTok);
    assert.equal(r.scoreboard.length, 1);
    assert.equal(r.scoreboard[0].text, 'Total ₹800 · 0/2 Paid · 2 Pending');
    assert.deepEqual(r.scoreboard[0].pending_names.sort(), ['Ravi', 'Sam']);
    assert.ok(r.feed.some((p) => p.kind === 'bill' && p.body.includes('Total ₹800')), 'the room feed got the line');
    // Ravi pays everything he owes (rent and his half of the bill): the board moves, nobody's amount is shown.
    must(await pay(w.o, tnRavi.public_id, { amount_paise: 5000000, reference: 'AGAIN123456' }), 201);
    r = await home(samTok);
    assert.equal(r.scoreboard[0].text, 'Total ₹800 · 1/2 Paid · 1 Pending');
    assert.deepEqual(r.scoreboard[0].pending_names, ['Sam']);
    assert.ok(!JSON.stringify(r.scoreboard).includes('40000'), 'no per person share');
  });
});

describe('shared assets', () => {
  it('a one tap hand off sets the holder and note for the whole room and keeps a compact history', async () => {
    const key = (await home(ravTok)).assets.find((a) => a.kind === 'key');
    const r = must(await call(ravTok).post(`/me/room/assets/${key.public_id}/handoff`, { preset: 'took_key' }), 200).body.asset;
    assert.deepEqual(r.holder, { name: 'Ravi', is_me: true });
    assert.equal(r.status_note, 'Took to office');
    const asSam = (await home(samTok)).assets.find((a) => a.kind === 'key');
    assert.deepEqual(asSam.holder, { name: 'Ravi', is_me: false });
    must(await call(samTok).post(`/me/room/assets/${key.public_id}/handoff`, { preset: 'shoe_rack' }), 200);
    const after1 = (await home(ravTok)).assets.find((a) => a.kind === 'key');
    assert.equal(after1.holder, null);
    assert.equal(after1.status_note, 'At shoe-rack');
    assert.deepEqual(after1.history.map((h) => h.note), ['At shoe-rack', 'Took to office']);
    const [[row]] = await f.fx.query('SELECT `holder_tenant_id` FROM `room_asset` WHERE `public_id` = ?', [key.public_id]);
    assert.equal(row.holder_tenant_id, null);
    assert.ok((await home(ravTok)).feed.some((p) => p.kind === 'asset' && /Sam/.test(p.body)));
  });

  it('takes a free text hand off, the water can preset, refuses a preset for the wrong item and a stranger asset id', async () => {
    const { assets } = await home(ravTok);
    const key = assets.find((a) => a.kind === 'key');
    const water = assets.find((a) => a.kind === 'water');
    const gas = assets.find((a) => a.kind === 'gas');
    const free = must(await call(samTok).post(`/me/room/assets/${gas.public_id}/handoff`, { holder: 'me', note: 'Router in my bag' }), 200).body.asset;
    assert.equal(free.holder.name, 'Sam');
    const empty = must(await call(ravTok).post(`/me/room/assets/${water.public_id}/handoff`, { preset: 'empty' }), 200).body.asset;
    assert.equal(empty.status_note, 'Empty');
    assert.equal((await call(ravTok).post(`/me/room/assets/${key.public_id}/handoff`, { preset: 'empty' })).status, 400);
    assert.equal((await call(ravTok).post(`/me/room/assets/${key.public_id}/handoff`, { holder: 'them' })).status, 400);
    assert.equal((await call(ravTok).post(`/me/room/assets/${key.public_id}/handoff`, { preset: 'took_key', owner_account_id: 1 })).status, 400);
    assert.equal((await call(ravTok).post(`/me/room/assets/${randomUUID()}/handoff`, { preset: 'took_key' })).status, 404);
    // history stays compact
    for (let i = 0; i < 20; i += 1) await call(ravTok).post(`/me/room/assets/${water.public_id}/handoff`, { holder: 'none', note: `n${i}` });
    const [[c]] = await f.fx.query('SELECT COUNT(*) AS c FROM `room_asset_event` WHERE `asset_id` = (SELECT `id` FROM `room_asset` WHERE `public_id` = ?)', [water.public_id]);
    assert.equal(Number(c.c), 15);
  });

  it('lets only the owner rename, add and hide the shared items', async () => {
    const card = must(await w.o.get(`/room-bus/rooms/${roomId}`), 200).body;
    const gas = card.assets.find((a) => a.kind === 'gas');
    const added = must(await w.o.post(`/room-bus/rooms/${roomId}/assets`, { label: 'Iron box', icon: '🧺' }), 201).body;
    assert.ok(added.assets.some((a) => a.label === 'Iron box'));
    const renamed = must(await w.o.patch(`/room-bus/assets/${gas.public_id}`, { label: 'Gas cylinder' }), 200).body;
    assert.ok(renamed.assets.some((a) => a.label === 'Gas cylinder'));
    assert.equal((await w.s.post(`/room-bus/rooms/${roomId}/assets`, { label: 'x' })).status, 403);
    assert.equal((await w.s.get(`/room-bus/rooms/${roomId}`)).status, 200, 'staff may look');
    assert.equal((await other.o.patch(`/room-bus/assets/${gas.public_id}`, { label: 'x' })).status, 404);
    const hidden = must(await w.o.patch(`/room-bus/assets/${added.assets.find((a) => a.label === 'Iron box').public_id}`, { active: false }), 200).body;
    assert.ok(!hidden.assets.some((a) => a.label === 'Iron box'));
    assert.equal((await home(ravTok)).assets.length, 3);
  });
});

describe('shift aware presence', () => {
  it('answers "anyone inside?" from the roommates\' own coarse status, and never guesses', async () => {
    assert.equal((await home(samTok)).inside.answer, 'Nobody has said they are in the room');
    must(await call(ravTok).put('/me/room/status', { status: 'at_room' }), 200);
    must(await call(samTok).put('/me/room/status', { status: 'sleeping' }), 200);
    const r = await home(samTok);
    assert.deepEqual(r.inside.at_room, ['Ravi']);
    assert.deepEqual(r.inside.sleeping, ['Sam']);
    assert.equal(r.inside.answer, 'Ravi is in the room (Sam sleeping)');
    assert.equal(r.members.find((x) => x.name === 'Ravi').status_label, 'At Room');
    assert.equal(r.members.find((x) => x.name === 'Sam').status_label, 'Sleeping / DND');
    // an old status is not trusted
    await f.fx.query("UPDATE `room_member_status` SET `updated_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 20 HOUR) WHERE `room_id` = ? AND `status` = 'at_room'", [roomInternalId]);
    assert.deepEqual((await home(samTok)).inside.at_room, []);
    // opt out
    must(await call(samTok).put('/me/room/status', { status: null }), 200);
    assert.equal((await home(ravTok)).members.find((x) => x.name === 'Sam').status, null);
    assert.equal((await call(samTok).put('/me/room/status', { status: 'driving' })).status, 400);
    assert.equal((await call(samTok).put('/me/room/status', {})).status, 400);
  });

  it('is visible to roommates only: the host card shows who is in but a stranger tenant cannot read it', async () => {
    must(await call(samTok).put('/me/room/status', { status: 'at_office' }), 200);
    const lone = await makeTenant(other.o, { name: 'Lone Tenant' });
    await makeTenancy(other.o, lone.public_id, { bed_id: other.pg.bedA, start_date: monthFirst });
    must(await other.o.post(`/tenants/${lone.public_id}/app-access/enable`, {}), 200);
    const loneHome = JSON.stringify(await home(await login(lone)));
    assert.ok(!loneHome.includes('Sam') && !loneHome.includes('Ravi'));
  });
});

describe('the two tier delivery ladder', () => {
  it('a routine event goes to the app for free, and to WhatsApp only for a tenant without the app, with the window open, and not sleeping', async () => {
    // Anu moves back in without the app: she is the WhatsApp only roommate.
    must(await w.o.post(`/tenants/${anu.public_id}/app-access/disable`, {}), 200);
    const tn = await makeTenancy(w.o, anu.public_id, { bed_id: bedC, start_date: today });
    tnAnu = tn;
    await window(anu.phone, true);
    await window(sam.phone, true);
    const water = (await home(ravTok)).assets.find((a) => a.kind === 'water');
    must(await call(ravTok).post(`/me/room/assets/${water.public_id}/handoff`, { preset: 'refilled' }), 200);
    await tickets.settle();
    assert.equal(to(anu.phone).length, 1, 'free text to the WhatsApp only roommate');
    assert.equal(to(anu.phone)[0].mode, 'free');
    assert.match(to(anu.phone)[0].text, /Refilled/);
    assert.equal(to(sam.phone).length, 0, 'an app user gets it in the app, not on WhatsApp');
    assert.equal(to(ravi.phone).length, 0, 'never back to the sender');

    sent = [];
    await f.fx.query('INSERT INTO `room_member_status` (`owner_account_id`, `room_id`, `tenant_id`, `status`) SELECT ?, ?, `id`, ? FROM `tenant` WHERE `public_id` = ? ON DUPLICATE KEY UPDATE `status` = VALUES(`status`), `updated_at` = UTC_TIMESTAMP()', [w.owner.accountId, roomInternalId, 'sleeping', anu.public_id]);
    must(await call(ravTok).post(`/me/room/assets/${water.public_id}/handoff`, { preset: 'empty' }), 200);
    await tickets.settle();
    assert.equal(to(anu.phone).length, 0, 'Sleeping / DND is respected for routine events');

    await f.fx.query('DELETE FROM `room_member_status` WHERE `room_id` = ?', [roomInternalId]);
    await window(anu.phone, false);
    must(await call(ravTok).post(`/me/room/assets/${water.public_id}/handoff`, { preset: 'refilled' }), 200);
    await tickets.settle();
    assert.equal(sent.length, 0, 'no open window means no WhatsApp and no template for a routine event');
  });

  it('a critical ping reaches everyone at once, ignores DND, uses free text in the window and the alert template outside it', async () => {
    await resetPings();
    await f.fx.query('INSERT INTO `room_member_status` (`owner_account_id`, `room_id`, `tenant_id`, `status`) SELECT ?, ?, `id`, ? FROM `tenant` WHERE `public_id` = ? ON DUPLICATE KEY UPDATE `status` = VALUES(`status`)', [w.owner.accountId, roomInternalId, 'sleeping', anu.public_id]);
    await window(sam.phone, true);
    await window(anu.phone, false);
    const r = must(await call(ravTok).post('/me/room/pings', { message: 'Locked out, who has the key?' }), 201).body;
    await tickets.settle();
    assert.deepEqual(r.quota, { used: 1, cap: 3, remaining: 2 });
    assert.equal(to(sam.phone).length, 1);
    assert.equal(to(sam.phone)[0].mode, 'free');
    assert.match(to(sam.phone)[0].text, /URGENT.*Ravi.*Locked out/);
    assert.equal(to(anu.phone).length, 1, 'DND is bypassed');
    assert.equal(to(anu.phone)[0].mode, 'template', 'the window is closed, so the one alert template');
    assert.equal(to(ravi.phone).length, 0);
    assert.equal(to(ownerPhone).length, 0, 'the owner is not told unless flagged');
  });

  it('with no alert template named, a lapsed recipient gets nothing (never a half sent cost)', async () => {
    delete process.env.WHATSAPP_ROOM_ALERT_TEMPLATE_NAME;
    assert.deepEqual(await real.roomAlert('+919999999999', 'x', {}), { sent: false, skipped: 'no_template' });
  });

  it('can also tell the owner, per ping or by the account switch', async () => {
    await resetPings();
    must(await call(ravTok).post('/me/room/pings', { message: 'Fire alarm', notify_owner: true }), 201);
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 1);
    sent = [];
    must(await call(ravTok).post('/me/room/pings', { message: 'Gas smell' }), 201);
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 0);
    assert.equal((await w.s.put('/room-bus/settings', { critical_to_owner: true })).status, 403);
    assert.equal(must(await w.o.put('/room-bus/settings', { critical_to_owner: true }), 200).body.critical_to_owner, true);
    await resetPings();
    must(await call(ravTok).post('/me/room/pings', { message: 'Water leak' }), 201);
    await tickets.settle();
    assert.equal(to(ownerPhone).length, 1, 'the account switch adds the owner to every ping');
    must(await w.o.put('/room-bus/settings', { critical_to_owner: false }), 200);
  });

  it('caps urgent pings at 3 per room per day and starts again the next day', async () => {
    await resetPings();
    const used = [];
    for (let i = 0; i < 3; i += 1) used.push(must(await call(i % 2 ? samTok : ravTok).post('/me/room/pings', { message: `ping ${i}` }), 201).body.quota.remaining);
    assert.deepEqual(used, [2, 1, 0], 'the cap is for the room, not per person');
    const blocked = await call(ravTok).post('/me/room/pings', { message: 'one more' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.quota.remaining, 0);
    assert.match(blocked.body.error, /3 urgent pings/);
    await tickets.settle();
    sent = [];
    assert.equal((await call(samTok).post('/me/room/pings', { message: 'again' })).status, 429);
    assert.equal(sent.length, 0, 'a refused ping costs nothing');
    assert.equal((await home(ravTok)).critical.remaining, 0);
    await resetPings();
    assert.equal((await home(ravTok)).critical.remaining, 3, 'a new day');
    assert.equal((await call(ravTok).post('/me/room/pings', { message: '   ' })).status, 400);
  });

  it('two pings sent at the same moment can not slip past the cap', async () => {
    await resetPings();
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => call(i % 2 ? samTok : ravTok).post('/me/room/pings', { message: `race ${i}` })));
    assert.equal(results.filter((r) => r.status === 201).length, 3);
    assert.equal(results.filter((r) => r.status === 429).length, 3);
    await tickets.settle();
  });

  it('tracks read receipts: "1 of 2 seen · Ravi hasn\'t"', async () => {
    await resetPings();
    await f.fx.query('DELETE FROM `room_post` WHERE `room_id` = ?', [roomInternalId]);
    must(await call(samTok).post('/me/room/pings', { message: 'Need the key now' }), 201);
    await tickets.settle();
    const fresh = (await home(ravTok)).feed.find((p) => p.kind === 'critical');
    assert.equal(fresh.seen_by.total, 2, 'everyone but the sender');
    assert.equal(fresh.seen_by.text, '0 of 2 seen · Ravi, Anu haven\'t');
    must(await call(ravTok).post('/me/room/seen', {}), 200);
    const afterSeen = (await home(samTok)).feed.find((p) => p.kind === 'critical');
    assert.equal(afterSeen.seen_by.seen, 1);
    assert.equal(afterSeen.seen_by.text, '1 of 2 seen · Anu hasn\'t');
    assert.equal(afterSeen.mine, true);
    assert.equal(must(await call(ravTok).post('/me/room/seen', {}), 200).body.marked, 0, 'marking twice changes nothing');
  });

  it('validates the body of a ping and of a message', async () => {
    assert.equal((await call(ravTok).post('/me/room/pings', { message: 'x'.repeat(301) })).status, 400);
    assert.equal((await call(ravTok).post('/me/room/pings', { message: 'ok', notify_owner: 'yes' })).status, 400);
    assert.equal((await call(ravTok).post('/me/room/pings', { message: 'ok', room_id: 1 })).status, 400);
    assert.equal((await call(ravTok).post('/me/room/messages', { body: 'x'.repeat(501) })).status, 400);
  });
});

describe('the building megaphone', () => {
  const feedOf = async (tok) => { const r = await home(tok); return [...r.pinned, ...r.feed]; };

  it('pins an announcement to every active room of a property', async () => {
    const r = must(await w.o.post('/room-bus/broadcast', { scope: 'all', property_id: w.pg.propertyId, body: 'Water supply is off from 10 to 12 on Sunday' }), 201).body;
    await tickets.settle();
    const [[c]] = await f.fx.query("SELECT COUNT(*) AS c FROM `room` r JOIN `floor` fl ON fl.id = r.floor_id JOIN `building` b ON b.id = fl.building_id JOIN `property` p ON p.id = b.property_id WHERE p.public_id = ? AND r.status = 'active'", [w.pg.propertyId]);
    assert.equal(r.rooms, Number(c.c));
    assert.ok(r.rooms >= 3);
    const post = (await feedOf(ravTok)).find((p) => p.kind === 'broadcast');
    assert.equal(post.pinned, true);
    assert.equal(post.author.name, 'Host');
    assert.equal(post.seen_by.total, 3, 'the owner post goes to everybody in the room');
    assert.equal((await home(samTok)).pinned.length, 1, 'pinned posts sit in their own list');
    const [[b]] = await f.fx.query("SELECT COUNT(DISTINCT `room_id`) AS rooms FROM `room_post` WHERE `batch_id` = ?", [r.batch_id]);
    assert.equal(Number(b.rooms), r.rooms);
  });

  it('sends it to selected rooms or a single room only, and refuses rooms of another account', async () => {
    const some = must(await w.o.post('/room-bus/broadcast', { scope: 'rooms', room_ids: [roomId, w.pg.roomId], body: 'Fire drill at 6 pm', pin: false }), 201).body;
    assert.equal(some.rooms, 2);
    assert.equal(some.pinned, false);
    const one = must(await w.o.post('/room-bus/broadcast', { scope: 'room', room_ids: [w.pg.room2Id], body: 'Your AC service is tomorrow' }), 201).body;
    assert.equal(one.rooms, 1);
    assert.ok(!(await feedOf(ravTok)).some((p) => p.body.includes('AC service')), 'a single room post stays in that room');
    assert.ok((await feedOf(ravTok)).some((p) => p.body === 'Fire drill at 6 pm' && p.pinned === false));
    assert.equal((await w.o.post('/room-bus/broadcast', { scope: 'rooms', room_ids: [roomId, other.pg.roomId], body: 'x' })).status, 404);
    assert.equal((await other.o.post('/room-bus/broadcast', { scope: 'all', property_id: w.pg.propertyId, body: 'x' })).status, 404);
    assert.equal((await w.o.post('/room-bus/broadcast', { scope: 'room', room_ids: [roomId, w.pg.roomId], body: 'x' })).status, 400);
    assert.equal((await w.o.post('/room-bus/broadcast', { scope: 'all', body: 'x' })).status, 400);
    assert.equal((await w.o.post('/room-bus/broadcast', { scope: 'floor', body: 'x' })).status, 400);
    assert.equal((await w.o.post('/room-bus/broadcast', { scope: 'rooms', room_ids: [roomId], body: ' ' })).status, 400);
    assert.equal((await w.s.post('/room-bus/broadcast', { scope: 'all', property_id: w.pg.propertyId, body: 'staff try' })).status, 403);
  });

  it('is routine: free text only for a WhatsApp only tenant inside the window', async () => {
    sent = [];
    await window(anu.phone, true);
    await f.fx.query('DELETE FROM `room_member_status` WHERE `room_id` = ?', [roomInternalId]);
    must(await w.o.post('/room-bus/broadcast', { scope: 'room', room_ids: [roomId], body: 'Rent day reminder from the host' }), 201);
    await tickets.settle();
    assert.deepEqual(sent.map((m) => [digits(m.phone), m.mode]), [[digits(anu.phone), 'free']]);
    sent = [];
    await window(anu.phone, false);
    must(await w.o.post('/room-bus/broadcast', { scope: 'room', room_ids: [roomId], body: 'No window, no message' }), 201);
    await tickets.settle();
    assert.equal(sent.length, 0);
  });

  it('can be unpinned and removed by the owner, and shows on the host room card', async () => {
    const card = must(await w.o.get(`/room-bus/rooms/${roomId}`), 200).body;
    const pinned = card.pinned.find((p) => p.body.startsWith('Water supply'));
    assert.ok(pinned);
    assert.equal(card.door.room_name, '201');
    const un = must(await w.o.patch(`/room-bus/posts/${pinned.public_id}`, { pinned: false }), 200).body;
    assert.ok(!un.pinned.some((p) => p.public_id === pinned.public_id));
    assert.equal((await w.s.patch(`/room-bus/posts/${pinned.public_id}`, { pinned: true })).status, 403);
    assert.equal((await other.o.del(`/room-bus/posts/${pinned.public_id}`)).status, 404);
    must(await w.o.del(`/room-bus/posts/${pinned.public_id}`), 200);
    assert.ok(![...(await feedOf(ravTok))].some((p) => p.public_id === pinned.public_id));
    const msg = (await feedOf(ravTok)).find((p) => p.kind === 'message');
    if (msg) assert.equal((await w.o.patch(`/room-bus/posts/${msg.public_id}`, { pinned: true })).status, 409);
  });

  it('gives the poster its door links (the tenant app room page, and the wa.me quick start when a business number is set)', async () => {
    process.env.WHATSAPP_BUSINESS_NUMBER = '+91 98765 43210';
    try {
      const door = must(await w.o.get(`/room-bus/rooms/${roomId}`), 200).body.door;
      assert.equal(door.whatsapp_url, 'https://wa.me/919876543210?text=%40room');
      assert.equal(door.property, `Rb PG`);
    } finally { delete process.env.WHATSAPP_BUSINESS_NUMBER; }
    assert.equal(must(await w.o.get(`/room-bus/rooms/${roomId}`), 200).body.door.whatsapp_url, null);
  });
});

describe('the WhatsApp bot', () => {
  const wrap = (m) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [m] } }] }] });
  const ids = [];
  const mk = (from, extra) => { const id = `wamid.rb-${randomUUID()}`; ids.push(id); return { from, id, timestamp: '1760000000', ...extra }; };
  const say = (from, body) => processPayload(wrap(mk(from, { type: 'text', text: { body } })));
  const pick = (from, id) => processPayload(wrap(mk(from, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id, title: 'x' } } })));
  let ravFrom; let samFrom;
  before(() => { ravFrom = digits(ravi.phone); samFrom = digits(sam.phone); });
  after(async () => {
    if (ids.length) await f.fx.query(`DELETE FROM \`webhook_event\` WHERE \`provider\` = 'whatsapp' AND \`external_id\` IN (${ids.map(() => '?').join(',')})`, ids);
    await f.fx.query('DELETE FROM `whatsapp_bot_session` WHERE `phone` IN (?, ?)', [ravFrom, samFrom]);
  });

  it('@room <text> raises a critical ping within the daily cap, and tells the sender what is left', async () => {
    await resetPings();
    await window(sam.phone, true);
    await say(ravFrom, '@room I am locked out');
    await tickets.settle();
    assert.match(to(ravi.phone)[0].text, /Sent to your roommates\. 2 urgent pings left/);
    assert.match(to(sam.phone).find((m) => /URGENT/.test(m.text)).text, /Ravi.*I am locked out/);
    sent = [];
    await say(ravFrom, '@ROOM: second one');
    await say(ravFrom, '@room third');
    await say(ravFrom, '@room fourth is refused');
    await tickets.settle();
    assert.match(to(ravi.phone)[0].text, /1 urgent ping left/);
    assert.match(to(ravi.phone)[1].text, /0 urgent pings left/);
    assert.match(to(ravi.phone)[2].text, /already used its 3 urgent pings/);
    const logs = (await f.fx.query("SELECT `message` FROM `system_event_log` WHERE `owner_account_id` = ? AND `event_code` LIKE 'whatsapp.bot.room%'", [w.owner.accountId]))[0];
    assert.ok(logs.length >= 3);
    assert.ok(!logs.some((l) => /locked out|second one/.test(l.message)), 'the text of a ping is never logged');
    await resetPings();
  });

  it('a bare @room explains itself, and @room beats a chat step that was open', async () => {
    sent = [];
    await say(ravFrom, '@room');
    assert.match(to(ravi.phone)[0].text, /Type @room and then your urgent message/);
    await pick(ravFrom, 'bot_complaint');
    sent = [];
    await say(ravFrom, '@room smoke in the corridor');
    await tickets.settle();
    assert.match(to(ravi.phone)[0].text, /Sent to your roommates/);
    const [[s]] = [(await f.fx.query('SELECT COUNT(*) AS c FROM `whatsapp_bot_session` WHERE `phone` = ?', [ravFrom]))[0]];
    assert.equal(Number(s.c), 0, 'the complaint step was dropped, the next text is not filed as a complaint');
    await resetPings();
  });

  it('has a Room Sync option in the menu, and its one tap rows update the key, the status and answer who is inside', async () => {
    sent = [];
    await say(ravFrom, 'hi');
    assert.ok(sent[0].rows.includes('bot_room'));
    sent = [];
    await say(ravFrom, '5');
    assert.equal(sent[0].mode, 'menu');
    assert.ok(sent[0].rows.includes('bot_room_key_took') && sent[0].rows.includes('bot_room_who'));
    sent = [];
    await pick(ravFrom, 'bot_room_key_took');
    assert.match(to(ravi.phone)[0].text, /Room Key: Ravi has it/);
    const key = (await home(samTok)).assets.find((a) => a.kind === 'key');
    assert.deepEqual(key.holder, { name: 'Ravi', is_me: false });
    assert.equal(key.status_note, 'Took to office');
    await pick(ravFrom, 'bot_room_water_empty');
    assert.equal((await home(samTok)).assets.find((a) => a.kind === 'water').status_note, 'Empty');
    await pick(ravFrom, 'bot_room_st_room');
    await pick(samFrom, 'bot_room_st_dnd');
    sent = [];
    await pick(samFrom, 'bot_room_who');
    assert.match(to(sam.phone)[0].text, /Ravi is in the room \(Sam sleeping\)/);
    assert.equal((await home(ravTok)).me.status, 'at_room');
  });

  it('a tenant who moved out gets no room, and a stranger gets nothing', async () => {
    must(await w.o.post(`/tenancies/${tnSam.public_id}/end`, { end_date: today }), 200);
    sent = [];
    await say(samFrom, '@room let me in');
    await pick(samFrom, 'bot_room_key_took');
    await tickets.settle();
    assert.equal(sent.length, 0, 'findTenant needs an active tenancy, so the bot is silent');
    assert.equal((await call(samTok).get('/me/room')).status, 403);
  });
});
