'use strict';

const bcrypt = require('bcryptjs');

async function hashValue(value, cost = 10) {
  return bcrypt.hash(value, cost);
}

async function compareValue(value, hash) {
  return bcrypt.compare(value, hash);
}

module.exports = { hashValue, compareValue };
