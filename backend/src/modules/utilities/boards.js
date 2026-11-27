'use strict';

// Where a tenant or an owner goes to pay a bill to the board. We never take this payment: the app only opens the board's own site.
// The map is small and only a starting point: an owner can set the exact page on the utility account (pay_url), and that always wins.
// Lookup is by the property's state, in lower case. Anything unknown falls back to the national BBPS page.
const ELECTRICITY = {
  'telangana':      { name: 'TGSPDCL', url: 'https://tgsouthernpower.org' },
  'andhra pradesh': { name: 'APSPDCL', url: 'https://www.apspdcl.in' },
  'karnataka':      { name: 'BESCOM', url: 'https://bescom.karnataka.gov.in' },
  'maharashtra':    { name: 'MSEDCL', url: 'https://www.mahadiscom.in' },
  'tamil nadu':     { name: 'TNPDCL', url: 'https://www.tnebnet.org' },
  'kerala':         { name: 'KSEB', url: 'https://wss.kseb.in' },
  'delhi':          { name: 'BSES Delhi', url: 'https://www.bsesdelhi.com' },
  'west bengal':    { name: 'WBSEDCL', url: 'https://www.wbsedcl.in' },
  'uttar pradesh':  { name: 'UPPCL', url: 'https://www.uppclonline.com' },
  'rajasthan':      { name: 'Rajasthan Discoms', url: 'https://energy.rajasthan.gov.in' },
};

const WATER = {
  'telangana': { name: 'HMWSSB', url: 'https://www.hyderabadwater.gov.in' },
  'karnataka': { name: 'BWSSB', url: 'https://bwssb.karnataka.gov.in' },
};

const BBPS = { name: 'Bharat BillPay (BBPS)', url: 'https://www.bharatbillpay.com' };

function boardFor(utilityType, state) {
  const key = String(state || '').trim().toLowerCase();
  const table = utilityType === 'electricity' ? ELECTRICITY : utilityType === 'water' ? WATER : null;
  const hit = table && key ? table[key] : null;
  return hit ? { ...hit, source: 'board' } : { ...BBPS, source: 'bbps' };
}

module.exports = { boardFor, BBPS };
