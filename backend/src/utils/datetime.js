'use strict';

// Store UTC, display IST at the edges only.

function nowUtc() {
  return new Date();
}

function toIstDisplay(date) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

module.exports = { nowUtc, toIstDisplay };
