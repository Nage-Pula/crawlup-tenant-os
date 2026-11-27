'use strict';

const { AUTH_CACHE_TTL_SECONDS } = require('../config/env');

// Remembers, per user and account (by their PUBLIC ids), that the user was active a moment ago, together with the internal ids
// the rest of the code works with. Only positive results are kept, so a deactivated user is refused as soon as the entry expires
// (at most 60 seconds). The cache lives inside one process. Another process re-checks the database on its own schedule.
const MAX_ENTRIES = 5000;
const entries = new Map();

function keyOf(userPublicId, accountPublicId) {
  return `${userPublicId}:${accountPublicId}`;
}

function get(userPublicId, accountPublicId) {
  const key = keyOf(userPublicId, accountPublicId);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    entries.delete(key);
    return null;
  }
  return entry.value;
}

function sweep() {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key);
  }
  if (entries.size >= MAX_ENTRIES) entries.clear();
}

function set(userPublicId, accountPublicId, value) {
  if (AUTH_CACHE_TTL_SECONDS <= 0) return;
  if (entries.size >= MAX_ENTRIES) sweep();
  entries.set(keyOf(userPublicId, accountPublicId), { value, expiresAt: Date.now() + AUTH_CACHE_TTL_SECONDS * 1000 });
}

function invalidateUser(userPublicId) {
  const prefix = `${userPublicId}:`;
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}

function clear() {
  entries.clear();
}

module.exports = { get, set, invalidateUser, clear };
