import * as Sentry from '@sentry/react';

// A refused or failed API call is not a JS exception, so Sentry would never see it. The API client calls reportApiFailure on every non 2xx
// answer. 5xx: an error event (shows in Issues). 4xx: a warning log (shows in Logs, never floods Issues).
// Never sent: the token, the body, the query string, a full id. The route is a template (/properties/:id/structure), the x-request-id ties the
// event to the server log line.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const NUMBER = /\/\d+(?=\/|$)/g;

export function routeTemplate(path) {
  return String(path || '').split('?')[0].split('#')[0].replace(UUID, ':id').replace(NUMBER, '/:id').slice(0, 120);
}

// hadToken: the call carried a login. A 401 without one is the normal not signed in answer, so it stays out. 429 is a rate limit: noise.
export function shouldReport(status, hadToken) {
  if (!Number.isInteger(status) || status < 400) return false;
  if (status === 429) return false;
  if (status === 401 && !hadToken) return false;
  return true;
}

export function reportApiFailure({ method, path, status, requestId, hadToken }) {
  try {
    if (!shouldReport(status, hadToken)) return;
    const route = routeTemplate(path);
    const m = String(method || 'GET').toUpperCase();
    const attrs = { method: m, route, status, ...(requestId ? { request_id: String(requestId).slice(0, 64) } : {}) };
    if (status >= 500) {
      Sentry.withScope((scope) => {
        scope.setLevel('error');
        scope.setTags({ api_method: m, api_route: route, api_status: String(status) });
        scope.setContext('api', attrs);
        scope.setFingerprint(['api-failure', m, route, String(status)]);
        Sentry.captureMessage(`API ${status} ${m} ${route}`);
      });
    } else if (Sentry.logger && typeof Sentry.logger.warn === 'function') {
      Sentry.logger.warn(`API ${status} ${m} ${route}`, attrs);
    }
  } catch { /* reporting must never break a call */ }
}
