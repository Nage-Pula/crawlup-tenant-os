'use strict';

// Calendar dates in India. A "date" in this file is always the text 'YYYY-MM-DD', the IST calendar day.
// "Today" is never taken from the server or the MySQL session time zone: it is always the instant plus 5 hours 30 minutes, read as UTC.
// Every function here is pure, except the clock override that tests use to freeze "now".

const IST_OFFSET_MS = 330 * 60 * 1000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

let clockOverride = null;

// Tests only. Accepts null (real clock), a Date, a number of milliseconds, or 'YYYY-MM-DD' (noon IST of that day).
// Refused in production, so no request can ever freeze the clock of a real server.
function setClockForTests(value) {
  const { IS_PRODUCTION } = require('../config/env');
  if (IS_PRODUCTION) throw new Error('the clock can not be overridden in production');
  if (value === null || value === undefined) {
    clockOverride = null;
    return;
  }
  if (typeof value === 'string') {
    const parsed = parseDate(value);
    if (!parsed) throw new Error('clock date must be YYYY-MM-DD');
    clockOverride = Date.UTC(parsed.y, parsed.m - 1, parsed.d, 12, 0, 0) - IST_OFFSET_MS;
    return;
  }
  clockOverride = value instanceof Date ? value.getTime() : Number(value);
}

function nowMs() {
  return clockOverride !== null ? clockOverride : Date.now();
}

function pad(n, width) {
  return String(n).padStart(width, '0');
}

function format(y, m, d) {
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// {y, m, d} for a real calendar date, null for anything else (wrong shape, 2026-02-30, month 13 ...).
function parseDate(text) {
  if (typeof text !== 'string') return null;
  const match = DATE_PATTERN.exec(text);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function isValidDate(text) {
  return parseDate(text) !== null;
}

function must(text) {
  const parsed = parseDate(text);
  if (!parsed) throw new RangeError('not a calendar date');
  return parsed;
}

// The IST calendar day of an instant (a Date or milliseconds). Without an argument, of now (or of the test clock).
function istDateOf(instant) {
  const ms = instant === undefined ? nowMs() : (instant instanceof Date ? instant.getTime() : Number(instant));
  const d = new Date(ms + IST_OFFSET_MS);
  return format(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function todayIST() {
  return istDateOf();
}

function monthStart(date) {
  const { y, m } = must(date);
  return format(y, m, 1);
}

function monthEnd(date) {
  const { y, m } = must(date);
  return format(y, m, daysInMonth(y, m));
}

function daysInMonthOf(date) {
  const { y, m } = must(date);
  return daysInMonth(y, m);
}

// 'YYYY-MM'
function monthKey(date) {
  const { y, m } = must(date);
  return `${pad(y, 4)}-${pad(m, 2)}`;
}

// Adds months to a date. The day is kept, or clamped to the last day of a shorter month (31 January plus 1 month is 28 or 29 February).
function addMonths(date, months) {
  const { y, m, d } = must(date);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return format(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

function addDays(date, days) {
  const { y, m, d } = must(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

// Whole days from a to b (b minus a). 0 for the same day, negative when b is earlier.
function diffDays(a, b) {
  const pa = must(a);
  const pb = must(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

// The first day of every month from the month of `from` to the month of `to`, both included. Empty when from is after to.
function listMonthStarts(from, to) {
  const out = [];
  let cursor = monthStart(from);
  const last = monthStart(to);
  while (cursor <= last) {
    out.push(cursor);
    cursor = addMonths(cursor, 1);
  }
  return out;
}

function maxDate(a, b) {
  return a >= b ? a : b;
}

function minDate(a, b) {
  return a <= b ? a : b;
}

module.exports = {
  setClockForTests, todayIST, istDateOf, parseDate, isValidDate, daysInMonth, daysInMonthOf,
  monthStart, monthEnd, monthKey, addMonths, addDays, diffDays, listMonthStarts, maxDate, minDate,
};
