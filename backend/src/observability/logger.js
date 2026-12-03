'use strict';

// Forwards the signal the app already logs to Sentry Logs (additional to system_event_log, never instead of it).
// Everything passes through beforeSendLog (scrub.js) before it leaves. Does nothing when Sentry or logs are off, and never throws.
const { Sentry, logsEnabled } = require('./sentry');

const LEVEL = { info: 'info', warn: 'warn', error: 'error', critical: 'fatal' };
const SKIP_PATH = /^\/(health|api\/v1\/public\/runtime-config)(\/|$)/;

function send(level, message, attrs) {
  try {
    if (!logsEnabled()) return;
    const clean = {};
    for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null && v !== '') clean[k] = v;
    Sentry.logger[LEVEL[level] || 'info'](String(message).slice(0, 500), clean);
  } catch (_e) { /* logging must never break a request */ }
}

// Called by logSystemEvent with the row it is writing.
function forwardSystemEvent(e) {
  send(e.level, e.message || e.code, {
    source: e.source, event_code: e.code, route: e.route, method: e.method, status_code: e.status,
    duration_ms: e.durationMs, request_id: e.requestId,
    // The scope, as public ids: filter Sentry Logs by subscription_id the same way the platform log viewer does.
    subscription_id: e.subscriptionId, user_id: e.userId, tenant_id: e.tenantId, property_id: e.propertyId,
  });
}

// One start line and one finish line per API request. The route is the pattern (/tenants/:id), never the raw URL, so no ids or queries.
function requestLog(req, res, next) {
  if (!logsEnabled() || !req.originalUrl.startsWith('/api') || SKIP_PATH.test(req.originalUrl.split('?')[0])) return next();
  const started = Date.now();
  send('info', 'request start', { method: req.method, route: req.baseUrl || req.path, request_id: req.id });
  res.on('finish', () => {
    const status = res.statusCode;
    const route = req.route ? `${req.baseUrl}${req.route.path}` : req.baseUrl || req.path;
    send(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'request finish', {
      method: req.method, route, status_code: status, duration_ms: Date.now() - started, request_id: req.id,
      subscription_id: req.context && req.context.ownerAccountPublicId, user_id: req.context && req.context.userPublicId,
    });
  });
  next();
}

module.exports = { forwardSystemEvent, requestLog, send };
