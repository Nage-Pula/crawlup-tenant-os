'use strict';

// Phase 1 WhatsApp "zero app" tenant bot. A registered tenant (matched on the full phone number Meta sends) writes to the business number and gets:
//   menu            HI, HELLO, MENU or 0: an interactive list with four choices
//   pay             what is owed now and the owner's UPI id
//   receipt         a payment screenshot, at any time, even without opening the menu: read by OCR, filed as a payment claim for the owner to confirm
//   complaint       the next text message becomes a request (type complaint) in the owner's Requests inbox
//   vacate          the next message is the planned move out date, logged as a vacate notice
// Nothing here moves money: a claim waits for the owner exactly like a pay link or tenant app claim. The owner's switch
// (owner_account.whatsapp_bot_enabled, off by default) decides whether the bot answers at all; a number that is not a tenant of an account with
// the switch on gets no reply. Message text is never logged or audited, only what was done.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const sender = require('../auth/whatsapp.sender');
const ocrClient = require('../ocr/ocrClient');
const media = require('./media');
const tickets = require('../tenantapp/ticket.service');
const roomBus = require('../room_bus/roomBus.service');
const pub = require('../payments_p1/public.service');
const { resolveUpi } = require('../payments_p1/upi');
const { createBotPayLink } = require('../payments_p1/payLinks.service');
const { logSystemEvent } = require('../syslog/systemLog.service');
const audit = require('../audit/audit.service');
const { ACTIONS } = require('../audit/actions');
const { newPublicId } = require('../../utils/ids');
const ist = require('../../utils/ist');
const { n, rupees, dueTotals, emptyDue, today } = require('../tenancy/common');
const { getStorage, configured } = require('../../storage');

const SESSION_MINUTES = 30;
const MAX_OPEN_REQUESTS = 20;
const MAX_COMPLAINT_CHARS = 1000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VACATE_DAYS = 366;

const STEP = Object.freeze({ COMPLAINT: 'awaiting_complaint', VACATE: 'awaiting_vacate_date', UTR: 'awaiting_utr' });
const ROW = Object.freeze({ PAY: 'bot_pay', RECEIPT: 'bot_receipt', COMPLAINT: 'bot_complaint', VACATE: 'bot_vacate', ROOM: 'bot_room', INFO: 'bot_info' });
// Sprint 3: the host's own info rows (WiFi, food timings, house rules...). A row id is this prefix plus the item's public id.
const ITEM_PREFIX = 'bot_item_';
// Room Sync (Phase 5): one tap hand offs of the room's key and water can, your own status, and who is inside. Same free 24 hour window as every bot reply.
const ROOM_ROW = Object.freeze({
  bot_room_key_took: { preset: 'took_key' }, bot_room_key_rack: { preset: 'shoe_rack' }, bot_room_key_inside: { preset: 'inside' }, bot_room_water_empty: { preset: 'empty' },
  bot_room_st_room: { status: 'at_room' }, bot_room_st_office: { status: 'at_office' }, bot_room_st_dnd: { status: 'sleeping' }, bot_room_who: { who: true },
});
const ROOM_MENU = {
  body: 'Room Sync: update the key, water can or your status in one tap. To raise an urgent alarm for the whole room type: @room your message',
  button: 'Choose',
  title: 'Room Sync',
  rows: [
    { id: 'bot_room_key_took', title: 'Took key to office', description: 'You have the room key now' },
    { id: 'bot_room_key_rack', title: 'Key at shoe-rack', description: 'The key is at the shoe-rack' },
    { id: 'bot_room_key_inside', title: 'Key inside room', description: 'The key is inside the room' },
    { id: 'bot_room_water_empty', title: 'Water can empty', description: 'Tell the room the can is empty' },
    { id: 'bot_room_st_room', title: 'I am at the room', description: 'Share: At Room' },
    { id: 'bot_room_st_office', title: 'I am at office', description: 'Share: At Office' },
    { id: 'bot_room_st_dnd', title: 'Sleeping / DND', description: 'Share: Sleeping, no routine pings' },
    { id: 'bot_room_who', title: 'Who is inside?', description: 'See who is in the room now' },
  ],
};
const MENU_WORDS = new Set(['hi', 'hello', 'menu', '0']);
const NUMBER_CHOICE = { 1: ROW.PAY, 2: ROW.RECEIPT, 3: ROW.COMPLAINT, 4: ROW.VACATE, 5: ROW.ROOM };

const MENU = {
  body: 'Hello! What would you like to do?',
  button: 'Choose',
  title: 'Tenant help',
  rows: [
    { id: ROW.PAY, title: 'Pay Rent / Dues', description: 'See what you owe and where to pay' },
    { id: ROW.RECEIPT, title: 'Upload Receipt', description: 'Send your UPI payment screenshot' },
    { id: ROW.COMPLAINT, title: 'Raise Complaint', description: 'Tell your host about a problem' },
    { id: ROW.VACATE, title: 'Vacate Notice', description: 'Tell your host your move out date' },
    { id: ROW.ROOM, title: 'Room Sync (Key / Status)', description: 'Key, water can, who is inside' },
  ],
};
const MENU_FALLBACK = 'Reply 1 for Pay Rent / Dues, 2 for Upload Receipt, 3 for Raise Complaint, 4 for Vacate Notice, 5 for Room Sync (Key / Status).';

// ---------- small helpers ----------

const clip = (v, max) => String(v === null || v === undefined ? '' : v).replace(/[\r\n\t]+/g, ' ').slice(0, max);

// One message at a time per phone, so two quick messages can not race on the session row.
const queues = new Map();
function inOrder(key, task) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(task, task);
  const tail = next.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return next;
}

// 15/01/2027, 15-1-2027, 2027-01-15, 15 Jan 2027, 15 January 2027. Null when it is not a real date.
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseDateText(input) {
  const t = String(input || '').trim().replace(/\s+/g, ' ');
  let y; let m; let d; let hit;
  if ((hit = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) { y = hit[1]; m = hit[2]; d = hit[3]; }
  else if ((hit = /^(\d{1,2})[/\-. ](\d{1,2})[/\-. ](\d{4})$/.exec(t))) { d = hit[1]; m = hit[2]; y = hit[3]; }
  else if ((hit = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9}),? (\d{4})$/i.exec(t))) {
    const idx = MONTH_NAMES.indexOf(hit[2].slice(0, 3).toLowerCase());
    if (idx < 0) return null;
    d = hit[1]; m = String(idx + 1); y = hit[3];
  } else return null;
  const out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return ist.isValidDate(out) ? out : null;
}

// ---------- who is writing ----------

// The tenant behind a phone number: an active tenant with an active tenancy, in an active account whose owner switched the bot on.
// If the number is a tenant of several accounts, the newest tenancy wins.
async function findTenant(fromDigits) {
  if (!/^\d{10,15}$/.test(fromDigits)) return null;
  const [[row]] = await pool.query(
    `SELECT te.id AS tenant_id, te.name, te.user_id, te.owner_account_id, te.phone,
            ty.id AS tenancy_id, ty.rent_paise, ty.property_id, ty.room_id, (SELECT r0.name FROM room r0 WHERE r0.id = ty.room_id) AS room_name, p.public_id AS property_public_id, p.name AS property_name
       FROM \`tenant\` te
       JOIN \`owner_account\` a ON a.id = te.owner_account_id AND a.status = 'active' AND a.whatsapp_bot_enabled = 1
       JOIN \`tenancy\` ty ON ty.tenant_id = te.id AND ty.owner_account_id = te.owner_account_id AND ty.status = 'active'
       JOIN \`property\` p ON p.id = ty.property_id AND p.owner_account_id = ty.owner_account_id
      WHERE te.phone = ? AND te.status = 'active'
      ORDER BY ty.id DESC LIMIT 1`,
    [`+${fromDigits}`]
  );
  return row || null;
}

async function getSession(phone) {
  const [[row]] = await pool.query(
    `SELECT \`tenant_id\`, \`current_step\`, \`context_json\`, (\`updated_at\` >= NOW() - INTERVAL ${SESSION_MINUTES} MINUTE) AS fresh FROM \`whatsapp_bot_session\` WHERE \`phone\` = ? LIMIT 1`,
    [phone]
  );
  if (!row) return null;
  let context = row.context_json;
  if (typeof context === 'string') { try { context = JSON.parse(context); } catch (_e) { context = null; } }
  return { tenantId: row.tenant_id, step: row.current_step, context: context && typeof context === 'object' ? context : {}, fresh: Boolean(row.fresh) };
}

async function setSession(phone, tenantId, step, context) {
  await pool.query(
    'INSERT INTO `whatsapp_bot_session` (`phone`, `tenant_id`, `current_step`, `context_json`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `tenant_id` = VALUES(`tenant_id`), `current_step` = VALUES(`current_step`), `context_json` = VALUES(`context_json`), `updated_at` = CURRENT_TIMESTAMP',
    [phone, tenantId, step, JSON.stringify(context || {})]
  );
}

async function clearSession(phone) {
  await pool.query('DELETE FROM `whatsapp_bot_session` WHERE `phone` = ?', [phone]);
}

// A screenshot stored for a later UTR is dropped when the chat moves on without using it.
async function dropKey(context) {
  if (context && typeof context.screenshotKey === 'string') await getStorage().delete(context.screenshotKey).catch(() => {});
}

// ---------- replies and log ----------

function reply(t, text) {
  return sender.sendBotText(`+${t.fromDigits}`, text, { ownerAccountId: t.owner_account_id });
}

// action is a short word (menu, pay_info, complaint, vacate, receipt, ...). It shows in the owner's bot activity card.
function record(t, action, message, { level = 'info', metadata = null } = {}) {
  logSystemEvent({ ownerAccountId: t.owner_account_id }, {
    source: 'whatsapp', level, code: `whatsapp.bot.${action}`, message: clip(`${clip(t.name, 60)}: ${message}`, 300),
    metadata: { action, ...(metadata || {}) },
  });
}

// ---------- the four choices ----------

// The built in choices, then the host's own rows that apply to this tenant's property and room: up to four directly, and one
// "More / House Info" row that opens the rest. Never more than 10 rows (the WhatsApp list limit). Reading them must never break the menu.
async function menuFor(t) {
  let items = [];
  try { items = await require('../whatsapp_hub/hub.service').itemsForTenant(t.owner_account_id, t.property_id, t.room_id); } catch (_e) { items = []; }
  const main = items.filter((i) => i.placement === 'main').slice(0, 4);
  const more = items.filter((i) => i.placement === 'more');
  const rows = [...MENU.rows, ...main.map((i) => ({ id: `${ITEM_PREFIX}${i.public_id}`, title: i.title, description: 'From your host' }))];
  if (more.length > 0) rows.push({ id: ROW.INFO, title: 'More / House Info', description: 'WiFi, timings, rules and more' });
  const extra = main.map((i, n) => `${6 + n} for ${i.title}`).concat(more.length > 0 ? [`${6 + main.length} for More / House Info`] : []);
  return { menu: { ...MENU, rows }, fallback: extra.length > 0 ? `${MENU_FALLBACK.replace(/\.$/, '')}, ${extra.join(', ')}.` : MENU_FALLBACK, map: [...main.map((i) => `${ITEM_PREFIX}${i.public_id}`), ...(more.length > 0 ? [ROW.INFO] : [])] };
}

async function sendMenu(t) {
  const m = await menuFor(t);
  const r = await sender.sendBotMenu(`+${t.fromDigits}`, m.menu, { ownerAccountId: t.owner_account_id });
  // A failed interactive send (or WhatsApp not configured) still gets the choices as plain text.
  if (!r || !r.sent) await reply(t, `${MENU.body}\n${m.fallback}`);
  record(t, 'menu', 'opened the menu');
}

// "More / House Info": a list of the host's rows placed under More.
async function showInfoMenu(t) {
  const hub = require('../whatsapp_hub/hub.service');
  const items = (await hub.itemsForTenant(t.owner_account_id, t.property_id, t.room_id)).filter((i) => i.placement === 'more');
  record(t, 'info_menu', 'opened House Info');
  if (items.length === 0) return reply(t, 'Your host has not added any house information yet. Send HI for the menu.');
  const rows = items.slice(0, 10).map((i) => ({ id: `${ITEM_PREFIX}${i.public_id}`, title: i.title, description: '' }));
  const r = await sender.sendBotMenu(`+${t.fromDigits}`, { body: 'House Info: choose one', button: 'Choose', title: 'House Info', rows }, { ownerAccountId: t.owner_account_id });
  if (!r || !r.sent) await reply(t, `House Info:\n${items.slice(0, 10).map((i) => `- ${i.title}`).join('\n')}\nSend HI for the menu.`);
  return undefined;
}

async function onItem(t, rowId) {
  const item = await require('../whatsapp_hub/hub.service').itemForTenant(t.owner_account_id, t.property_id, t.room_id, rowId.slice(ITEM_PREFIX.length));
  if (!item) return reply(t, 'That information is not available any more. Send HI for the menu.');
  record(t, 'info_item', `read ${clip(item.title, 40)}`);
  return reply(t, `${item.title}\n${item.body}\n\nSend HI for the menu.`);
}

// "₹12,500" for a button label (20 characters at most, whole rupees, Indian grouping).
const rupeesShort = (paise) => `\u20B9${Math.ceil(Number(paise) / 100).toLocaleString('en-IN')}`;

async function showDues(t) {
  const due = (await dueTotals(t.owner_account_id, [t.tenancy_id], today())).get(t.tenancy_id) || emptyDue();
  const owed = due.overdue_paise + due.pending_paise;
  const upi = await resolveUpi(t.owner_account_id, t.property_id);
  const lines = [];
  if (owed <= 0) lines.push('You have nothing due right now. Thank you!');
  else {
    lines.push(`You owe ${rupees(owed)}${due.overdue_paise > 0 ? ` (${rupees(due.overdue_paise)} is overdue)` : ''} for ${t.property_name}.`);
    if (due.oldest_due_date) lines.push(`Oldest due date: ${String(due.oldest_due_date).slice(0, 10)}.`);
  }
  if (upi) lines.push(`Pay by UPI to: ${upi.vpa}${upi.payee ? ` (${upi.payee})` : ''}`);
  else lines.push('Your host has not shared a UPI id yet. Please ask them how to pay.');
  if (owed > 0 && upi) lines.push('After paying, send the payment screenshot here and we will tell your host.');
  lines.push('Send HI for the menu.');
  // Owing money and a UPI id on file: one tap "Pay Dues" button that opens the pay page, which hands over to GPay, PhonePe or Paytm on a phone.
  // Without the button (no link base, WhatsApp refuses it) the same lines go as plain text, so nothing is lost.
  let buttonSent = false;
  if (owed > 0 && upi) {
    try {
      const url = await createBotPayLink(t.owner_account_id, t.tenancy_id, owed);
      if (url) {
        const r = await sender.sendBotCtaUrl(`+${t.fromDigits}`, { body: lines.join('\n'), buttonText: `Pay Dues ${rupeesShort(owed)}`, url }, { ownerAccountId: t.owner_account_id });
        buttonSent = Boolean(r && r.sent);
      }
    } catch (_e) { buttonSent = false; }
  }
  if (!buttonSent) await reply(t, lines.join('\n'));
  record(t, 'pay_info', owed > 0 ? `asked for dues, ${rupees(owed)} owed` : 'asked for dues, nothing owed', { metadata: { owed_paise: owed } });
}

async function createComplaint(t, text) {
  const body = String(text || '').trim();
  if (!body) { await reply(t, 'Please type your complaint as a message, or send HI for the menu.'); return; }
  if (body.length > MAX_COMPLAINT_CHARS) { await reply(t, `That is a bit long. Please keep it under ${MAX_COMPLAINT_CHARS} characters and send it again.`); return; }
  const publicId = newPublicId();
  let full = false;
  let ticketId = null;
  let ticketCode = null;
  await withTransaction(async (conn) => {
    const [[open]] = await conn.query("SELECT COUNT(*) AS cnt FROM `tenant_request` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` IN ('open','in_progress')", [t.tenancy_id, t.owner_account_id]);
    if (n(open.cnt) >= MAX_OPEN_REQUESTS) { full = true; return; }
    const made = await tickets.insertTicket(conn, { publicId, owner: t.owner_account_id, propertyId: t.property_id, tenancyId: t.tenancy_id, tenantId: t.tenant_id, type: 'complaint', summary: body.split('\n')[0].slice(0, 120), description: body, by: 'tenant' });
    ticketId = made.id; ticketCode = made.ticketCode;
    const ins = { insertId: made.id };
    await conn.query(
      "INSERT INTO `tenant_request_message` (`public_id`, `owner_account_id`, `request_id`, `author_role`, `author_user_id`, `kind`, `body`) VALUES (?, ?, ?, 'tenant', ?, 'message', ?)",
      [newPublicId(), t.owner_account_id, ins.insertId, t.user_id || null, body]
    );
    await audit.recordStrict({ ownerAccountId: t.owner_account_id, actorUserId: t.user_id || null, actorRole: 'tenant' }, {
      action: ACTIONS.TENANT_REQUEST_CREATE, entityType: 'tenant_request', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: 'A tenant sent a complaint request on WhatsApp',
    }, conn);
  });
  await clearSession(t.fromDigits);
  if (full) {
    await reply(t, 'You already have many open requests. Please wait for your host to answer, then try again.');
    record(t, 'complaint_refused', 'tried to raise a complaint but has too many open requests', { level: 'warn' });
    return;
  }
  tickets.background(tickets.notifyHost(ticketId));
  await reply(t, `Thank you. Your complaint is noted (ref ${ticketCode}). Your host will look at it. Send HI for the menu.`);
  record(t, 'complaint', 'raised a complaint', { metadata: { request_public_id: publicId } });
}

async function createVacateNotice(t, text) {
  const date = parseDateText(text);
  const to = today();
  if (!date) { await reply(t, 'I could not read that date. Please send it like 15/01/2027, or send HI for the menu.'); return; }
  if (date < to) { await reply(t, 'That date has already passed. Please send the date you plan to move out, for example 15/01/2027.'); return; }
  if (date > ist.addDays(to, MAX_VACATE_DAYS)) { await reply(t, 'That date is more than a year away. Please send a closer date, or talk to your host.'); return; }
  const publicId = newPublicId();
  await withTransaction(async (conn) => {
    await conn.query(
      "INSERT INTO `vacate_notice` (`public_id`, `owner_account_id`, `property_id`, `tenancy_id`, `tenant_id`, `planned_date`, `channel`, `status`) VALUES (?, ?, ?, ?, ?, ?, 'whatsapp', 'open')",
      [publicId, t.owner_account_id, t.property_id, t.tenancy_id, t.tenant_id, date]
    );
    await audit.recordStrict({ ownerAccountId: t.owner_account_id, actorUserId: t.user_id || null, actorRole: 'tenant' }, {
      action: ACTIONS.TENANCY_VACATE_NOTICE, entityType: 'vacate_notice', entityPublicId: publicId, propertyPublicId: t.property_public_id,
      summary: `A tenant gave a move out date of ${date} on WhatsApp`, changes: { planned_date: { from: null, to: date } },
    }, conn);
  });
  require('../notifications/notifications.service').vacateNotice(t.owner_account_id, t.name, date);
  await clearSession(t.fromDigits);
  await reply(t, `Noted. We told your host you plan to move out on ${date}. Your host will confirm with you. Send HI for the menu.`);
  record(t, 'vacate', `gave a move out date of ${date}`, { metadata: { planned_date: date, notice_public_id: publicId } });
}

// ---------- payment screenshot ----------

const sayError = (err) => (err && err.publicMessage ? String(err.publicMessage).slice(0, 160) : null);

// Files the claim. amountPaise null means "not read": the dues (or the rent when nothing is due) are noted and the owner checks the figure.
async function fileClaim(t, { utr, amountPaise, screenshotKey, upiId }) {
  let amount = amountPaise;
  let guessed = false;
  if (!amount) {
    const due = (await dueTotals(t.owner_account_id, [t.tenancy_id], today())).get(t.tenancy_id) || emptyDue();
    amount = due.overdue_paise + due.pending_paise > 0 ? due.overdue_paise + due.pending_paise : n(t.rent_paise);
    guessed = true;
  }
  let out;
  try {
    out = await pub.submitFor(
      { owner_account_id: t.owner_account_id, tenancy_id: t.tenancy_id, rent_paise: t.rent_paise, link_id: null },
      { utr, amount_paise: amount }, null, {},
      { channel: 'whatsapp', actorUserId: t.user_id || null, actorRole: 'tenant', screenshotKey: screenshotKey || null }
    );
  } catch (err) {
    const why = sayError(err);
    record(t, 'receipt_refused', `payment screenshot not filed${why ? `: ${why}` : ''}`, { level: 'warn', metadata: { utr_last4: utr.slice(-4) } });
    if (err && err.status === 409) return { ok: false, final: true, text: 'That UTR has already been sent. If you think this is a mistake, please talk to your host.' };
    if (err && err.status === 429) return { ok: false, final: true, text: 'You already have several payments waiting for your host. Please wait for them to be confirmed.' };
    if (err && err.status === 400) return { ok: false, text: `${why || 'Something looked wrong'}. Please type the 12 digit UTR and the amount, for example: 123456789012 15000` };
    throw err;
  }
  let mismatch = '';
  if (upiId) {
    const upi = await resolveUpi(t.owner_account_id, t.property_id);
    if (upi && upi.vpa.toLowerCase() !== upiId.toLowerCase()) mismatch = `\nNote: the screenshot shows a payment to ${upiId}, but your host's UPI id is ${upi.vpa}.`;
  }
  const lines = [
    'Got your payment screenshot.',
    `UTR: ${utr}`,
    `Amount: ${rupees(amount)}${guessed ? ' (we could not read it, so this is what you owe; your host will check)' : ''}`,
    'Status: waiting for your host to confirm. You will get a receipt once they do.',
  ];
  record(t, 'receipt', `sent a payment screenshot, ${rupees(amount)}, UTR ending ${utr.slice(-4)}`, {
    metadata: { utr_last4: utr.slice(-4), amount_paise: amount, amount_read: !guessed, upi_mismatch: Boolean(mismatch), submission_public_id: out.public_id },
  });
  return { ok: true, text: lines.join('\n') + mismatch };
}

async function onImage(t, m, session) {
  const mediaId = m.image && m.image.id;
  let buf;
  try {
    buf = await media.download(mediaId);
  } catch (err) {
    record(t, 'receipt_failed', `picture could not be downloaded (${clip(err && err.message, 80)})`, { level: 'warn' });
    await reply(t, 'Sorry, I could not open that picture. Please send it again.');
    return;
  }
  const ext = pub.sniffImage(buf);
  if (!ext || buf.length > MAX_IMAGE_BYTES) {
    await reply(t, 'Please send the payment screenshot as a photo (jpeg, png or webp, up to 5 MB).');
    return;
  }
  const scan = await ocrClient.scan('payment', { buffer: buf, size: buf.length });
  const d = scan.available && scan.data ? scan.data : {};
  const utr = typeof d.utr_number === 'string' && /^\d{12}$/.test(d.utr_number) ? d.utr_number : null;
  const amount = Number.isSafeInteger(d.extracted_amount_paise) && d.extracted_amount_paise > 0 ? d.extracted_amount_paise : null;
  const upiId = typeof d.upi_id === 'string' && /^[\w.\-]{2,64}@[A-Za-z][\w.\-]{1,30}$/.test(d.upi_id) ? d.upi_id : null;

  if (d.status_detected === 'failed') {
    record(t, 'receipt_failed', 'sent a screenshot that shows a failed payment', { level: 'warn' });
    await reply(t, 'This screenshot shows the payment did not go through. Please pay again and send the new screenshot.');
    return;
  }
  // A new picture replaces one that was waiting for a UTR.
  if (session && session.context) await dropKey(session.context);
  const key = configured() ? await getStorage().put(buf, ext).catch(() => null) : null;

  if (!utr) {
    await setSession(t.fromDigits, t.tenant_id, STEP.UTR, { screenshotKey: key, amountPaise: amount, upiId });
    record(t, 'receipt_needs_utr', scan.available ? 'sent a screenshot, the UTR could not be read' : 'sent a screenshot, the reader is unavailable', { metadata: { ocr_available: scan.available } });
    await reply(t, `I could not read the 12 digit UTR from the picture${amount ? ` (I saw ${rupees(amount)})` : ''}. Please type it${amount ? '' : ' with the amount'}, for example: 123456789012${amount ? '' : ' 15000'}`);
    return;
  }
  const r = await fileClaim(t, { utr, amountPaise: amount, screenshotKey: key, upiId });
  if (!r.ok && key) await getStorage().delete(key).catch(() => {});
  if (r.ok) await clearSession(t.fromDigits);
  await reply(t, r.text);
}

// The tenant typed the UTR (and maybe the amount in rupees) after the picture could not be read.
async function onUtrText(t, text, session) {
  const hit = /^\s*(\d{12})(?:\s+(?:rs\.?|₹)?\s*(\d{1,7})(?:\.(\d{1,2}))?)?\s*$/i.exec(String(text || ''));
  if (!hit) { await reply(t, 'Please type the 12 digit UTR, for example: 123456789012  (or send HI for the menu).'); return; }
  let amount = session.context.amountPaise || null;
  if (hit[2]) amount = Number(hit[2]) * 100 + (hit[3] ? Number(hit[3].padEnd(2, '0')) : 0);
  const r = await fileClaim(t, { utr: hit[1], amountPaise: amount, screenshotKey: session.context.screenshotKey || null, upiId: session.context.upiId || null });
  // Stay in the step after a typo so a corrected UTR can be typed; success, a duplicate UTR or a full queue ends it.
  if (r.ok || r.final) {
    if (!r.ok) await dropKey(session.context);
    await clearSession(t.fromDigits);
  }
  await reply(t, r.text);
}

// ---------- Room Sync ----------

const roomMember = (t) => roomBus.memberFromBot(t, t.room_name);

async function showRoomMenu(t) {
  const r = await sender.sendBotMenu(`+${t.fromDigits}`, ROOM_MENU, { ownerAccountId: t.owner_account_id });
  if (!r || !r.sent) await reply(t, 'Room Sync: type @room your message for an urgent alarm to the whole room. Or use the app for the key, water can and status. Send HI for the menu.');
  record(t, 'room_menu', 'opened Room Sync');
}

async function onRoomRow(t, rowId) {
  const act = ROOM_ROW[rowId];
  const m = roomMember(t);
  try {
    if (act.preset) {
      const a = await roomBus.presetByCode(m, act.preset);
      await reply(t, `Done. ${a.icon} ${a.label}: ${a.holder ? `${a.holder.name} has it` : (a.status_note || 'updated')}${a.holder && a.status_note ? ` (${a.status_note.toLowerCase()})` : ''}. Your roommates can see it in the app.`);
      record(t, 'room_asset', `updated ${a.label}`, { metadata: { preset: act.preset } });
    } else if (act.status) {
      const s = await roomBus.setStatus(m, act.status);
      await reply(t, `Your status is now: ${s.label}. Only your roommates can see it. Send HI for the menu.`);
      record(t, 'room_status', `set status ${act.status}`);
    } else {
      await reply(t, `${await roomBus.insideAnswer(m)}.`);
      record(t, 'room_who', 'asked who is inside');
    }
  } catch (err) {
    const why = sayError(err);
    if (!why) throw err;
    await reply(t, why);
  }
}

// "@room <text>": a critical ping to everyone in the room (3 per room per IST day). The text is never written to the log.
async function onRoomPing(t, message) {
  if (!message.trim()) { await reply(t, 'Type @room and then your urgent message, for example: @room I am locked out. It goes to everyone in your room at once (3 per room per day).'); return; }
  try {
    const r = await roomBus.sendCritical(roomMember(t), { message });
    await reply(t, `🚨 Sent to your roommates. ${r.quota.remaining} urgent ping${r.quota.remaining === 1 ? '' : 's'} left today for your room.`);
    record(t, 'room_ping', 'sent an urgent room ping', { metadata: { used: r.quota.used } });
  } catch (err) {
    const why = sayError(err);
    if (!why) throw err;
    record(t, 'room_ping_refused', 'urgent room ping not sent', { level: 'warn' });
    await reply(t, why);
  }
}

// ---------- the router ----------

async function choose(t, row, session) {
  if (session && session.context) await dropKey(session.context);
  if (row === ROW.PAY) { await clearSession(t.fromDigits); return showDues(t); }
  if (row === ROW.RECEIPT) {
    await clearSession(t.fromDigits);
    record(t, 'receipt_prompt', 'chose Upload Receipt');
    return reply(t, 'Send the screenshot of your UPI payment here as a photo. I will read the UTR and amount and tell your host.');
  }
  if (row === ROW.COMPLAINT) {
    await setSession(t.fromDigits, t.tenant_id, STEP.COMPLAINT, {});
    record(t, 'complaint_prompt', 'chose Raise Complaint');
    return reply(t, 'Please describe the problem in one message and I will pass it to your host.');
  }
  if (row === ROW.VACATE) {
    await setSession(t.fromDigits, t.tenant_id, STEP.VACATE, {});
    record(t, 'vacate_prompt', 'chose Vacate Notice');
    return reply(t, 'On which date do you plan to move out? Please send it like 15/01/2027.');
  }
  if (row === ROW.ROOM) { await clearSession(t.fromDigits); return showRoomMenu(t); }
  if (row === ROW.INFO) { await clearSession(t.fromDigits); return showInfoMenu(t); }
  return sendMenu(t);
}

async function route(t, m) {
  let session = await getSession(t.fromDigits);
  if (session && (!session.fresh || session.tenantId !== t.tenant_id)) { await dropKey(session.context); await clearSession(t.fromDigits); session = null; }

  if (m.type === 'image') return onImage(t, m, session);

  let text = '';
  let rowId = null;
  if (m.type === 'text') text = String((m.text && m.text.body) || '').trim();
  else if (m.type === 'interactive' && m.interactive) {
    const r = m.interactive.list_reply || m.interactive.button_reply;
    rowId = r && typeof r.id === 'string' ? r.id : null;
  } else {
    await reply(t, 'I can read text messages and payment screenshots. Send HI for the menu.');
    return undefined;
  }

  const word = text.toLowerCase().replace(/[.!\s]+$/g, '');
  if (rowId && Object.prototype.hasOwnProperty.call(ROOM_ROW, rowId)) { if (session) { await dropKey(session.context); await clearSession(t.fromDigits); } return onRoomRow(t, rowId); }
  // @room is urgent: it beats whatever step the chat was in.
  const ping = /^@room\b[\s:,-]*([\s\S]*)$/i.exec(text);
  if (ping) { if (session) { await dropKey(session.context); await clearSession(t.fromDigits); } return onRoomPing(t, ping[1]); }
  if (rowId && rowId.startsWith(ITEM_PREFIX)) { if (session) { await dropKey(session.context); await clearSession(t.fromDigits); } return onItem(t, rowId); }
  if (rowId && Object.values(ROW).includes(rowId)) return choose(t, rowId, session);
  if (MENU_WORDS.has(word)) { if (session) { await dropKey(session.context); await clearSession(t.fromDigits); } return sendMenu(t); }
  if (session) {
    if (session.step === STEP.COMPLAINT) return createComplaint(t, text);
    if (session.step === STEP.VACATE) return createVacateNotice(t, text);
    if (session.step === STEP.UTR) return onUtrText(t, text, session);
  }
  if (NUMBER_CHOICE[word]) return choose(t, NUMBER_CHOICE[word], session);
  // 6, 7 ... are the host's own rows, in the order the text menu listed them.
  if (/^\d{1,2}$/.test(word) && Number(word) > 5) {
    const target = (await menuFor(t)).map[Number(word) - 6];
    if (target === ROW.INFO) return choose(t, ROW.INFO, session);
    if (target) return onItem(t, target);
  }
  await reply(t, 'Send HI to see what I can do.');
  return undefined;
}

// Called for each inbound message after the webhook has already answered 200. Never throws.
async function handleInbound(m) {
  try {
    if (!m || typeof m !== 'object') return;
    const from = String(m.from || '').replace(/\D/g, '');
    if (!from) return;
    const t = await findTenant(from);
    if (!t) return; // not a tenant, or the owner has the bot off: stay silent
    t.fromDigits = from;
    // Meta delivers at least once. A message id seen before is not answered twice.
    if (typeof m.id === 'string' && m.id) {
      const [ins] = await pool.query('INSERT IGNORE INTO `webhook_event` (`provider`, `external_id`) VALUES (?, ?)', ['whatsapp', m.id.slice(0, 100)]);
      if (!ins.affectedRows) return;
    }
    await inOrder(from, () => route(t, m));
  } catch (err) {
    console.warn(`whatsapp bot failed name=${err && err.name}`);
    logSystemEvent(null, { source: 'whatsapp', level: 'error', code: 'whatsapp.bot.error', status: 500, message: `bot failed: ${clip(err && err.name, 40)} ${clip(err && err.message, 160)}` });
  }
}

module.exports = { handleInbound, parseDateText, MENU, STEP };
