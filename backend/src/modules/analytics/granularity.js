'use strict';

// Time granularity for analytics: day, month or year, always on the IST calendar. The default is month.
// A bucket key is 'YYYY-MM-DD' (day), 'YYYY-MM' (month) or 'YYYY' (year). Ranges are bounded per unit and end at the current IST bucket.
const ist = require('../../utils/ist');
const { propError } = require('../properties/errors');

const UNITS = ['day', 'month', 'year'];
// How many buckets each unit shows, newest last. Month stays 6 for the owner graphs (as before), 12 for the founder view.
const OWNER_COUNT = { day: 30, month: 6, year: 5 };
const FOUNDER_COUNT = { day: 30, month: 12, year: 5 };
// MySQL DATE_FORMAT patterns. Fixed whitelist, never built from input.
const FORMAT = { day: '%Y-%m-%d', month: '%Y-%m', year: '%Y' };

function parseGranularity(raw) {
  if (raw === undefined || raw === null || raw === '') return 'month';
  if (typeof raw !== 'string' || !UNITS.includes(raw)) throw propError(400, 'granularity must be day, month or year');
  return raw;
}

function keyOf(unit, date) {
  return unit === 'day' ? date : unit === 'month' ? date.slice(0, 7) : date.slice(0, 4);
}

// First day (IST date) of the oldest bucket, and the list of bucket keys, oldest first, ending at today's bucket.
function buckets(unit, count, todayDate) {
  const keys = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    if (unit === 'day') keys.push(ist.addDays(todayDate, -i));
    else if (unit === 'month') keys.push(ist.monthKey(ist.addMonths(ist.monthStart(todayDate), -i)));
    else keys.push(String(Number(todayDate.slice(0, 4)) - i).padStart(4, '0'));
  }
  const k = keys[0];
  const firstDate = unit === 'day' ? k : unit === 'month' ? `${k}-01` : `${k}-01-01`;
  return { keys, firstDate };
}

module.exports = { UNITS, OWNER_COUNT, FOUNDER_COUNT, FORMAT, parseGranularity, keyOf, buckets };
