'use strict';

// Platform > Message templates: the platform admin writes, edits, submits to Meta, checks and activates the WhatsApp templates of every hook
// (hooks.js). Editing an approved template never touches it: it makes a NEW version (a new template name on Meta) and the admin activates it once it is
// approved, so sending never stops. The registry (registry.js) is what the senders read.

const pool = require('../../db/pool');
const config = require('../../config/env');
const meta = require('../whatsapp_hub/metaTemplates');
const { propError } = require('../properties/errors');
const { newPublicId, isUuid } = require('../../utils/ids');
const hooks = require('./hooks');
const registry = require('./registry');

const MAX_BODY = 1024;
const MAX_BUTTON = 25;
const LANG = /^[a-z]{2}(_[A-Z]{2})?$/;
const CATEGORIES = ['UTILITY', 'MARKETING'];
const NAME_RE = /^[a-z0-9_]{1,200}$/;

const runtime = () => require('../../config/runtimeSettings');
const iso = (d) => (d ? new Date(d).toISOString() : null);
const hookOrThrow = (key) => { const h = hooks.hook(key); if (!h) throw propError(400, `unknown hook: ${String(key).slice(0, 40)}`); return h; };

// ---- wording rules ----

// The chips used in a body, in order of first use. An unknown chip is a 400 (a typo is caught here, not in a tenant's chat).
function chipsOf(h, body) {
  const used = [];
  const known = new Set(h.variables.map((x) => x.key));
  String(body).replace(hooks.CHIP, (_m, name) => {
    if (!known.has(name)) throw propError(400, `{{${name.slice(0, 30)}}} is not a variable of this template. Use: ${h.variables.map((x) => `{{${x.key}}}`).join(', ')}`);
    if (!used.includes(name)) used.push(name);
    return '';
  });
  if (/\{\{|\}\}/.test(String(body).replace(hooks.CHIP, ''))) throw propError(400, 'a {{ or }} in the text is not closed');
  return used;
}

function checkBody(h, raw) {
  if (typeof raw !== 'string') throw propError(400, 'body is required');
  const body = raw.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().replace(hooks.CHIP, (_m, n) => `{{${n}}}`);
  if (body.length < 1 || body.length > MAX_BODY) throw propError(400, `the text must be 1 to ${MAX_BODY} characters`);
  const used = chipsOf(h, body);
  // Meta rules that otherwise come back as a rejection: no variable at the very start or end, no two variables side by side.
  if (/^\{\{[a-z0-9_]+\}\}/.test(body)) throw propError(400, 'the text cannot start with a variable (Meta rejects it). Put a word before it, for example "Hi {{tenant_name}}".');
  if (/\{\{[a-z0-9_]+\}\}$/.test(body)) throw propError(400, 'the text cannot end with a variable (Meta rejects it). Add a few words after it.');
  if (/\{\{[a-z0-9_]+\}\}\{\{[a-z0-9_]+\}\}/.test(body)) throw propError(400, 'two variables cannot sit side by side. Put a word or a comma between them.');
  if (h.buttons && body.length < 1) throw propError(400, 'the text is empty');
  return { body, used };
}

function buttonFor(h, text) {
  if (!h.buttons) return null;
  const label = typeof text === 'string' && text.trim() ? text.trim() : h.buttons.defaultText;
  if (label.length < 1 || label.length > MAX_BUTTON) throw propError(400, `the button text must be 1 to ${MAX_BUTTON} characters`);
  return label;
}

// ---- reading ----

const versionView = (r) => (r ? {
  public_id: r.public_id, version_no: Number(r.version_no), body: r.body, variables: String(r.variables || '').split(',').filter(Boolean), button_text: r.button_text || null,
  language: r.language, meta_category: r.meta_category, meta_name: r.meta_name || null, meta_status: r.meta_status, meta_reason: r.meta_reason || null,
  synced_at: iso(r.synced_at), created_at: iso(r.created_at),
} : null);

async function loadTemplates() {
  const [templates] = await pool.query('SELECT * FROM `message_template` ORDER BY `id`');
  const [versions] = await pool.query('SELECT * FROM `message_template_version` ORDER BY `template_id`, `version_no` DESC');
  const byTemplate = new Map();
  for (const v of versions) { if (!byTemplate.has(v.template_id)) byTemplate.set(v.template_id, []); byTemplate.get(v.template_id).push(v); }
  return templates.map((t) => ({ t, versions: byTemplate.get(t.id) || [] }));
}

function templateView({ t, versions }) {
  const h = hooks.hook(t.hook_key);
  const active = versions.find((v) => v.id === t.active_version_id) || null;
  const latest = versions[0] || null;
  // A draft is the newest version that was never sent to Meta (or never made live, for a free text hook) and is not the live one.
  const draft = latest && latest.meta_status === 'NONE' && !(active && latest.id === active.id) ? latest : null;
  const view = {
    public_id: t.public_id, hook_key: t.hook_key, label: t.label, is_live: Boolean(t.is_live), kind: h ? h.kind : 'meta', locked: Boolean(h && h.locked),
    active: versionView(active), draft: versionView(draft), latest: versionView(latest), versions: versions.map(versionView),
    seeded_unsent: Boolean(active && active.meta_status === 'NONE' && h && h.kind === 'meta' && !h.locked),
  };
  return view;
}

// ---- seeding: one template per hook from today's wording and the name the old setting already holds ----

async function ensureSeeded() {
  const [have] = await pool.query('SELECT DISTINCT `hook_key` FROM `message_template`');
  const seen = new Set(have.map((r) => r.hook_key));
  for (const h of hooks.HOOKS) {
    if (seen.has(h.key)) continue;
    const name = String(runtime().get(h.legacy) || '').trim() || h.defaultName || null;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [t] = await conn.query('INSERT INTO `message_template` (`public_id`, `hook_key`, `label`, `is_live`) VALUES (?, ?, ?, 1)', [newPublicId(), h.key, h.label]);
      const [v] = await conn.query(
        'INSERT INTO `message_template_version` (`public_id`, `template_id`, `version_no`, `body`, `variables`, `button_text`, `language`, `meta_category`, `meta_name`, `meta_status`) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)',
        [newPublicId(), t.insertId, h.defaultBody, chipsOf(h, h.defaultBody).join(','), h.buttons ? h.buttons.defaultText : null, config.WHATSAPP.templateLang || 'en', h.category || 'UTILITY', name, 'NONE']
      );
      await conn.query('UPDATE `message_template` SET `active_version_id` = ? WHERE `id` = ?', [v.insertId, t.insertId]);
      await conn.commit();
    } catch (err) { await conn.rollback(); throw err; } finally { conn.release(); }
  }
}

async function list() {
  await ensureSeeded();
  const all = (await loadTemplates()).map(templateView);
  return {
    meta_ready: meta.ready(),
    groups: hooks.GROUPS.map((g) => ({ ...g, templates: all.filter((t) => { const h = hooks.hook(t.hook_key); return h && h.group === g.key; }) })),
    hooks: hooks.HOOKS.map(hooks.describe),
  };
}

async function findTemplate(templateId) {
  if (!isUuid(templateId)) throw propError(404, 'template not found');
  const [[t]] = await pool.query('SELECT * FROM `message_template` WHERE `public_id` = ? LIMIT 1', [String(templateId).toLowerCase()]);
  if (!t) throw propError(404, 'template not found');
  const [versions] = await pool.query('SELECT * FROM `message_template_version` WHERE `template_id` = ? ORDER BY `version_no` DESC', [t.id]);
  return { t, versions, h: hooks.hook(t.hook_key) };
}
function versionOf(found, versionId) {
  const v = isUuid(versionId) ? found.versions.find((x) => x.public_id === String(versionId).toLowerCase()) : null;
  if (!v) throw propError(404, 'version not found');
  return v;
}

async function get(templateId) {
  const f = await findTemplate(templateId);
  return { template: templateView({ t: f.t, versions: f.versions }) };
}

// ---- writing ----

async function create(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['hook_key', 'label'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  const h = hookOrThrow(body.hook_key);
  if (h.locked) throw propError(400, 'this template is fixed by Meta, only its status can be read');
  const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 120) : `${h.label} (new)`;
  await ensureSeeded();
  const conn = await pool.getConnection();
  let templateId; const publicId = newPublicId();
  try {
    await conn.beginTransaction();
    const [t] = await conn.query('INSERT INTO `message_template` (`public_id`, `hook_key`, `label`, `is_live`) VALUES (?, ?, ?, 0)', [publicId, h.key, label]);
    templateId = t.insertId;
    await conn.query(
      'INSERT INTO `message_template_version` (`public_id`, `template_id`, `version_no`, `body`, `variables`, `button_text`, `language`, `meta_category`, `meta_status`) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)',
      [newPublicId(), templateId, h.defaultBody, chipsOf(h, h.defaultBody).join(','), h.buttons ? h.buttons.defaultText : null, config.WHATSAPP.templateLang || 'en', h.category || 'UTILITY', 'NONE']
    );
    await conn.commit();
  } catch (err) { await conn.rollback(); throw err; } finally { conn.release(); }
  return get(publicId);
}

async function rename(templateId, body) {
  const f = await findTemplate(templateId);
  if (!body || typeof body !== 'object' || typeof body.label !== 'string' || !body.label.trim() || Object.keys(body).some((k) => k !== 'label')) throw propError(400, 'label is required');
  await pool.query('UPDATE `message_template` SET `label` = ? WHERE `id` = ?', [body.label.trim().slice(0, 120), f.t.id]);
  return get(templateId);
}

// Saves the wording. An unsent draft is updated in place; otherwise a new version is made from the newest one, so an approved or live template is never changed.
async function saveDraft(templateId, body) {
  const f = await findTemplate(templateId);
  const h = f.h;
  if (!h) throw propError(409, 'this hook no longer exists');
  if (h.locked) throw propError(400, 'this template is fixed by Meta, only its status can be read');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['body', 'button_text', 'language', 'meta_category'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  const latest = f.versions[0];
  const text = checkBody(h, body.body !== undefined ? body.body : latest.body);
  const button = buttonFor(h, body.button_text !== undefined ? body.button_text : latest.button_text);
  const language = body.language !== undefined ? body.language : latest.language;
  if (typeof language !== 'string' || !LANG.test(language)) throw propError(400, 'language must look like en or en_US');
  const category = body.meta_category !== undefined ? body.meta_category : latest.meta_category;
  if (!CATEGORIES.includes(category)) throw propError(400, `meta_category must be ${CATEGORIES.join(' or ')}`);
  const live = f.t.active_version_id === latest.id;
  const inPlace = latest.meta_status === 'NONE' && !(h.kind === 'text' && live);
  if (inPlace) {
    await pool.query('UPDATE `message_template_version` SET `body` = ?, `variables` = ?, `button_text` = ?, `language` = ?, `meta_category` = ? WHERE `id` = ?', [text.body, text.used.join(','), button, language, category, latest.id]);
  } else {
    await pool.query(
      'INSERT INTO `message_template_version` (`public_id`, `template_id`, `version_no`, `body`, `variables`, `button_text`, `language`, `meta_category`, `meta_status`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [newPublicId(), f.t.id, Number(latest.version_no) + 1, text.body, text.used.join(','), button, language, category, 'NONE']
    );
  }
  return get(templateId);
}

// Meta name of a version: unique per template and version, lower case letters, digits and underscores.
const metaNameFor = (f, v) => `${f.t.hook_key}_${f.t.public_id.replace(/-/g, '').slice(0, 6)}_v${v.version_no}`.toLowerCase();

function positionalText(h, v) {
  const order = String(v.variables || '').split(',').filter(Boolean);
  const text = String(v.body).replace(hooks.CHIP, (_m, name) => `{{${order.indexOf(name) + 1}}}`);
  const examples = order.map((k) => (h.variables.find((x) => x.key === k) || {}).sample || 'sample');
  return { text, examples };
}

async function submit(templateId, versionId) {
  if (!meta.ready()) throw propError(409, 'WhatsApp is not set up on this server (access token and WABA id are missing in Platform > Settings)');
  const f = await findTemplate(templateId);
  const v = versionOf(f, versionId);
  const h = f.h;
  if (!h || h.kind !== 'meta') throw propError(400, 'this template needs no approval from Meta');
  if (h.locked) throw propError(400, 'this template is fixed by Meta, only its status can be read');
  if (v.meta_status !== 'NONE') throw propError(409, `this version is already ${v.meta_status.toLowerCase()} on Meta. Edit the text to make a new version.`);
  const checked = checkBody(h, v.body);
  const name = v.meta_name && NAME_RE.test(v.meta_name) ? v.meta_name : metaNameFor(f, v);
  const { text, examples } = positionalText(h, { ...v, variables: checked.used.join(',') });
  let buttons = null;
  if (h.buttons) {
    buttons = [h.buttons.type === 'URL'
      ? { type: 'URL', text: v.button_text || h.buttons.defaultText, url: h.buttons.url(), example: h.buttons.example() }
      : { type: 'QUICK_REPLY', text: v.button_text || h.buttons.defaultText }];
  }
  const existing = await meta.status(name);
  let id; let status; let reason = null;
  if (existing) { id = existing.id; status = existing.status; reason = existing.reason; } // already on Meta (an older sync): read it instead of submitting twice
  else { const made = await meta.submit({ name, language: v.language, category: v.meta_category, text, examples, buttons }); id = made.id; status = made.status; }
  await pool.query('UPDATE `message_template_version` SET `meta_name` = ?, `meta_status` = ?, `meta_template_id` = ?, `meta_reason` = ?, `variables` = ?, `synced_at` = UTC_TIMESTAMP() WHERE `id` = ?', [name, status, id || null, reason, checked.used.join(','), v.id]);
  return get(templateId);
}

async function syncOne(v) {
  if (!v.meta_name) return false;
  const r = await meta.status(v.meta_name);
  if (!r) return false;
  await pool.query('UPDATE `message_template_version` SET `meta_status` = ?, `meta_reason` = ?, `meta_template_id` = COALESCE(?, `meta_template_id`), `synced_at` = UTC_TIMESTAMP() WHERE `id` = ?', [r.status, r.status === 'REJECTED' ? r.reason : null, r.id || null, v.id]);
  return true;
}

async function sync(templateId, versionId) {
  if (!meta.ready()) throw propError(409, 'WhatsApp is not set up on this server (access token and WABA id are missing in Platform > Settings)');
  const f = await findTemplate(templateId);
  const v = versionOf(f, versionId);
  if (!v.meta_name) throw propError(409, 'this version was not sent to Meta yet');
  await syncOne(v);
  await registry.invalidate();
  return get(templateId);
}

// Reads the status of every version that is on Meta or may be (pending ones, and each template's first version whose name already exists there).
async function syncAll() {
  if (!meta.ready()) throw propError(409, 'WhatsApp is not set up on this server (access token and WABA id are missing in Platform > Settings)');
  await ensureSeeded();
  const [rows] = await pool.query("SELECT * FROM `message_template_version` WHERE `meta_name` IS NOT NULL AND `meta_status` IN ('NONE','PENDING') ORDER BY `id` LIMIT 200");
  let checked = 0; let found = 0; let failed = 0;
  for (const v of rows) {
    checked += 1;
    try { if (await syncOne(v)) found += 1; } catch (_e) { failed += 1; }
  }
  await registry.invalidate();
  return { checked, found, failed };
}

async function activate(templateId, versionId) {
  const f = await findTemplate(templateId);
  const v = versionOf(f, versionId);
  const h = f.h;
  if (!h) throw propError(409, 'this hook no longer exists');
  if (h.kind === 'meta' && v.meta_status !== 'APPROVED') throw propError(409, 'only a version Meta has approved can be made live. Submit it and check its status first.');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('UPDATE `message_template` SET `is_live` = 0 WHERE `hook_key` = ? AND `id` <> ?', [f.t.hook_key, f.t.id]);
    await conn.query('UPDATE `message_template` SET `is_live` = 1, `active_version_id` = ? WHERE `id` = ?', [v.id, f.t.id]);
    await conn.commit();
  } catch (err) { await conn.rollback(); throw err; } finally { conn.release(); }
  await registry.invalidate();
  return get(templateId);
}

async function removeVersion(templateId, versionId) {
  const f = await findTemplate(templateId);
  const v = versionOf(f, versionId);
  if (f.t.active_version_id === v.id) throw propError(409, 'this version is live. Make another version live first.');
  if (f.versions.length <= 1) throw propError(409, 'a template keeps at least one version. Delete the whole template instead.');
  if (v.meta_name && v.meta_status !== 'NONE' && meta.ready()) { try { await meta.remove(v.meta_name); } catch (_e) { /* best effort: it may be gone already */ } }
  await pool.query('DELETE FROM `message_template_version` WHERE `id` = ?', [v.id]);
  return get(templateId);
}

async function removeTemplate(templateId) {
  const f = await findTemplate(templateId);
  if (f.t.is_live) throw propError(409, 'this template is live. Make another template of the same use live first.');
  if (meta.ready()) for (const v of f.versions) if (v.meta_name && v.meta_status !== 'NONE') { try { await meta.remove(v.meta_name); } catch (_e) { /* best effort */ } }
  await pool.query('DELETE FROM `message_template` WHERE `id` = ?', [f.t.id]);
  await registry.invalidate();
  return { deleted: true };
}

module.exports = { list, get, create, rename, saveDraft, submit, sync, syncAll, activate, removeVersion, removeTemplate, ensureSeeded, checkBody, positionalText };
