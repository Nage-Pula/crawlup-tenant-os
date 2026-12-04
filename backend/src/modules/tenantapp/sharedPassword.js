'use strict';

// The starting password of a tenant app login: the first 4 letters (a-z) of the tenant's name in lowercase, then the last 4 digits of the mobile.
// Names with fewer than 4 letters are padded on the right with "x". Examples: "Prasannatha" + 9876503436 = "pras3436", "Sai" + 9000012987 = "saix2987".
// It is deterministic on purpose (the host can read it out, and "Login Link" can include it without storing it), so it is only a STARTING password:
// the tenant is made to choose their own at first sign in (tenant.app_password_shared stays 1 until they do). Only its bcrypt hash is stored.

function namePart(name) {
  const letters = String(name || '').normalize('NFD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  return letters.slice(0, 4).padEnd(4, 'x');
}

function mobilePart(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.slice(-4).padStart(4, '0');
}

function makeSharedPassword(name, phone) {
  return `${namePart(name)}${mobilePart(phone)}`;
}

module.exports = { makeSharedPassword };
