'use strict';

// Platform > Message templates: hooks, seeding, wording rules, versions, Meta submit and status (Meta is never called: global fetch is replaced),
// activation, and the senders using the live approved template (name, language, variable order). Platform admin only.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, clock } = require('./helpers/world');
const kit = require('./helpers/authkit');
const registry = require('../src/modules/message_templates/registry');
const hooks = require('../src/modules/message_templates/hooks');
const sender = require('../src/modules/auth/whatsapp.sender');
const runtime = require('../src/config/runtimeSettings');

const saved = {};
let wire = [];
let metaCalls = [];
let remote = new Map();   // template name -> { status, reason }
let token;

const as = (t) => ({
  get: (p) => f.http().get(`${API}${p}`).set(f.auth(t)),
  put: (p, b) => f.http().put(`${API}${p}`).set(f.auth(t)).send(b),
  post: (p, b) => f.http().post(`${API}${p}`).set(f.auth(t)).send(b || {}),
  patch: (p, b) => f.http().patch(`${API}${p}`).set(f.auth(t)).send(b),
  del: (p) => f.http().delete(`${API}${p}`).set(f.auth(t)),
});
const api = () => as(token);
const BASE = '/platform/message-templates';

async function clean() {
  await f.fx.query('DELETE FROM `message_template`');
  await f.fx.query("DELETE FROM `system_runtime_setting` WHERE `setting_key` LIKE 'WHATSAPP_%TEMPLATE_NAME'");
  runtime.resetForTests(); registry.resetForTests();
}

before(async () => {
  clock('2026-04-12');
  saved.fetch = global.fetch;
  for (const k of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID']) saved[k] = process.env[k];
  process.env.WHATSAPP_ACCESS_TOKEN = 'x'; process.env.WHATSAPP_PHONE_NUMBER_ID = '1'; process.env.WHATSAPP_WABA_ID = '999';
  await clean();
  global.fetch = async (url, init) => {
    if (String(url).includes('/message_templates')) {
      const u = new URL(String(url));
      if (init.method === 'POST') {
        const body = JSON.parse(init.body); metaCalls.push({ method: 'POST', body });
        remote.set(body.name, { status: 'PENDING', reason: 'NONE' });
        return { ok: true, status: 200, json: async () => ({ id: `id-${body.name}`, status: 'PENDING' }) };
      }
      const name = u.searchParams.get('name');
      if (init.method === 'DELETE') { metaCalls.push({ method: 'DELETE', name }); remote.delete(name); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
      metaCalls.push({ method: 'GET', name });
      const r = remote.get(name);
      return { ok: true, status: 200, json: async () => ({ data: r ? [{ name, status: r.status, id: `id-${name}`, rejected_reason: r.reason }] : [] }) };
    }
    wire.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  token = (await kit.adminToken('mt')).token;
});
after(async () => {
  clock(null);
  global.fetch = saved.fetch;
  for (const k of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  await clean();
  await kit.cleanAdmins();
  await f.closeAll();
});

const find = (list, hook) => list.groups.flatMap((g) => g.templates).find((t) => t.hook_key === hook && t.is_live);

describe('platform message templates: reading', () => {
  it('lists every hook category wise, seeded once from today\'s wording, for a platform admin only', async () => {
    assert.equal((await f.http().get(`${API}${BASE}`)).status, 401);
    const r = await api().get(BASE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.groups.map((g) => g.key), ['signin', 'rent', 'utilities', 'alerts', 'statements']);
    assert.equal(r.body.hooks.length, hooks.HOOKS.length);
    const pay = find(r.body, 'pay_request');
    assert.equal(pay.active.meta_status, 'NONE');
    assert.equal(pay.active.meta_name, 'crawlup_pay_request_v2');
    assert.equal(pay.active.button_text, 'Please Pay');
    assert.deepEqual(pay.active.variables, ['tenant_name', 'lead', 'amount', 'unit', 'property']);
    assert.ok(pay.seeded_unsent);
    const again = await api().get(BASE);
    assert.equal(again.body.groups.flatMap((g) => g.templates).length, hooks.HOOKS.length, 'seeding does not repeat');
    assert.ok(find(r.body, 'otp').locked);
  });
});

describe('platform message templates: wording rules', () => {
  let tpl;
  before(async () => { tpl = find((await api().get(BASE)).body, 'pay_request'); });
  const draft = (b) => api().put(`${BASE}/${tpl.public_id}/draft`, b);

  it('refuses a variable the hook does not have, one at the start or end, two side by side, a bad button or language', async () => {
    assert.equal((await draft({ body: 'Hi {{teant_name}}, rent is due' })).status, 400);
    assert.equal((await draft({ body: '{{tenant_name}} your rent is due' })).status, 400, 'starts with a variable');
    assert.equal((await draft({ body: 'Your rent is due {{amount}}' })).status, 400, 'ends with a variable');
    assert.equal((await draft({ body: 'Hi {{tenant_name}}{{amount}} due now' })).status, 400, 'side by side');
    assert.equal((await draft({ body: 'Hi {{tenant_name}}, {{unclosed due now' })).status, 400);
    assert.equal((await draft({ body: 'x'.repeat(1100) })).status, 400);
    assert.equal((await draft({ body: 'Hi {{tenant_name}}, rent due', button_text: 'x'.repeat(30) })).status, 400);
    assert.equal((await draft({ body: 'Hi {{tenant_name}}, rent due', language: 'english' })).status, 400);
    assert.equal((await draft({ shoe: 1 })).status, 400);
    assert.equal((await api().put(`${BASE}/${find((await api().get(BASE)).body, 'otp').public_id}/draft`, { body: 'Hi {{code}} there' })).status, 400, 'a Meta authentication template is not editable');
  });
});

describe('platform message templates: draft, submit, sync, activate, and the senders', () => {
  let tpl; let v1; let v2; let v3;
  const url = (...p) => [BASE, tpl.public_id, ...p].join('/');
  const reload = async () => (await api().get(`${BASE}/${tpl.public_id}`)).body.template;
  const sendPayRequest = async () => {
    wire = [];
    await sender.sendPayRequestTemplate('+919000000001', { tenantName: 'Asha', lead: 'Rent is due.', amountFormatted: '5,000.00', unitLabel: 'Room 1', propertyName: 'Sree', payload: 'payreq:x:1' }, { ownerAccountId: 1 });
    return wire[0];
  };
  before(async () => { tpl = find((await api().get(BASE)).body, 'pay_request'); v1 = tpl.active; });

  it('submit sends positional text, examples and the button to Meta once, with the name already in use', async () => {
    metaCalls = [];
    const r = await api().put(url('draft'), { body: 'Hi {{tenant_name}}, hope you are well. {{lead}} Rent of Rs. {{amount}} for {{unit}} ({{property}}) is pending. Tap below for the payment details.' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.template.active.version_no, 1, 'a live version never sent to Meta is edited in place');
    const sub = await api().post(url('versions', v1.public_id, 'submit'));
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    const post = metaCalls.find((c) => c.method === 'POST').body;
    assert.equal(post.name, 'crawlup_pay_request_v2');
    assert.equal(post.category, 'UTILITY');
    assert.match(post.components[0].text, /^Hi \{\{1\}\}, hope you are well\. \{\{2\}\} Rent of Rs\. \{\{3\}\} for \{\{4\}\} \(\{\{5\}\}\)/);
    assert.equal(post.components[0].example.body_text[0].length, 5);
    assert.deepEqual(post.components[1].buttons, [{ type: 'QUICK_REPLY', text: 'Please Pay' }]);
    assert.equal(sub.body.template.active.meta_status, 'PENDING');
    assert.equal((await api().post(url('versions', v1.public_id, 'submit'))).status, 409, 'not twice');
    assert.equal((await api().post(url('versions', v1.public_id, 'activate'))).status, 409, 'a pending version cannot be made live');
  });

  it('sync reads approval; until approved the sender keeps the old setting and its order, once approved it follows the template', async () => {
    process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME = 'old_setting_name';
    runtime.resetForTests(); await registry.invalidate();
    let m = await sendPayRequest();
    assert.equal(m.template.name, 'old_setting_name');
    remote.set('crawlup_pay_request_v2', { status: 'APPROVED', reason: 'NONE' });
    const s1 = await api().post(url('versions', v1.public_id, 'sync'));
    assert.equal(s1.body.template.active.meta_status, 'APPROVED');
    m = await sendPayRequest();
    assert.equal(m.template.name, 'crawlup_pay_request_v2', 'the live approved template wins over the old setting');
    assert.deepEqual(m.template.components[0].parameters.map((p) => p.text), ['Asha', 'Rent is due.', '5,000.00', 'Room 1', 'Sree']);
    assert.equal(m.template.components.find((c) => c.sub_type === 'quick_reply').parameters[0].payload, 'payreq:x:1');
    delete process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME;
  });

  it('editing an approved template makes a new version; a rejection shows its reason; the live one keeps sending meanwhile', async () => {
    const e = await api().put(url('draft'), { body: 'Hello {{tenant_name}}, {{lead}} Please clear Rs. {{amount}} for {{unit}} at {{property}}. Tap below to get the details.', language: 'en' });
    assert.equal(e.status, 200, JSON.stringify(e.body));
    assert.equal(e.body.template.draft.version_no, 2);
    assert.equal(e.body.template.active.version_no, 1, 'the live version is untouched');
    v2 = e.body.template.draft;
    assert.equal((await api().post(url('versions', v2.public_id, 'submit'))).status, 200);
    const post = metaCalls.filter((c) => c.method === 'POST').pop().body;
    assert.match(post.name, /^pay_request_[0-9a-f]{6}_v2$/);
    remote.set(post.name, { status: 'REJECTED', reason: 'INVALID_FORMAT' });
    const rej = await api().post(url('versions', v2.public_id, 'sync'));
    assert.equal(rej.body.template.versions.find((v) => v.version_no === 2).meta_status, 'REJECTED');
    assert.equal(rej.body.template.versions.find((v) => v.version_no === 2).meta_reason, 'INVALID_FORMAT');
    assert.equal((await sendPayRequest()).template.name, 'crawlup_pay_request_v2', 'the old approved version still sends');
    assert.equal((await api().post(url('versions', v2.public_id, 'activate'))).status, 409);
  });

  it('a new version after the rejection, approved and activated, changes the name and the variable order the sender uses', async () => {
    const e = await api().put(url('draft'), { body: 'Hello {{lead}} {{tenant_name}}, please clear Rs. {{amount}} for {{unit}} at {{property}}. Tap below to get the details.' });
    assert.equal(e.status, 200, JSON.stringify(e.body));
    assert.equal(e.body.template.draft.version_no, 3);
    v3 = e.body.template.draft;
    await api().post(url('versions', v3.public_id, 'submit'));
    const name = (await reload()).versions.find((v) => v.version_no === 3).meta_name;
    remote.set(name, { status: 'APPROVED', reason: 'NONE' });
    await api().post(url('versions', v3.public_id, 'sync'));
    const act = await api().post(url('versions', v3.public_id, 'activate'));
    assert.equal(act.status, 200, JSON.stringify(act.body));
    assert.equal(act.body.template.active.version_no, 3);
    const m = await sendPayRequest();
    assert.equal(m.template.name, name);
    assert.deepEqual(m.template.components[0].parameters.map((p) => p.text), ['Rent is due.', 'Asha', '5,000.00', 'Room 1', 'Sree'], 'values follow the order of the chips in the new wording');
  });

  it('a rejected or old version can be discarded (Meta is told), the live one cannot, and a second template of the hook takes over when activated', async () => {
    metaCalls = [];
    assert.equal((await api().del(url('versions', v3.public_id))).status, 409, 'the live version stays');
    assert.equal((await api().del(url('versions', v2.public_id))).status, 200);
    assert.ok(metaCalls.some((c) => c.method === 'DELETE'), 'the rejected template is removed from Meta');
    const made = await api().post(BASE, { hook_key: 'pay_request', label: 'Pay request, formal' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const t2 = made.body.template;
    assert.equal(t2.is_live, false);
    assert.equal(t2.draft.version_no, 1);
    assert.equal((await api().del(`${BASE}/${tpl.public_id}`)).status, 409, 'a live template cannot be deleted');
    await api().put(`${BASE}/${t2.public_id}/draft`, { body: 'Dear {{tenant_name}}, {{lead}} Your dues are Rs. {{amount}} for {{unit}} ({{property}}). Tap below to see how to pay.' });
    const v = (await api().get(`${BASE}/${t2.public_id}`)).body.template.latest;
    await api().post(`${BASE}/${t2.public_id}/versions/${v.public_id}/submit`);
    const name2 = (await api().get(`${BASE}/${t2.public_id}`)).body.template.latest.meta_name;
    remote.set(name2, { status: 'APPROVED', reason: 'NONE' });
    await api().post(`${BASE}/${t2.public_id}/versions/${v.public_id}/sync`);
    assert.equal((await api().post(`${BASE}/${t2.public_id}/versions/${v.public_id}/activate`)).status, 200);
    assert.equal((await sendPayRequest()).template.name, name2);
    const list = (await api().get(BASE)).body;
    assert.equal(list.groups.flatMap((g) => g.templates).filter((t) => t.hook_key === 'pay_request' && t.is_live).length, 1, 'one live template per hook');
    assert.equal((await api().del(`${BASE}/${tpl.public_id}`)).status, 200, 'now the first one can go');
    assert.equal((await api().get(`${BASE}/${tpl.public_id}`)).status, 404);
  });

  it('sync-all reads every pending or unsent version, and the audit holds ids and facts, never wording', async () => {
    const r = await api().post(`${BASE}/sync-all`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.checked >= 0);
    const [rows] = await f.fx.query("SELECT `action`, `meta` FROM `platform_audit` WHERE `action` LIKE 'template%' OR `action` = 'templates.viewed'");
    assert.ok(rows.length >= 5);
    const text = JSON.stringify(rows);
    assert.ok(!text.includes('Dear') && !text.includes('please clear'), 'no wording in the audit');
  });

  it('with no template of a hook the old setting still decides, and unknown hooks and ids are refused', async () => {
    await clean();
    await registry.invalidate();
    process.env.WHATSAPP_TICKET_TEMPLATE_NAME = 'ticket_old';
    assert.equal(registry.pick('ticket_alert').name, 'ticket_old');
    assert.deepEqual(registry.positional('ticket_alert', { message: 'hello' }), ['hello']);
    delete process.env.WHATSAPP_TICKET_TEMPLATE_NAME;
    assert.equal(registry.pick('ticket_alert').name, '');
    assert.equal((await api().post(BASE, { hook_key: 'nope' })).status, 400);
    assert.equal((await api().post(BASE, { hook_key: 'otp' })).status, 400, 'otp is fixed by Meta');
    assert.equal((await api().get(`${BASE}/not-a-uuid`)).status, 404);
  });
});
