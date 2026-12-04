'use strict';

const { createRouter } = require('../../http/router');
const auth = require('./platform.auth');
const svc = require('./platform.service');
const session = require('./session');
const pool = require('../../db/pool');
const pa = require('./audit');

// The platform surface (Brick PA1). Mounted at /api/v1/platform behind the PLATFORM_ADMIN_ENABLED flag and the optional IP allowlist.
const router = createRouter();
router.use(auth.gate);

function handle(fn, status = 200) {
  return async (req, res, next) => {
    try { return res.status(status).json(await fn(req)); } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
      return next(err);
    }
  };
}

router.post('/auth/login', handle((req) => auth.login(req.body, req)));
router.post('/auth/forgot-password', handle((req) => auth.forgotReset(req.body, req)));
router.get('/auth/me', auth.requirePlatformAdmin, handle((req) => ({ admin: { public_id: req.admin.public_id, name: req.admin.name }, act_as_enabled: session.actAsEnabled() })));
router.get('/accounts', auth.requirePlatformAdmin, handle((req) => svc.listAccounts(req.admin, req.query)));
router.post('/accounts', auth.requirePlatformAdmin, handle((req) => svc.createAccount(req.admin, req.body), 201));
router.get('/accounts/:accountId', auth.requirePlatformAdmin, handle((req) => svc.getAccount(req.admin, req.params.accountId)));
router.patch('/accounts/:accountId', auth.requirePlatformAdmin, handle((req) => svc.updateAccount(req.admin, req.params.accountId, req.body)));
router.delete('/accounts/:accountId', auth.requirePlatformAdmin, handle((req) => require('./accountPurge.service').deleteAccount(req.admin, req.params.accountId, req.body)));
router.get('/accounts/:accountId/delete-preview', auth.requirePlatformAdmin, handle((req) => require('./accountPurge.service').preview(req.params.accountId)));
// Record inspector and granular delete inside ANY subscription (never the whole account). A reason of 5 to 200 characters is required and every
// delete is written to platform_audit as platform.record_deleted. Same transactional services as the host app, so ledgers stay balanced.
const purge = require('../purge/purge.service');
router.get('/accounts/:accountId/records', auth.requirePlatformAdmin, handle((req) => purge.listRecords(req.admin, req.params.accountId, req.query)));
const platformDel = (path, op, param) => router.delete(path, auth.requirePlatformAdmin, handle((req) => purge.platformDelete(req.admin, req.params.accountId, op, req.params[param], req.body)));
platformDel('/accounts/:accountId/properties/:propertyId', 'property', 'propertyId');
platformDel('/accounts/:accountId/units/:unitId', 'room', 'unitId');
platformDel('/accounts/:accountId/beds/:bedId', 'bed', 'bedId');
platformDel('/accounts/:accountId/tenants/:tenantId', 'tenant', 'tenantId');
platformDel('/accounts/:accountId/payments/:paymentId', 'payment', 'paymentId');
platformDel('/accounts/:accountId/bills/:billId', 'bill', 'billId');
platformDel('/accounts/:accountId/tickets/:ticketId', 'ticket', 'ticketId');
router.get('/logs', auth.requirePlatformAdmin, handle((req) => require('./platformLogs.service').listLogs(req.admin, req.query)));
router.post('/accounts/:accountId/impersonate', auth.requirePlatformAdmin, handle((req) => svc.startImpersonation(req.admin, req.params.accountId, req.body), 201));
router.get('/audit', auth.requirePlatformAdmin, handle((req) => svc.listAudit(req.admin, req.query)));
router.get('/leads', auth.requirePlatformAdmin, handle((req) => svc.listLeads(req.admin, req.query)));
router.get('/registrations', auth.requirePlatformAdmin, handle((req) => svc.listRegistrations(req.admin, req.query)));
router.get('/users', auth.requirePlatformAdmin, handle((req) => svc.listUsers(req.admin, req.query)));
router.patch('/users/:userId', auth.requirePlatformAdmin, handle((req) => svc.updateUser(req.admin, req.params.userId, req.body)));
router.delete('/users/:userId', auth.requirePlatformAdmin, handle((req) => require('./accountPurge.service').deleteOwnerUser(req.admin, req.params.userId, req.body)));
router.post('/users/:userId/reset-authenticator', auth.requirePlatformAdmin, handle((req) => svc.resetAuthenticator(req.admin, req.params.userId, req.body), 201));
router.get('/analytics/founder-px', auth.requirePlatformAdmin, handle(async (req) => { await pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS.STATS_VIEWED, meta: { view: 'founder_px' } }); return require('../analytics/founder.service').founderPx(req.query); }));

// Runtime settings vault (Platform > Settings). Values are never written to the audit log, only key names.
const runtime = require('../../config/runtimeSettings');
const { TESTS } = require('../runtime_settings/connectionTests');
const { propError } = require('../properties/errors');
router.get('/runtime-settings', auth.requirePlatformAdmin, handle(async (req) => { await pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS.SETTINGS_VIEWED }); return runtime.list(); }));
router.put('/runtime-settings', auth.requirePlatformAdmin, handle(async (req) => {
  const r = await runtime.save(req.body && req.body.settings, req.admin.id);
  await pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS.SETTINGS_UPDATED, meta: { keys: r.saved } });
  return r;
}));
router.get('/runtime-settings/:key/reveal', auth.requirePlatformAdmin, handle(async (req) => {
  const r = runtime.reveal(req.params.key);
  await pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS.SETTINGS_REVEALED, meta: { key: r.key } });
  return r;
}));
router.post('/runtime-settings/test', auth.requirePlatformAdmin, handle(async (req) => {
  const target = req.body && req.body.target;
  if (typeof target !== 'string' || !Object.prototype.hasOwnProperty.call(TESTS, target)) throw propError(400, 'target must be whatsapp, slack, smtp or sentry');
  const r = await TESTS[target]();
  await pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS.SETTINGS_TESTED, meta: { target, ok: r.ok } });
  return r;
}));
// Message templates (Platform > Message templates): write, submit, check and activate the WhatsApp templates of every hook. Wording is not secret; the audit holds ids only.
const mt = require('../message_templates/messageTemplates.service');
const tplAudit = (req, action, meta) => pa.recordSoft(null, { adminId: req.admin.id, action: pa.ACTIONS[action], meta });
router.get('/message-templates', auth.requirePlatformAdmin, handle(async (req) => { await tplAudit(req, 'TEMPLATES_VIEWED'); return mt.list(); }));
router.post('/message-templates', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.create(req.body); await tplAudit(req, 'TEMPLATE_CREATED', { template: r.template.public_id, hook: r.template.hook_key }); return r; }, 201));
router.post('/message-templates/sync-all', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.syncAll(); await tplAudit(req, 'TEMPLATE_SYNCED', { all: true, checked: r.checked, found: r.found }); return r; }));
router.get('/message-templates/:templateId', auth.requirePlatformAdmin, handle((req) => mt.get(req.params.templateId)));
router.patch('/message-templates/:templateId', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.rename(req.params.templateId, req.body); await tplAudit(req, 'TEMPLATE_UPDATED', { template: req.params.templateId, renamed: true }); return r; }));
router.delete('/message-templates/:templateId', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.removeTemplate(req.params.templateId); await tplAudit(req, 'TEMPLATE_DELETED', { template: req.params.templateId }); return r; }));
router.put('/message-templates/:templateId/draft', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.saveDraft(req.params.templateId, req.body); await tplAudit(req, 'TEMPLATE_UPDATED', { template: req.params.templateId, hook: r.template.hook_key }); return r; }));
router.post('/message-templates/:templateId/versions/:versionId/submit', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.submit(req.params.templateId, req.params.versionId); await tplAudit(req, 'TEMPLATE_SUBMITTED', { template: req.params.templateId, hook: r.template.hook_key }); return r; }));
router.post('/message-templates/:templateId/versions/:versionId/sync', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.sync(req.params.templateId, req.params.versionId); await tplAudit(req, 'TEMPLATE_SYNCED', { template: req.params.templateId }); return r; }));
router.post('/message-templates/:templateId/versions/:versionId/activate', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.activate(req.params.templateId, req.params.versionId); await tplAudit(req, 'TEMPLATE_ACTIVATED', { template: req.params.templateId, hook: r.template.hook_key }); return r; }));
router.delete('/message-templates/:templateId/versions/:versionId', auth.requirePlatformAdmin, handle(async (req) => { const r = await mt.removeVersion(req.params.templateId, req.params.versionId); await tplAudit(req, 'TEMPLATE_DELETED', { template: req.params.templateId, version: req.params.versionId }); return r; }));
router.get('/stats', auth.requirePlatformAdmin, handle((req) => svc.stats(req.admin)));

// Ends a session. Accepts the support token itself (the Exit button) or a platform token with the session id.
async function endPrincipal(req, res, next) {
  const token = auth.bearer(req);
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  let payload;
  try { payload = session.verify(token); } catch (_e) { return res.status(401).json({ error: 'unauthorized' }); }
  if (payload.imp) {
    const open = await session.loadSession(payload.imp, payload.apub, payload.sub);
    if (!open) return res.status(401).json({ error: 'unauthorized' });
    req.principal = { sessionId: String(payload.imp).toLowerCase() };
    return next();
  }
  return auth.requirePlatformAdmin(req, res, (err) => { if (err) return next(err); req.principal = { admin: req.admin }; return next(); });
}
router.post('/impersonation/end', endPrincipal, handle((req) => svc.endImpersonation(req.principal, req.body)));
void pool;

module.exports = router;
