'use strict';

const { logSystemEvent } = require('./systemLog.service');

const sourceOf = (url) => (/\/auth(\/|$)/.test(url) ? 'auth' : /\/ocr(\/|$)/.test(url) ? 'ocr' : /\/imports(\/|$)/.test(url) ? 'import' : 'api');

// Logs every API answer of 400 or more once the response is sent. 5xx always (owner may be unknown); 4xx only when the caller is a
// known account, so scanners and anonymous 401s do not fill the table. A route that logged a more specific event sets res.locals.sysLogged.
function systemLogMiddleware(req, res, next) {
  const started = Date.now();
  res.on('finish', () => {
    const status = res.statusCode;
    if (status < 400 || res.locals.sysLogged || !req.originalUrl.startsWith('/api')) return;
    const known = Boolean(req.context && req.context.ownerAccountId);
    if (status < 500 && !known) return;
    const info = res.locals.errInfo;
    logSystemEvent(req, {
      level: status >= 500 ? 'error' : 'warn', source: sourceOf(req.originalUrl), code: `http.${status}`, status,
      message: status >= 500 ? 'The server could not complete the request' : `The request was refused with ${status}`,
      durationMs: Date.now() - started, metadata: info ? { error: info } : undefined,
    });
  });
  next();
}

module.exports = { systemLogMiddleware };
