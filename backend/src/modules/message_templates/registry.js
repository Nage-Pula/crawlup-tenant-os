'use strict';

// What the senders ask at send time: "which Meta template does this hook use, in which language, and in what order do the values go?".
// The answer is the live template of the hook (Platform > Message templates) when its active version is APPROVED on Meta; otherwise the old runtime setting
// (WHATSAPP_*_TEMPLATE_NAME, then .env, then the default), with the variables in the order the code always sent them. So nothing changes until a template
// is approved and activated, and a hook with no template at all behaves exactly as before.
// A synchronous in-memory cache that refreshes every 30 seconds and at once after any change (the same shape as config/runtimeSettings.js).
// This file must not require config/env (env.js reads template names through here).

const hooks = require('./hooks');

const REFRESH_MS = 30 * 1000;
let live = new Map();     // hook_key -> { name, lang, order[], status, body }
let loadedAt = 0;
let loading = null;

const runtime = () => require('../../config/runtimeSettings');

async function load() {
  if (loading) return loading;
  loading = (async () => {
    const pool = require('../../db/pool');
    const [rows] = await pool.query(
      `SELECT t.\`hook_key\`, v.\`meta_name\`, v.\`language\`, v.\`variables\`, v.\`meta_status\`, v.\`body\`
         FROM \`message_template\` t JOIN \`message_template_version\` v ON v.\`id\` = t.\`active_version_id\`
        WHERE t.\`is_live\` = 1`
    );
    const next = new Map();
    for (const r of rows) {
      next.set(r.hook_key, { name: r.meta_name || '', lang: r.language || null, order: String(r.variables || '').split(',').filter(Boolean), status: r.meta_status, body: r.body });
    }
    live = next; loadedAt = Date.now();
  })().catch(() => { loadedAt = Date.now(); }).finally(() => { loading = null; });
  return loading;
}

// Refreshes only after a first load (server boot, or any change made on the platform page). It never opens the database by itself on the first call, so a
// script or a unit test that only builds a payload does not keep a pool open.
function fresh() {
  if (loadedAt && !loading && Date.now() - loadedAt > REFRESH_MS) load();
}

// { name, lang, order } for a hook. name is '' when nothing is configured (the sender then skips with no_template).
function pick(hookKey) {
  fresh();
  const h = hooks.hook(hookKey);
  if (!h) throw new Error(`unknown message hook ${hookKey}`);
  const l = live.get(hookKey);
  if (l && l.name && l.status === 'APPROVED') return { name: l.name, lang: l.lang, order: l.order.length > 0 || h.variables.length === 0 ? l.order : h.variables.map((x) => x.key), source: 'template' };
  return { name: String(runtime().get(h.legacy) || '').trim(), lang: null, order: h.variables.map((x) => x.key), source: 'setting' };
}

const nameFor = (hookKey) => pick(hookKey).name;

// Named values in the order of the live template (or the hook default): [value, value, ...].
const positional = (hookKey, named) => pick(hookKey).order.map((k) => (named && named[k] !== undefined ? named[k] : ''));

async function invalidate() { loadedAt = 0; await load(); }
function resetForTests() { live = new Map(); loadedAt = 0; loading = null; }

module.exports = { pick, nameFor, positional, load, invalidate, resetForTests };
