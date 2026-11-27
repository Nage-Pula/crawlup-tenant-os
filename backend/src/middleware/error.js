'use strict';

const { IS_DEV } = require('../config/env');

function notFound(req, res) {
  res.status(404).json({ error: 'not found' });
}

function clientMessage(err, status) {
  if (err.type === 'entity.parse.failed') return 'invalid json';
  if (err.type === 'entity.too.large') return 'payload too large';
  if (status === 404) return 'not found';
  return 'bad request';
}

function logServerError(req, status, err) {
  if (IS_DEV) {
    console.error(err);
    return;
  }
  // Error messages and SQL text can contain phone numbers or hashes, so only the name, code and frames are logged.
  const frames = String(err && err.stack ? err.stack : '').split('\n').slice(1, 6).map((l) => l.trim()).join(' | ');
  const path = req.originalUrl.split('?')[0];
  console.error(`error ${req.method} ${path} status=${status} name=${err && err.name} code=${err && err.code} ${frames}`);
}

// MySQL reports a failed CHECK as 3819 (ER_CHECK_CONSTRAINT_VIOLATED), MariaDB as 4025 (ER_CONSTRAINT_FAILED). Both are the same 400.
function isCheckViolation(err) {
  return Boolean(err) && (err.errno === 3819 || err.errno === 4025
    || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED' || err.code === 'ER_CONSTRAINT_FAILED');
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  // A CHECK constraint refused the row. The service validates the same rules first, so this is only a safety net.
  if (isCheckViolation(err)) {
    return res.status(400).json({ error: 'invalid value' });
  }

  const raw = err && (err.status || err.statusCode);
  const status = Number.isInteger(raw) && raw >= 400 && raw <= 599 ? raw : 500;

  if (status < 500) {
    return res.status(status).json({ error: clientMessage(err, status) });
  }

  logServerError(req, status, err);
  res.locals.errInfo = { name: err && err.name, code: err && err.code, frames: String(err && err.stack ? err.stack : '').split('\n').slice(1, 4).map((l) => l.trim()) };
  return res.status(status).json({ error: 'internal error' });
}

module.exports = { notFound, errorHandler, isCheckViolation };
