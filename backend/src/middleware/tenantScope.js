'use strict';

function tenantScope(req, res, next) {
  if (!req.context || !req.context.ownerAccountId) {
    return res.status(401).json({ error: 'missing account scope' });
  }
  return next();
}

module.exports = { tenantScope };
