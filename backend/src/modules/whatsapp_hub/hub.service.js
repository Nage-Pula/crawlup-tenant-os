'use strict';

// The WhatsApp hub (Sprint 3), owner only: reusable templates, targeted sends with a cost preview, and the host's own rows in the tenant bot menu.
//
// Delivery rules (they follow how WhatsApp Cloud works):
//   * Inside the 24 hour window a tenant's own message opened: a plain message, no template needed, no per message fee.
//   * Outside the window only an APPROVED template can be sent. A template of mode meta that Meta approved goes as that template; anything else
//     can not reach that person today and is counted as "not reached" (shown in the preview BEFORE sending, never silently dropped).
//   * The cost shown is an estimate from fixed rates below (Meta's rate card changes), never a bill.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const sender = require('../auth/whatsapp.sender');
const meta = require('./metaTemplates');
const { newPublicId, isUuid } = require('../../utils/ids');
const { normalizePhone } = require('../../utils/phone');
const { resolveUpi } = require('../payments_p1/upi');
const { notFound, pathId, iso, today, dueTotals } = require('../tenancy/common');

const VARIABLES = Object.freeze(['tenant_name', 'room_number', 'property_name', 'due_amount', 'upi_id']);
const SAMPLE = { tenant_name: 'Asha', room_number: '302', property_name: 'Sree Mansion', due_amount: 'Rs 5,000', upi_id: 'host@upi' };
const RATE_PAISE = Object.freeze({ UTILITY: 46, MARKETING: 78 });
const MAX_RECIPIENTS = 300;
const MAX_TEMPLATES = 50;
const MAX_ITEMS = 30;
const MAX_MAIN_ITEMS = 4; // the menu holds 10 rows: 5 built in, up to 4 of the host's, 1 "More / House Info"
const VAR_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const ITEM_KINDS = Object.freeze(['wifi', 'food', 'rules', 'gate', 'emergency', 'custom']);

const parse = (v) => { if (v === null || v === undefined) return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch (_e) { return null; } };
const digits = (p) => String(p || '').replace(/\D/g, '');

function objectBody(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  return body;
}
function str(v, name, min, max) {
  if (typeof v !== 'string') throw propError(400, `${name} is required`);
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (s.length < min || s.length > max) throw propError(400, `${name} must be ${min} to ${max} characters`);
  return s;
}

// ---- variables ----

// {{ tenant_name }} becomes {{tenant_name}}. An unknown name is a 400, so a typo is caught when the template is saved, not when 200 people get "{{teant_name}}".
function cleanBody(raw) {
  const body = str(raw, 'body', 1, 1024);
  const used = [];
  const normal = body.replace(VAR_RE, (_m, name) => {
    if (!VARIABLES.includes(name)) throw propError(400, `{{${name.slice(0, 30)}}} is not a variable. Use: ${VARIABLES.map((v) => `{{${v}}}`).join(', ')}`);
    if (!used.includes(name)) used.push(name);
    return `{{${name}}}`;
  });
  if (/\{\{|\}\}/.test(normal.replace(VAR_RE, ''))) throw propError(400, 'a {{ or }} in the message is not closed');
  return { body: normal, used };
}

function render(body, values) {
  return body.replace(VAR_RE, (_m, name) => String(values[name] === undefined || values[name] === null || values[name] === '' ? '-' : values[name]).replace(/[\r\n\t]+/g, ' ').slice(0, 200));
}

// ---- status ----

async function status(owner) {
  const [[t]] = await pool.query("SELECT COUNT(*) AS total, SUM(`meta_status` = 'APPROVED') AS approved, SUM(`meta_status` = 'PENDING') AS pending FROM `whatsapp_custom_template` WHERE `account_id` = ?", [owner]);
  return {
    whatsapp_configured: sender.whatsappConfigured(), meta_ready: meta.ready(), variables: VARIABLES, rates_paise: RATE_PAISE, max_recipients: MAX_RECIPIENTS,
    templates: { total: Number(t.total || 0), approved: Number(t.approved || 0), pending: Number(t.pending || 0) },
  };
}

// ---- templates ----

const templateView = (r) => ({
  public_id: r.public_id, name: r.name, mode: r.mode, category: r.category, language: r.language, body: r.body,
  variables: [...new Set([...r.body.matchAll(VAR_RE)].map((m) => m[1]))],
  meta: r.mode === 'meta' ? { status: r.meta_status, template_name: r.meta_template_name || null, reason: r.meta_reason || null, synced_at: r.meta_synced_at ? iso(r.meta_synced_at) : null } : null,
  created_at: iso(r.created_at), updated_at: iso(r.updated_at),
});

async function findTemplate(owner, publicId, db = pool) {
  const [[r]] = await db.query('SELECT * FROM `whatsapp_custom_template` WHERE `public_id` = ? AND `account_id` = ? LIMIT 1', [pathId(publicId, 'template'), owner]);
  if (!r) throw notFound('template');
  return r;
}

async function listTemplates(owner) {
  const [rows] = await pool.query('SELECT * FROM `whatsapp_custom_template` WHERE `account_id` = ? ORDER BY `id` DESC LIMIT 100', [owner]);
  return { templates: rows.map(templateView) };
}

function templateFields(b, current) {
  const out = {};
  if (b.name !== undefined) out.name = str(b.name, 'name', 2, 80);
  if (b.body !== undefined) out.body = cleanBody(b.body).body;
  if (b.mode !== undefined) { if (!['free_form', 'meta'].includes(b.mode)) throw propError(400, 'mode must be free_form or meta'); out.mode = b.mode; }
  if (b.category !== undefined) { if (!['UTILITY', 'MARKETING'].includes(b.category)) throw propError(400, 'category must be UTILITY or MARKETING'); out.category = b.category; }
  if (b.language !== undefined) { if (typeof b.language !== 'string' || !/^[a-z]{2}(_[A-Z]{2})?$/.test(b.language)) throw propError(400, 'language must look like en or en_US'); out.language = b.language; }
  // A text change after Meta saw the old one makes the Meta copy stale: it must be submitted again.
  if (current && out.body !== undefined && out.body !== current.body && current.meta_status !== 'NONE') {
    out.meta_status = 'NONE'; out.meta_template_name = null; out.meta_template_id = null; out.meta_variables = null; out.meta_reason = null;
  }
  return out;
}

async function createTemplate(owner, body, ctx) {
  const b = objectBody(body, ['name', 'body', 'mode', 'category', 'language']);
  const f = templateFields({ mode: 'free_form', category: 'UTILITY', language: 'en', ...b });
  if (!f.name || !f.body) throw propError(400, 'name and body are required');
  const [[c]] = await pool.query('SELECT COUNT(*) AS c FROM `whatsapp_custom_template` WHERE `account_id` = ?', [owner]);
  if (Number(c.c) >= MAX_TEMPLATES) throw propError(409, `an account can keep ${MAX_TEMPLATES} templates at most`);
  const publicId = newPublicId();
  await pool.query('INSERT INTO `whatsapp_custom_template` (`public_id`, `account_id`, `name`, `mode`, `category`, `language`, `body`) VALUES (?, ?, ?, ?, ?, ?, ?)', [publicId, owner, f.name, f.mode, f.category, f.language, f.body]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_TEMPLATE, entityType: 'whatsapp_template', entityPublicId: publicId, summary: `Saved the WhatsApp template ${audit.quote(f.name)}` });
  return { template: templateView(await findTemplate(owner, publicId)) };
}

async function updateTemplate(owner, publicId, body, ctx) {
  const b = objectBody(body, ['name', 'body', 'mode', 'category', 'language']);
  const cur = await findTemplate(owner, publicId);
  const f = templateFields(b, cur);
  const keys = Object.keys(f);
  if (keys.length > 0) {
    await pool.query(`UPDATE \`whatsapp_custom_template\` SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE \`id\` = ? AND \`account_id\` = ?`, [...keys.map((k) => f[k]), cur.id, owner]);
    await audit.record(ctx, { action: ACTIONS.WHATSAPP_TEMPLATE, entityType: 'whatsapp_template', entityPublicId: cur.public_id, summary: `Changed the WhatsApp template ${audit.quote(cur.name)}` });
  }
  return { template: templateView(await findTemplate(owner, publicId)) };
}

async function deleteTemplate(owner, publicId, ctx) {
  const cur = await findTemplate(owner, publicId);
  await pool.query('DELETE FROM `whatsapp_custom_template` WHERE `id` = ? AND `account_id` = ?', [cur.id, owner]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_TEMPLATE, entityType: 'whatsapp_template', entityPublicId: cur.public_id, summary: `Deleted the WhatsApp template ${audit.quote(cur.name)}` });
  return { deleted: true };
}

// {{tenant_name}} ... become {{1}}, {{2}} ... in order of first use (what Meta wants), and the order is kept to fill them at send time.
function toMetaText(body) {
  const order = [];
  const text = body.replace(VAR_RE, (_m, name) => { if (!order.includes(name)) order.push(name); return `{{${order.indexOf(name) + 1}}}`; });
  return { text, order };
}

async function submitToMeta(owner, publicId, ctx) {
  const t = await findTemplate(owner, publicId); // an unknown template is a 404 before anything else is said about the setup
  if (!meta.ready()) throw propError(409, 'WhatsApp Business Account id and token are not set up on this server yet (Platform, Settings).');
  if (t.mode !== 'meta') throw propError(409, 'switch this template to "Meta template" first');
  if (t.meta_status === 'PENDING' || t.meta_status === 'APPROVED') throw propError(409, `already ${t.meta_status.toLowerCase()} at Meta`);
  const { text, order } = toMetaText(t.body);
  const name = `cu_${t.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'msg'}_${crypto.randomBytes(3).toString('hex')}`;
  const out = await meta.submit({ name, language: t.language, category: t.category, text, examples: order.map((v) => SAMPLE[v]) });
  await pool.query(
    'UPDATE `whatsapp_custom_template` SET `meta_template_name` = ?, `meta_template_id` = ?, `meta_variables` = ?, `meta_status` = ?, `meta_reason` = NULL, `meta_synced_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `account_id` = ?',
    [name, out.id, order.join(','), out.status, t.id, owner]
  );
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_TEMPLATE, entityType: 'whatsapp_template', entityPublicId: t.public_id, summary: `Sent the WhatsApp template ${audit.quote(t.name)} to Meta for approval` });
  return { template: templateView(await findTemplate(owner, publicId)) };
}

async function syncOne(owner, t) {
  if (t.mode !== 'meta' || !t.meta_template_name || t.meta_status === 'NONE') return false;
  const s = await meta.status(t.meta_template_name);
  if (!s) return false;
  await pool.query('UPDATE `whatsapp_custom_template` SET `meta_status` = ?, `meta_reason` = ?, `meta_template_id` = COALESCE(?, `meta_template_id`), `meta_synced_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `account_id` = ?', [s.status, s.status === 'REJECTED' ? s.reason : null, s.id, t.id, owner]);
  return true;
}

async function syncTemplate(owner, publicId) {
  const t = await findTemplate(owner, publicId);
  if (!meta.ready()) throw propError(409, 'WhatsApp Business Account id and token are not set up on this server yet (Platform, Settings).');
  await syncOne(owner, t);
  return { template: templateView(await findTemplate(owner, publicId)) };
}

async function syncAll(owner) {
  if (!meta.ready()) throw propError(409, 'WhatsApp Business Account id and token are not set up on this server yet (Platform, Settings).');
  const [rows] = await pool.query("SELECT * FROM `whatsapp_custom_template` WHERE `account_id` = ? AND `mode` = 'meta' AND `meta_status` = 'PENDING' LIMIT 50", [owner]);
  let updated = 0;
  for (const r of rows) { try { if (await syncOne(owner, r)) updated += 1; } catch (_e) { /* one failing template does not stop the rest */ } }
  return { updated, ...(await listTemplates(owner)) };
}

// ---- audience ----

function cleanAudience(a) {
  const b = objectBody(a, ['type', 'property_id', 'floor_label', 'rooms', 'tenant_id', 'phones']);
  if (!['all', 'property', 'floor', 'rooms', 'overdue', 'tenant', 'phones'].includes(b.type)) throw propError(400, 'audience.type must be all, property, floor, rooms, overdue, tenant or phones');
  const out = { type: b.type };
  if (b.property_id !== undefined && b.property_id !== null) { if (!isUuid(b.property_id)) throw propError(400, 'property_id is invalid'); out.property_id = b.property_id.toLowerCase(); }
  if (['property', 'floor'].includes(b.type) && !out.property_id) throw propError(400, 'choose a property');
  if (b.type === 'floor') out.floor_label = str(b.floor_label, 'floor_label', 1, 60);
  if (b.type === 'rooms') {
    if (!Array.isArray(b.rooms) || b.rooms.length < 1 || b.rooms.length > 40) throw propError(400, 'rooms must list 1 to 40 room names');
    out.rooms = [...new Set(b.rooms.map((r) => str(String(r), 'room', 1, 60)))];
  }
  if (b.type === 'tenant') { if (!isUuid(b.tenant_id)) throw propError(400, 'tenant_id is invalid'); out.tenant_id = b.tenant_id.toLowerCase(); }
  if (b.type === 'phones') {
    if (!Array.isArray(b.phones) || b.phones.length < 1 || b.phones.length > 30) throw propError(400, 'phones must list 1 to 30 numbers');
    out.phones = [...new Set(b.phones.map((p) => { const n = typeof p === 'string' ? normalizePhone(p) : null; if (!n) throw propError(400, 'a phone number is not valid'); return n; }))];
  }
  return out;
}

// One row per person (the first stay of that phone), with what the variables need.
async function recipientsOf(owner, audience) {
  const where = ["ty.owner_account_id = ?", "ty.status = 'active'", "te.status = 'active'"]; const params = [owner];
  if (audience.property_id) { where.push('p.public_id = ?'); params.push(audience.property_id); }
  if (audience.type === 'floor') { where.push('fl.label = ?'); params.push(audience.floor_label); }
  if (audience.type === 'rooms') { where.push('r.name IN (?)'); params.push(audience.rooms); }
  if (audience.type === 'tenant') { where.push('te.public_id = ?'); params.push(audience.tenant_id); }
  if (audience.type === 'phones') { where.push('te.phone IN (?)'); params.push(audience.phones); }
  const [rows] = await pool.query(
    `SELECT te.id AS tenant_id, te.name, te.phone, ty.id AS tenancy_id, p.id AS property_id, p.name AS property_name, r.name AS room_name
       FROM \`tenancy\` ty JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
       JOIN \`property\` p ON p.id = ty.property_id AND p.owner_account_id = ty.owner_account_id
       JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
       JOIN \`floor\` fl ON fl.id = r.floor_id AND fl.owner_account_id = r.owner_account_id
      WHERE ${where.join(' AND ')} ORDER BY ty.id LIMIT ?`,
    [...params, MAX_RECIPIENTS * 3]
  );
  const dues = await dueTotals(owner, rows.map((r) => r.tenancy_id), today());
  const people = new Map();
  for (const r of rows) {
    const d = dues.get(r.tenancy_id) || { overdue_paise: 0, pending_paise: 0 };
    const cur = people.get(r.phone);
    if (cur) { cur.owed += d.overdue_paise + d.pending_paise; cur.overdue += d.overdue_paise; continue; }
    people.set(r.phone, { phone: r.phone, tenantName: r.name, room: r.room_name, property: r.property_name, propertyId: r.property_id, owed: d.overdue_paise + d.pending_paise, overdue: d.overdue_paise });
  }
  let list = [...people.values()];
  if (audience.type === 'overdue') list = list.filter((p) => p.overdue > 0);
  if (audience.type === 'phones') {
    const known = new Set(list.map((p) => p.phone));
    for (const ph of audience.phones) if (!known.has(ph)) list.push({ phone: ph, tenantName: null, room: null, property: null, propertyId: null, owed: 0, overdue: 0 });
  }
  if (list.length > MAX_RECIPIENTS) throw propError(400, `That is more than ${MAX_RECIPIENTS} people. Narrow it to a property, floor or rooms.`);
  return list;
}

const money = (paise) => `Rs ${Math.round(Number(paise) / 100).toLocaleString('en-IN')}`;

async function valuesFor(owner, p, upiCache) {
  let upi = '-';
  if (p.propertyId) {
    if (!upiCache.has(p.propertyId)) { const u = await resolveUpi(owner, p.propertyId).catch(() => null); upiCache.set(p.propertyId, u ? u.vpa : null); }
    upi = upiCache.get(p.propertyId) || '-';
  }
  return { tenant_name: p.tenantName || 'there', room_number: p.room || '-', property_name: p.property || '-', due_amount: p.tenantName ? money(p.owed) : '-', upi_id: upi };
}

// ---- send ----

async function messageOf(owner, b) {
  if ((b.template_id === undefined) === (b.message === undefined)) throw propError(400, 'send either template_id or message');
  if (b.template_id !== undefined) {
    const t = await findTemplate(owner, b.template_id);
    return { template: t, body: t.body, label: t.name };
  }
  return { template: null, body: cleanBody(b.message).body, label: 'Custom message' };
}

// Which way each person can be reached right now. Reads only.
async function plan(owner, msg, people) {
  const metaOk = msg.template && msg.template.mode === 'meta' && msg.template.meta_status === 'APPROVED' && msg.template.meta_template_name;
  const out = [];
  for (const p of people) {
    const open = await require('../tenantapp/ticket.service').inWindow(p.phone);
    out.push({ p, route: open ? 'free' : metaOk ? 'template' : 'none' });
  }
  const free = out.filter((x) => x.route === 'free').length;
  const tpl = out.filter((x) => x.route === 'template').length;
  const none = out.filter((x) => x.route === 'none').length;
  const rate = RATE_PAISE[msg.template ? msg.template.category : 'UTILITY'] || RATE_PAISE.UTILITY;
  return { routes: out, free, tpl, none, estPaise: tpl * rate, rate };
}

function summaryText(total, free, tpl, none, estPaise, category) {
  const bits = [`${free} inside the 24h window`];
  if (tpl > 0) bits.push(`${tpl} via ${category.toLowerCase()} template (~Rs ${(estPaise / 100).toFixed(2)} est.)`);
  if (none > 0) bits.push(`${none} can not be reached yet (outside the window and no approved template)`);
  return `${total} recipient${total === 1 ? '' : 's'}: ${bits.join(' · ')}`;
}

async function preview(owner, body) {
  const b = objectBody(body, ['template_id', 'message', 'audience', 'label']);
  const audience = cleanAudience(b.audience);
  const msg = await messageOf(owner, b);
  const people = await recipientsOf(owner, audience);
  const pl = await plan(owner, msg, people);
  const cache = new Map();
  const first = people[0] ? render(msg.body, await valuesFor(owner, people[0], cache)) : null;
  const category = msg.template ? msg.template.category : 'UTILITY';
  return {
    recipients: people.length, inside_window: pl.free, via_template: pl.tpl, not_reached: pl.none, est_cost_paise: pl.estPaise, category,
    summary: summaryText(people.length, pl.free, pl.tpl, pl.none, pl.estPaise, category),
    sample: first,
    people: pl.routes.slice(0, 50).map((x) => ({ name: x.p.tenantName || 'Number', room: x.p.room, property: x.p.property, phone_last4: digits(x.p.phone).slice(-4), route: x.route })),
    whatsapp_configured: sender.whatsappConfigured(),
  };
}

async function send(owner, body, ctx, req) {
  const b = objectBody(body, ['template_id', 'message', 'audience', 'label']);
  const audience = cleanAudience(b.audience);
  const msg = await messageOf(owner, b);
  if (!sender.whatsappConfigured()) throw propError(409, 'WhatsApp is not switched on for this server yet, so nothing can be sent.');
  const people = await recipientsOf(owner, audience);
  if (people.length === 0) throw propError(409, 'No one matches this audience.');
  const pl = await plan(owner, msg, people);
  const cache = new Map();
  const sendCtx = req || { ownerAccountId: owner };
  const results = []; let sentFree = 0; let sentTpl = 0; let missed = 0;
  const order = msg.template && msg.template.meta_variables ? msg.template.meta_variables.split(',') : [];
  for (const { p, route } of pl.routes) {
    const values = await valuesFor(owner, p, cache);
    let ok = false; let reason = null;
    if (route === 'free') {
      const r = await sender.sendBotText(p.phone, render(msg.body, values), sendCtx);
      ok = Boolean(r && r.sent);
      if (!ok && msg.template && msg.template.mode === 'meta' && msg.template.meta_status === 'APPROVED' && msg.template.meta_template_name) {
        // Meta refused the free message (window closed meanwhile): the approved template is the way to still reach them.
        const t = await sender.sendCustomTemplate(p.phone, { name: msg.template.meta_template_name, lang: msg.template.language, values: order.map((v) => values[v]) }, sendCtx);
        ok = Boolean(t && t.sent);
        if (ok) { sentTpl += 1; results.push({ who: p.tenantName || 'Number', last4: digits(p.phone).slice(-4), mode: 'template', ok: true }); continue; }
      }
      if (ok) sentFree += 1;
      else reason = 'whatsapp_refused';
    } else if (route === 'template') {
      const r = await sender.sendCustomTemplate(p.phone, { name: msg.template.meta_template_name, lang: msg.template.language, values: order.map((v) => values[v]) }, sendCtx);
      ok = Boolean(r && r.sent);
      if (ok) sentTpl += 1; else reason = 'whatsapp_refused';
    } else reason = 'needs_approved_template';
    if (!ok) missed += 1;
    results.push({ who: p.tenantName || 'Number', last4: digits(p.phone).slice(-4), mode: route === 'none' ? 'none' : route, ok, ...(reason ? { reason } : {}) });
  }
  const category = msg.template ? msg.template.category : 'UTILITY';
  const est = sentTpl * (RATE_PAISE[category] || RATE_PAISE.UTILITY);
  const publicId = newPublicId();
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 120) : msg.label;
  await pool.query(
    'INSERT INTO `whatsapp_broadcast_log` (`public_id`, `account_id`, `template_id`, `label`, `body_preview`, `audience_json`, `recipients_total`, `sent_free`, `sent_template`, `not_reached`, `est_cost_paise`, `results_json`, `created_by`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [publicId, owner, msg.template ? msg.template.id : null, label, msg.body.slice(0, 400), JSON.stringify({ ...audience, phones: audience.phones ? audience.phones.map((x) => `…${digits(x).slice(-4)}`) : undefined }), people.length, sentFree, sentTpl, missed, est, JSON.stringify(results), null]
  );
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_BROADCAST, entityType: 'whatsapp_broadcast', entityPublicId: publicId, summary: `Sent a WhatsApp message to ${people.length} ${people.length === 1 ? 'person' : 'people'} (${sentFree} free, ${sentTpl} template, ${missed} not reached)` });
  return { broadcast: { public_id: publicId, recipients: people.length, sent_free: sentFree, sent_template: sentTpl, not_reached: missed, est_cost_paise: est, summary: `${sentFree + sentTpl} of ${people.length} sent${missed ? `, ${missed} not reached` : ''}` } };
}

async function history(owner, query) {
  let limit = 20;
  if (query && query.limit !== undefined) {
    if (!/^\d{1,3}$/.test(String(query.limit)) || Number(query.limit) < 1 || Number(query.limit) > 100) throw propError(400, 'limit must be a whole number from 1 to 100');
    limit = Number(query.limit);
  }
  const [rows] = await pool.query('SELECT * FROM `whatsapp_broadcast_log` WHERE `account_id` = ? ORDER BY `id` DESC LIMIT ?', [owner, limit]);
  return {
    broadcasts: rows.map((r) => ({
      public_id: r.public_id, label: r.label, preview: r.body_preview, audience: parse(r.audience_json), recipients: r.recipients_total, sent_free: r.sent_free, sent_template: r.sent_template,
      not_reached: r.not_reached, est_cost_paise: r.est_cost_paise, results: parse(r.results_json) || [], created_at: iso(r.created_at),
    })),
  };
}

// ---- bot menu items ----

const itemView = (r) => ({
  public_id: r.public_id, kind: r.kind, title: r.title, body: r.body, placement: r.placement, sort_order: r.sort_order, is_active: Boolean(r.is_active),
  property: r.property_public_id ? { public_id: r.property_public_id, name: r.property_name } : null, room: r.room_public_id ? { public_id: r.room_public_id, name: r.room_name } : null,
  scope: r.room_public_id ? 'room' : r.property_public_id ? 'property' : 'account', created_at: iso(r.created_at),
});
const ITEM_SELECT = `SELECT i.*, p.public_id AS property_public_id, p.name AS property_name, r.public_id AS room_public_id, r.name AS room_name
  FROM \`whatsapp_bot_custom_item\` i LEFT JOIN \`property\` p ON p.id = i.property_id LEFT JOIN \`room\` r ON r.id = i.room_id`;

async function findItem(owner, publicId) {
  const [[r]] = await pool.query(`${ITEM_SELECT} WHERE i.public_id = ? AND i.account_id = ? LIMIT 1`, [pathId(publicId, 'item'), owner]);
  if (!r) throw notFound('item');
  return r;
}

async function listItems(owner) {
  const [rows] = await pool.query(`${ITEM_SELECT} WHERE i.account_id = ? ORDER BY i.sort_order, i.id LIMIT 100`, [owner]);
  return { items: rows.map(itemView), kinds: ITEM_KINDS, max_main: MAX_MAIN_ITEMS };
}

async function scopeIds(owner, b) {
  let propertyId = null; let roomId = null;
  if (b.property_id !== undefined && b.property_id !== null) {
    if (!isUuid(b.property_id)) throw propError(400, 'property_id is invalid');
    const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [b.property_id.toLowerCase(), owner]);
    if (!p) throw notFound('property');
    propertyId = p.id;
  }
  if (b.room_id !== undefined && b.room_id !== null) {
    if (!isUuid(b.room_id)) throw propError(400, 'room_id is invalid');
    const [[r]] = await pool.query(
      `SELECT r.id, bd.property_id FROM \`room\` r JOIN \`floor\` fl ON fl.id = r.floor_id AND fl.owner_account_id = r.owner_account_id JOIN \`building\` bd ON bd.id = fl.building_id AND bd.owner_account_id = fl.owner_account_id
        WHERE r.public_id = ? AND r.owner_account_id = ? LIMIT 1`, [b.room_id.toLowerCase(), owner]);
    if (!r) throw notFound('room');
    if (propertyId !== null && propertyId !== r.property_id) throw propError(400, 'that room is not in that property');
    roomId = r.id; if (propertyId === null) propertyId = r.property_id;
  }
  return { propertyId, roomId };
}

async function assertMainRoom(owner, exceptId) {
  const [[c]] = await pool.query("SELECT COUNT(*) AS c FROM `whatsapp_bot_custom_item` WHERE `account_id` = ? AND `placement` = 'main' AND `is_active` = 1 AND `id` <> ?", [owner, exceptId || 0]);
  if (Number(c.c) >= MAX_MAIN_ITEMS) throw propError(409, `At most ${MAX_MAIN_ITEMS} items can sit directly in the main menu. Put this one under "More / House Info".`);
}

async function createItem(owner, body, ctx) {
  const b = objectBody(body, ['kind', 'title', 'body', 'placement', 'property_id', 'room_id', 'sort_order']);
  const kind = b.kind === undefined ? 'custom' : b.kind;
  if (!ITEM_KINDS.includes(kind)) throw propError(400, `kind must be one of: ${ITEM_KINDS.join(', ')}`);
  const placement = b.placement === undefined ? 'more' : b.placement;
  if (!['more', 'main'].includes(placement)) throw propError(400, 'placement must be more or main');
  const title = str(b.title, 'title', 2, 24); const text = str(b.body, 'body', 1, 1000);
  const order = b.sort_order === undefined ? 0 : b.sort_order;
  if (!Number.isInteger(order) || order < -1000 || order > 1000) throw propError(400, 'sort_order must be a whole number');
  const [[c]] = await pool.query('SELECT COUNT(*) AS c FROM `whatsapp_bot_custom_item` WHERE `account_id` = ?', [owner]);
  if (Number(c.c) >= MAX_ITEMS) throw propError(409, `an account can keep ${MAX_ITEMS} items at most`);
  if (placement === 'main') await assertMainRoom(owner, 0);
  const { propertyId, roomId } = await scopeIds(owner, b);
  const publicId = newPublicId();
  await pool.query('INSERT INTO `whatsapp_bot_custom_item` (`public_id`, `account_id`, `property_id`, `room_id`, `kind`, `title`, `body`, `placement`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [publicId, owner, propertyId, roomId, kind, title, text, placement, order]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_BOT_ITEM, entityType: 'whatsapp_bot_item', entityPublicId: publicId, summary: `Added the bot menu item ${audit.quote(title)}` });
  return { item: itemView(await findItem(owner, publicId)) };
}

async function updateItem(owner, publicId, body, ctx) {
  const b = objectBody(body, ['kind', 'title', 'body', 'placement', 'property_id', 'room_id', 'sort_order', 'is_active']);
  const cur = await findItem(owner, publicId);
  const sets = {};
  if (b.kind !== undefined) { if (!ITEM_KINDS.includes(b.kind)) throw propError(400, `kind must be one of: ${ITEM_KINDS.join(', ')}`); sets.kind = b.kind; }
  if (b.title !== undefined) sets.title = str(b.title, 'title', 2, 24);
  if (b.body !== undefined) sets.body = str(b.body, 'body', 1, 1000);
  if (b.placement !== undefined) { if (!['more', 'main'].includes(b.placement)) throw propError(400, 'placement must be more or main'); sets.placement = b.placement; }
  if (b.sort_order !== undefined) { if (!Number.isInteger(b.sort_order) || b.sort_order < -1000 || b.sort_order > 1000) throw propError(400, 'sort_order must be a whole number'); sets.sort_order = b.sort_order; }
  if (b.is_active !== undefined) { if (typeof b.is_active !== 'boolean') throw propError(400, 'is_active must be true or false'); sets.is_active = b.is_active ? 1 : 0; }
  if (b.property_id !== undefined || b.room_id !== undefined) {
    const { propertyId, roomId } = await scopeIds(owner, { property_id: b.property_id, room_id: b.room_id });
    sets.property_id = propertyId; sets.room_id = roomId;
  }
  const willBeMain = (sets.placement || cur.placement) === 'main' && (sets.is_active === undefined ? Boolean(cur.is_active) : Boolean(sets.is_active));
  if (willBeMain) await assertMainRoom(owner, cur.id);
  const keys = Object.keys(sets);
  if (keys.length > 0) {
    await pool.query(`UPDATE \`whatsapp_bot_custom_item\` SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE \`id\` = ? AND \`account_id\` = ?`, [...keys.map((k) => sets[k]), cur.id, owner]);
    await audit.record(ctx, { action: ACTIONS.WHATSAPP_BOT_ITEM, entityType: 'whatsapp_bot_item', entityPublicId: cur.public_id, summary: `Changed the bot menu item ${audit.quote(cur.title)}` });
  }
  return { item: itemView(await findItem(owner, publicId)) };
}

async function deleteItem(owner, publicId, ctx) {
  const cur = await findItem(owner, publicId);
  await pool.query('DELETE FROM `whatsapp_bot_custom_item` WHERE `id` = ? AND `account_id` = ?', [cur.id, owner]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_BOT_ITEM, entityType: 'whatsapp_bot_item', entityPublicId: cur.public_id, summary: `Removed the bot menu item ${audit.quote(cur.title)}` });
  return { deleted: true };
}

// What the tenant bot reads (not an HTTP route): the active items that apply to one stay (whole account, that property, or that room).
async function itemsForTenant(owner, propertyId, roomId) {
  const [rows] = await pool.query(
    'SELECT `public_id`, `title`, `body`, `placement` FROM `whatsapp_bot_custom_item` WHERE `account_id` = ? AND `is_active` = 1 AND (`property_id` IS NULL OR `property_id` = ?) AND (`room_id` IS NULL OR `room_id` = ?) ORDER BY `sort_order`, `id` LIMIT 40',
    [owner, propertyId, roomId]
  );
  return rows;
}

async function itemForTenant(owner, propertyId, roomId, publicId) {
  if (!isUuid(publicId)) return null;
  const [[r]] = await pool.query(
    'SELECT `public_id`, `title`, `body` FROM `whatsapp_bot_custom_item` WHERE `public_id` = ? AND `account_id` = ? AND `is_active` = 1 AND (`property_id` IS NULL OR `property_id` = ?) AND (`room_id` IS NULL OR `room_id` = ?) LIMIT 1',
    [publicId.toLowerCase(), owner, propertyId, roomId]
  );
  return r || null;
}

// ---- the two system templates (platform wide, not per host) ----
// crawlup_residency_portal_v2 (quick reply, no credentials) and crawlup_rent_due_v1 (never touched). One click registers them with Meta (UTILITY, en) and saves their names into the runtime settings so the
// senders use them. Safe to press again: a template Meta already has is only re-read (status), never submitted twice.
// Meta requires a URL button's {{1}} to be the LAST thing in the URL, so the button URL is ".../pay/{{1}}" and the value sent is "<token>?intent=1".
const SYSTEM_TEMPLATES = Object.freeze([
  {
    name: 'crawlup_residency_portal_v2', setting: 'WHATSAPP_INVITE_TEMPLATE_NAME',
    text: 'Hello {{1}}, your residency record for {{2}} has been registered by your property host. Tap below to receive your resident portal link and sign-in details.',
    examples: ['Asha', 'Pooja Sree Mansion - Flat 201'],
    buttons: () => [{ type: 'QUICK_REPLY', text: 'Get Login Details' }],
  },
  {
    name: 'crawlup_pay_request_v2', setting: 'WHATSAPP_PAY_REQUEST_TEMPLATE_NAME',
    text: 'Hi {{1}}, hope you are doing well. {{2}} Your rent of Rs. {{3}} for {{4}} ({{5}}) is pending. Tap below and we will share the payment details right here.',
    examples: ['Asha', 'Just a friendly reminder that your rent is due tomorrow.', '5,000', 'Room 302', 'Sree Mansion'],
    buttons: () => [{ type: 'QUICK_REPLY', text: 'Please Pay' }],
  },
  {
    name: 'crawlup_rent_due_v1', setting: 'WHATSAPP_RENT_DUE_TEMPLATE_NAME',
    text: 'Hello {{1}}, a gentle reminder that rent/dues of Rs. {{2}} for {{3}} ({{4}}) is pending. Tap below to pay securely via UPI.',
    examples: ['Asha', '5,000', 'Room 302', 'Sree Mansion'],
    buttons: () => { const o = require('../../utils/appUrls').tenantOrigin(); return [{ type: 'URL', text: 'Pay Dues', url: `${o}/pay/{{1}}`, example: [`${o}/pay/abc123token?intent=1`] }]; },
  },
]);

async function syncSystemTemplates(ctx) {
  if (!meta.ready()) throw propError(409, 'WhatsApp is not set up on this server (access token and WABA id are missing in Platform > Settings)');
  const runtime = require('../../config/runtimeSettings');
  const lang = require('../../config/env').WHATSAPP.templateLang || 'en';
  const results = [];
  const toSave = {};
  // The rejected first invite is dropped from Meta (best effort, a failure never stops the sync).
  try { if (await meta.status('crawlup_tenant_invite_v1')) await meta.remove('crawlup_tenant_invite_v1'); } catch (_e) { /* ignored */ }
  for (const t of SYSTEM_TEMPLATES) {
    try {
      let existing = await meta.status(t.name);
      let created = false;
      if (!existing) {
        const made = await meta.submit({ name: t.name, language: lang, category: 'UTILITY', text: t.text, examples: t.examples, buttons: t.buttons() });
        existing = { id: made.id, status: made.status, reason: null };
        created = true;
      }
      // A rejected template is not usable: keep the sender on its fallback and say why.
      if (existing.status !== 'REJECTED') toSave[t.setting] = t.name;
      results.push({ name: t.name, status: existing.status, existed: !created, reason: existing.reason || null });
    } catch (err) {
      results.push({ name: t.name, status: 'ERROR', existed: false, error: err && err.publicMessage ? err.publicMessage : 'Could not reach Meta' });
    }
  }
  if (Object.keys(toSave).length > 0) await runtime.save(toSave, null);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_TEMPLATE, entityType: 'whatsapp_template', entityPublicId: null, summary: `Synced the CrawlUP system WhatsApp templates (${results.map((r) => `${r.name}: ${r.status}`).join(', ')})` });
  return { results };
}

module.exports = {
  syncSystemTemplates, SYSTEM_TEMPLATES, VARIABLES, status, listTemplates, createTemplate, updateTemplate, deleteTemplate, submitToMeta, syncTemplate, syncAll,
  preview, send, history, listItems, createItem, updateItem, deleteItem, itemsForTenant, itemForTenant, render, cleanBody,
};
