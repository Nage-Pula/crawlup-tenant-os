'use strict';

// Money arithmetic for rent. Everything is an integer number of paise and every product goes through BigInt,
// then through roundHalfUpDiv (half up: 2.5 paise becomes 3, 2.4 becomes 2). Nothing here uses floating point.

const { roundHalfUpDiv } = require('./rentBasis');

function check(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non negative integer`);
}

// A part of a month: amount times days charged over days in the month, half up. Days equal to the whole month gives the amount back.
function prorate(amountPaise, daysCharged, daysInPeriod) {
  check(amountPaise, 'amount');
  check(daysCharged, 'days charged');
  if (!Number.isSafeInteger(daysInPeriod) || daysInPeriod < 1) throw new RangeError('days in period must be a positive integer');
  if (daysCharged > daysInPeriod) throw new RangeError('days charged can not be more than the days in the period');
  return roundHalfUpDiv(BigInt(amountPaise) * BigInt(daysCharged), daysInPeriod);
}

// GST on a base amount. rateBps is basis points (1800 is 18 percent). 0 when the rate is 0.
function gstOn(basePaise, rateBps) {
  check(basePaise, 'base');
  check(rateBps, 'rate');
  if (rateBps === 0) return 0;
  return roundHalfUpDiv(BigInt(basePaise) * BigInt(rateBps), 10000);
}

// The increase of a rent for one escalation, half up. 10000 paise at 1000 bps (10 percent) is 1000.
function increaseBy(rentPaise, pctBps) {
  check(rentPaise, 'rent');
  check(pctBps, 'percent');
  return roundHalfUpDiv(BigInt(rentPaise) * BigInt(pctBps), 10000);
}

// The share of a payment allocation that is GST: allocation times charge GST over charge amount, half up. The base is the rest.
function allocationSplit(allocationPaise, chargeGstPaise, chargeAmountPaise) {
  check(allocationPaise, 'allocation');
  check(chargeGstPaise, 'gst');
  check(chargeAmountPaise, 'charge amount');
  if (chargeAmountPaise === 0 || chargeGstPaise === 0) return { base_paise: allocationPaise, gst_paise: 0 };
  const gst = Math.min(allocationPaise, roundHalfUpDiv(BigInt(allocationPaise) * BigInt(chargeGstPaise), chargeAmountPaise));
  return { base_paise: allocationPaise - gst, gst_paise: gst };
}

// Whole percent of part over total, half up, 0 when the total is 0. Integer maths only.
function percentHalfUp(part, total) {
  check(part, 'part');
  check(total, 'total');
  if (total === 0) return 0;
  return roundHalfUpDiv(BigInt(part) * 100n, total);
}

module.exports = { prorate, gstOn, increaseBy, allocationSplit, percentHalfUp };
