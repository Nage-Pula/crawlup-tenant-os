'use strict';

// The password an owner shares with a tenant until WhatsApp codes are live. 8 characters, easy to read out loud:
//   3 letters from the tenant name, the last 2 digits of the mobile, then 3 random digits. Example shape: "pri42137".
// The first 5 characters follow the name and mobile (readable, recognisable), the last 3 are random so "regenerate" gives a different password
// and a guess is not simply name plus phone. It is a convenience credential: only its bcrypt hash is stored, the plain text is returned once to
// the owner and is never logged or written to the activity log.

const { randomInt } = require('crypto');

function namePart(name) {
  const letters = String(name || '').normalize('NFD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  return `${letters}tnt`.slice(0, 3);
}

function mobilePart(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return (digits.slice(-2) || '00').padStart(2, '0');
}

function makeSharedPassword(name, phone) {
  return `${namePart(name)}${mobilePart(phone)}${String(randomInt(0, 1000)).padStart(3, '0')}`;
}

module.exports = { makeSharedPassword };
