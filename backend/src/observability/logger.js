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

// Coarse browser and device from the User-Agent, never the raw string: "Chrome / Android", "Safari / iOS" ...
function clientOf(ua) {
  const s = String(ua || '');
  if (!s) return 'unknown';
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /okhttp|axios|node|curl|python/i.test(s) ? 'script' : 'other';
  const os = /Android/.test(s) ? 'Android' : /iPhone|iPad|iOS/.test(s) ? 'iOS' : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : 'other';
  return `${browser} / ${os}`;
}

// One finish line per API request (the start line carried nothing the finish line does not, so it is gone). The message reads like an access log,
// "POST /api/v1/auth/forgot-password/start 429 in 14ms", and a failed request also carries the error the API answered with and its code.
// The route is the pattern (/tenants/:id), never the raw URL, so no ids or queries; the body and headers are never read except the answer's error text.
function requestLog(req, res, next) {
  if (!logsEnabled() || !req.originalUrl.startsWith('/api') || SKIP_PATH.test(req.originalUrl.split('?')[0])) return next();
  const started = Date.now();
  let errorText; let errorCode;
  const json = res.json.bind(res);
  res.json = (body) => {
    try { if (res.statusCode >= 400 && body && typeof body === 'object') { errorText = typeof body.error === 'string' ? body.error.slice(0, 200) : undefined; errorCode = typeof body.code === 'string' ? body.code.slice(0, 60) : undefined; } } catch (_e) { /* ignored */ }
    return json(body);
  };
  res.on('finish', () => {
    const status = res.statusCode;
    const ms = Date.now() - started;
    const route = req.route ? `${req.baseUrl}${req.route.path}` : req.baseUrl || req.path;
    const ctx = req.context || {};
    send(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', `${req.method} ${route} ${status} in ${ms}ms`, {
      method: req.method, route, status_code: status, duration_ms: ms, request_id: req.id,
      outcome: status >= 500 ? 'server_error' : status === 429 ? 'rate_limited' : status === 401 || status === 403 ? 'denied' : status >= 400 ? 'client_error' : 'ok',
      slow: ms >= 1000 ? true : undefined,
      error: errorText, error_code: errorCode,
      role: ctx.role, audience: req.body && typeof req.body === 'object' && (req.body.audience === 'tenant' || req.body.audience === 'owner') ? req.body.audience : undefined,
      client: clientOf(req.headers['user-agent']),
      origin: req.headers.origin ? String(req.headers.origin).replace(/^https?:\/\//, '').slice(0, 80) : undefined,
      response_bytes: Number(res.getHeader('content-length')) || undefined,
      subscription_id: ctx.ownerAccountPublicId, user_id: ctx.userPublicId,
    });
  });
  next();
}

module.exports = { forwardSystemEvent, requestLog, send };
