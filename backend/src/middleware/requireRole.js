'use strict';

function requireRole(...allowed) {
  return function roleGuard(req, res, next) {
    if (!req.context || !allowed.includes(req.context.role)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    return next();
  };
}

module.exports = { requireRole };
