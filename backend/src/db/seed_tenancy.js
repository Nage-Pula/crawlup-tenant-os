'use strict';

// Development data for tenants, tenancies, charges and payments. Built through the same services the API uses, so the numbers are
// exactly what the app would have produced (proration, GST, receipts, bed status). Safe to run again: every tenant is found by phone
// and a tenancy is only made when that tenant has none on that unit yet, so nothing is doubled.
//
//   npm run seed:tenancy        both the demo owner (Demo Residency) and the stress owner, whichever exist
//   npm run seed                runs the demo part after the SQL seeds
//   npm run seed:stress         runs the stress part after it rebuilds the stress account
//
// Refuses to run in production (the same guard as the other seeds, with the same override for the demo seed).

const ist = require('../utils/ist');

const DEMO_ACCOUNT = '00000000-0000-0000-0000-000000000001';
const STRESS_ACCOUNT = '00000000-0000-0000-0000-000000009901';

function guard() {
  const effectiveEnv = process.env.NODE_ENV || 'production';
  if (effectiveEnv === 'production' && process.env.ALLOW_SEED_IN_PRODUCTION !== 'true') {
    throw new Error('Seed refused: NODE_ENV is production. Demo data creates known accounts. Set ALLOW_SEED_IN_PRODUCTION=true only if you really intend this.');
  }
}

async function context(pool, accountPublicId) {
  const [[acct]] = await pool.query('SELECT `id` FROM `owner_account` WHERE `public_id` = ?', [accountPublicId]);
  if (!acct) return null;
  const [[owner]] = await pool.query("SELECT `id` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' ORDER BY `id` LIMIT 1", [acct.id]);
  return { pool, ownerAccountId: acct.id, ctx: { ownerAccountId: acct.id, actorUserId: owner ? owner.id : null, actorRole: 'owner', ip: null, userAgent: null, requestId: null } };
}

async function findUnit(c, property, room, bedLabel) {
  const [[row]] = await c.pool.query(
    `SELECT r.public_id AS room_id, d.public_id AS bed_id
       FROM \`room\` r
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
       LEFT JOIN \`bed\` d ON d.room_id = r.id AND d.label = ?
      WHERE p.owner_account_id = ? AND p.name = ? AND r.name = ? LIMIT 1`,
    [bedLabel || '', c.ownerAccountId, property, room]
  );
  return row || null;
}

let phoneSeq = 0;
function phoneFor(prefix) {
  phoneSeq += 1;
  return `${prefix}${String(phoneSeq).padStart(5, '0')}`;
}

// spec: { property, room, bed?, name, phone, tenant?: {...}, start_date, tenancy?: {...}, occupants?: [{name, relation}],
//         payFirst?: n (pay the first n charges in full on their due dates), advanceMonths?: n, partial?: paise, deposit?: paise }
async function ensure(c, svc, spec, report) {
  const unit = await findUnit(c, spec.property, spec.room, spec.bed);
  if (!unit || (spec.bed && !unit.bed_id)) { report.missing += 1; return null; }

  const [[found]] = await c.pool.query('SELECT `public_id` FROM `tenant` WHERE `owner_account_id` = ? AND `phone` = ?', [c.ownerAccountId, `+91${spec.phone}`]);
  let tenantId;
  if (found) {
    tenantId = found.public_id;
  } else {
    const t = await svc.tenants.createTenant(c.ownerAccountId, { name: spec.name, phone: spec.phone, ...(spec.tenant || {}) }, c.ctx);
    tenantId = t.public_id;
    report.tenants += 1;
  }
  const [[existing]] = await c.pool.query(
    'SELECT ty.`public_id` FROM `tenancy` ty JOIN `tenant` te ON te.id = ty.tenant_id WHERE ty.`owner_account_id` = ? AND te.`public_id` = ? AND ty.`room_id` = (SELECT `id` FROM `room` WHERE `public_id` = ?) LIMIT 1',
    [c.ownerAccountId, tenantId, unit.room_id]
  );
  if (existing) return existing.public_id;

  const body = { tenant_id: tenantId, start_date: spec.start_date, due_day: 1, ...(spec.tenancy || {}) };
  if (spec.bed) body.bed_id = unit.bed_id; else body.room_id = unit.room_id;
  let created;
  try {
    created = (await svc.tenancies.createTenancy(c.ownerAccountId, body, c.ctx)).tenancy;
  } catch (err) {
    if (err.status === 409) { report.skipped += 1; return null; }
    throw err;
  }
  report.tenancies += 1;
  const id = created.public_id;
  const today = ist.todayIST();
  const methods = ['upi', 'cash', 'bank'];

  if (spec.deposit) {
    await svc.payments.recordPayment(c.ownerAccountId, id, { kind: 'deposit', method: 'bank', amount_paise: spec.deposit, confirm_large: true }, c.ctx);
    report.payments += 1;
  }
  const charges = created.ledger.charges.slice().reverse().filter((x) => x.kind === 'rent');
  let n = 0;
  for (const charge of charges.slice(0, spec.payFirst || 0)) {
    const total = created.ledger.charges.filter((x) => x.period_start === charge.period_start).reduce((s, x) => s + x.amount_paise, 0);
    await svc.payments.recordPayment(c.ownerAccountId, id, {
      kind: 'rent', method: methods[n % 3], amount_paise: total, paid_on: charge.due_date < today ? charge.due_date : today,
      reference: methods[n % 3] === 'upi' ? `UPI${String(100000 + report.payments).slice(-6)}` : undefined, confirm_large: true,
    }, c.ctx);
    report.payments += 1;
    n += 1;
  }
  if (spec.partial) {
    await svc.payments.recordPayment(c.ownerAccountId, id, { kind: 'rent', method: 'upi', amount_paise: spec.partial, reference: 'UPIPART1' }, c.ctx);
    report.payments += 1;
  }
  if (spec.advanceMonths) {
    await svc.payments.recordPayment(c.ownerAccountId, id, { kind: 'rent', method: 'bank', amount_paise: created.rent_paise * spec.advanceMonths, confirm_large: true }, c.ctx);
    report.payments += 1;
  }
  for (const o of spec.occupants || []) await svc.tenancies.addOccupant(c.ownerAccountId, id, o, c.ctx);
  return id;
}

function services() {
  return {
    tenants: require('../modules/tenancy/tenants.service'),
    tenancies: require('../modules/tenancy/tenancies.service'),
    payments: require('../modules/tenancy/payments.service'),
  };
}

const monthsAgo = (n) => ist.addMonths(ist.monthStart(ist.todayIST()), -n);

async function seedDemo(pool) {
  const c = await context(pool, DEMO_ACCOUNT);
  if (!c) return null;
  const svc = services();
  const report = { tenants: 0, tenancies: 0, payments: 0, skipped: 0, missing: 0 };
  const P = '90000';
  const specs = [
    // a PG: one tenant paid up, one overdue
    { property: 'Demo Residency PG', room: '101', bed: 'A', name: 'Ravi Kumar', phone: `${P}00101`, start_date: monthsAgo(2), payFirst: 3, deposit: 900000, tenancy: { deposit_expected_paise: 900000, due_day: 5 } },
    { property: 'Demo Residency PG', room: '101', bed: 'B', name: 'Sunita Reddy', phone: `${P}00102`, start_date: monthsAgo(3), payFirst: 1, tenancy: { due_day: 5 } },
    // the mixed building: a PG room tenant with advance credit
    { property: 'Demo Mixed Building', room: 'PG Room 1', bed: 'A', name: 'Kiran Rao', phone: `${P}00103`, start_date: monthsAgo(1), payFirst: 2, advanceMonths: 2 },
    // an apartment with an occupant and a monthly extra
    { property: 'Demo Apartments', room: '301', name: 'Anil Mehta', phone: `${P}00104`, start_date: monthsAgo(2), payFirst: 2, partial: 500000,
      tenancy: { deposit_expected_paise: 3600000, extras: [{ name: 'Maintenance', amount_paise: 150000 }] }, occupants: [{ name: 'Meena Mehta', relation: 'spouse' }] },
    // a shop with GST on for this tenancy, a business name and a GSTIN
    { property: 'Demo Complex', room: 'Shop 1', name: 'Lakshmi Textiles', phone: `${P}00105`, start_date: monthsAgo(2), payFirst: 2, deposit: 17000000,
      tenant: { business_name: 'Lakshmi Textiles Pvt Ltd', gstin: '36AAPFU0939F1ZV' }, tenancy: { deposit_expected_paise: 17000000, gst_enabled: true, gst_rate_bps: 1800 } },
  ];
  for (const s of specs) await ensure(c, svc, s, report);
  return report;
}

const LONG = 'Sri Venkata Satyanarayana Murthy Chittibabu Garu Of Kukatpally Housing Board Colony';

async function seedStress(pool) {
  const c = await context(pool, STRESS_ACCOUNT);
  if (!c) return null;
  const svc = services();
  const report = { tenants: 0, tenancies: 0, payments: 0, skipped: 0, missing: 0 };
  const P = '90001';
  const H = 'Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station';
  const specs = [
    // huge rent, unpaid for many months: big overdue amounts
    { property: H, room: 'Room 1204 A Block Deluxe', bed: 'A', name: LONG, phone: phoneFor(P), start_date: monthsAgo(18), payFirst: 3, partial: 99999999 },
    { property: H, room: 'Room 1204', bed: 'A', name: 'వెంకట సత్యనారాయణ మూర్తి చిట్టిబాబు', phone: phoneFor(P), start_date: monthsAgo(6), payFirst: 6, advanceMonths: 3 },
    { property: H, room: '101', bed: 'A', name: 'A', phone: phoneFor(P), start_date: monthsAgo(1), payFirst: 1 },
    { property: 'Pneumonoultramicroscopicsilicovolcanoconiosisresidencywestwingextensionblock', room: 'Supercalifragilisticexpialidocious', bed: 'A', name: 'Pneumonoultramicroscopicsilicovolcanoconiosis Tenant', phone: phoneFor(P), start_date: monthsAgo(4), payFirst: 2 },
    { property: 'శ్రీ వేంకటేశ్వర సాయి రెసిడెన్సీ బాయ్స్ హాస్టల్', room: 'గది 101', bed: 'A', name: 'శ్రీనివాస రెడ్డి', phone: phoneFor(P), start_date: monthsAgo(3), payFirst: 3 },
    { property: 'Stress Mixed Block', room: 'Dorm A', bed: 'A', name: 'Mixed Dorm One', phone: phoneFor(P), start_date: monthsAgo(2), payFirst: 2 },
    { property: 'Stress Mixed Block', room: 'Dorm A', bed: 'B', name: 'Mixed Dorm Two', phone: phoneFor(P), start_date: monthsAgo(2), payFirst: 1 },
    { property: 'Stress Mixed Block', room: 'Flat 101', name: 'Mixed Flat Family', phone: phoneFor(P), start_date: monthsAgo(3), payFirst: 3, occupants: [{ name: 'Wife' }, { name: 'Son' }] },
    // a flat that holds twenty people, with long occupant names
    { property: 'Stress Apartments', room: 'Flat 301', name: 'Big Family Head', phone: phoneFor(P), start_date: monthsAgo(5), payFirst: 4,
      tenancy: { extras: [{ name: 'Maintenance and parking and water charges for the whole year', amount_paise: 250000 }, { name: 'WiFi', amount_paise: 79900, prorate: false }] },
      occupants: Array.from({ length: 19 }, (_, i) => ({ name: `Family Member ${i + 1} ${LONG}`.slice(0, 120), relation: 'relative' })) },
    { property: 'Stress Apartments', room: 'Flat 303', name: 'Flat Tenant 303', phone: phoneFor(P), start_date: monthsAgo(2), payFirst: 2 },
    { property: 'Stress Commercial Complex Near Kukatpally Metro Station Parking Level', room: 'Shop 1', name: 'Shop Tenant', phone: phoneFor(P), start_date: monthsAgo(3), payFirst: 2,
      tenant: { business_name: 'Shop Tenant Trading And Exports Private Limited Hyderabad', gstin: '36AAPFU0939F1ZV' }, tenancy: { gst_enabled: true, gst_rate_bps: 1800, deposit_expected_paise: 19000000 }, deposit: 19000000 },
    { property: 'Stress Commercial Complex Near Kukatpally Metro Station Parking Level', room: 'Office With A Very Long Descriptive Name Wing B Level Two', name: 'Office Tenant', phone: phoneFor(P), start_date: monthsAgo(2), payFirst: 1 },
    { property: 'Stress Coworking', room: 'Cabin 1', name: 'Cabin Startup', phone: phoneFor(P), start_date: monthsAgo(1), payFirst: 1 },
  ];
  // the 20 bed dorm: beds 1 to 16 get tenants (beds 3 and 6 are reserved by hand and stay so), a mix of paid, part paid and overdue
  for (const bed of ['1', '2', '4', '5', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16']) {
    specs.push({ property: H, room: 'Dorm Hall With Twenty Beds', bed, name: `Dorm Tenant ${bed}`, phone: phoneFor(P), start_date: monthsAgo(Number(bed) % 5),
      payFirst: Number(bed) % 3 === 0 ? 0 : Number(bed) % 5, partial: Number(bed) % 4 === 0 ? 150000 : undefined });
  }
  for (const desk of ['1', '2', '3', '4', '5']) {
    specs.push({ property: 'Stress Coworking', room: 'Open Desk Hall', bed: desk, name: `Desk Member ${desk}`, phone: phoneFor(P), start_date: monthsAgo(1), payFirst: Number(desk) % 2 });
  }
  for (const s of specs) await ensure(c, svc, s, report);
  return report;
}

async function run() {
  guard();
  const pool = require('./pool');
  try {
    const demo = await seedDemo(pool);
    const stress = await seedStress(pool);
    console.log(`tenancy seed: demo ${JSON.stringify(demo)} stress ${JSON.stringify(stress)}`);
  } finally {
    await pool.end();
  }
}

module.exports = { seedDemo, seedStress, guard };

if (require.main === module) {
  require('dotenv').config();
  require('dns').setDefaultResultOrder('ipv4first');
  run().then(() => process.exit(0)).catch((err) => {
    console.error('seed:tenancy failed:', err.code || err.message);
    process.exit(1);
  });
}
