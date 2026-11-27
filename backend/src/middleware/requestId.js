'use strict';

const { randomUUID } = require('crypto');

// Accepts an incoming x-request-id only when it is a UUID (the audit column holds 36 characters), otherwise makes one.
// The id is on req.id and is returned in the X-Request-Id response header.
const { UUID_PATTERN: UUID } = require('../utils/ids');

function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  const id = incoming && UUID.test(incoming) ? incoming.toLowerCase() : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}

module.exports = { requestId, UUID };
