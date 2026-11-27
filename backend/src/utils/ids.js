'use strict';

const { randomUUID } = require('crypto');

// The shape of every public id: 8-4-4-4-12 hex digits. New ids are random (v4). Rows made earlier by the seed files carry fixed ids
// that are valid UUIDs but not v4 (00000000-0000-0000-0000-0000000000b1), and ids are never re-keyed, so the check is on the shape.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function newPublicId() {
  return randomUUID();
}

function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

module.exports = { newPublicId, isUuid, UUID_PATTERN };
