'use strict';

function rupeesToPaise(rupees) {
  return Math.round(Number(rupees) * 100);
}

function paiseToRupees(paise) {
  return Number(paise) / 100;
}

function formatPaiseINR(paise) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
    .format(Number(paise) / 100);
}

module.exports = { rupeesToPaise, paiseToRupees, formatPaiseINR };
