'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const svc = require('./onboarding.service');

// Host side: the owner builds and reads the forms. Mounted at /api/v1.
const host = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];

function fail(res, next, err) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
  return next(err);
}
const wrap = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req, contextFromRequest(req))); } catch (err) { return fail(res, next, err); }
};

host.get('/onboarding-forms/catalog',                 ownerOnly, wrap((req) => {
  const t = ['pg', 'hostel', 'residential'].includes(req.query.property_type) ? req.query.property_type : 'pg';
  return { ...svc.catalogFor(t), defaults: svc.defaultConfig() };
}));
host.get('/onboarding-forms',                         ownerOnly, wrap((req) => svc.list(req.context.ownerAccountId, req.query)));
host.post('/onboarding-forms',                        ownerOnly, wrap((req, ctx) => svc.create(req.context.ownerAccountId, req.body, ctx), 201));
host.get('/onboarding-forms/:formId',                 ownerOnly, wrap((req) => svc.get(req.context.ownerAccountId, req.params.formId)));
host.patch('/onboarding-forms/:formId',               ownerOnly, wrap((req, ctx) => svc.update(req.context.ownerAccountId, req.params.formId, req.body, ctx)));
host.delete('/onboarding-forms/:formId',              ownerOnly, wrap((req, ctx) => svc.remove(req.context.ownerAccountId, req.params.formId, ctx)));
host.get('/onboarding-forms/:formId/submissions',     ownerOnly, wrap((req) => svc.listSubmissions(req.context.ownerAccountId, req.params.formId)));
// How one tenant came in (form, reference, the stay they asked for). Read on the /tenants review.
host.get('/tenants/:tenantId/onboarding',             [requireAuth, requireRole('owner', 'staff')], wrap((req) => svc.reviewByTenantPublicId(req.context.ownerAccountId, req.params.tenantId)));

host.post('/tenants/:tenantId/onboarding/confirm-unit', [requireAuth, requireRole('owner', 'staff')], wrap((req, ctx) => svc.confirmSharedUnit(req.context.ownerAccountId, req.params.tenantId, ctx)));

// Public side: no login, no cookies, never cached or indexed. The same 404 for an unknown, switched off or badly shaped link.
function limiter(limit, windowMs, keyOf) {
  return rateLimit({ windowMs, limit, standardHeaders: false, legacyHeaders: false, validate: false, keyGenerator: keyOf, handler: (req, res) => res.status(429).json({ error: 'too many requests, please try again later' }) });
}

function createJoinRouter(limits = {}) {
  const l = { viewMax: 600, submitMax: 100, windowMs: 60 * 60 * 1000, ...limits };
  const router = express.Router();
  router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' }); next(); });
  const ip = (req) => req.ip || 'unknown';
  const view = limiter(l.viewMax, l.windowMs, (req) => `join-view:${ip(req)}`);
  const send = limiter(l.submitMax, l.windowMs, (req) => `join-send:${ip(req)}`);
  router.get('/join/:slug', view, async (req, res, next) => {
    try { const out = await svc.publicForm(req.params.slug); return out ? res.json(out) : res.status(404).json({ error: 'not found' }); } catch (err) { return fail(res, next, err); }
  });
  router.post('/join/:slug', send, async (req, res, next) => {
    try {
      const out = await svc.submit(req.params.slug, req.body, { ip: req.ip ? String(req.ip).slice(0, 45) : null, userAgent: (req.get('user-agent') || '').slice(0, 255) || null, requestId: req.id || null });
      return out ? res.status(201).json(out) : res.status(404).json({ error: 'not found' });
    } catch (err) { return fail(res, next, err); }
  });
  return router;
}

module.exports = { host, createJoinRouter };
