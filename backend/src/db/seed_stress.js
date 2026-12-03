'use strict';

// Development only. Creates the owner "Stress Test Owner" (phone +910000000099) with data built to break layouts:
// very long names, a single very long word, Telugu script, a 60 character name, huge amounts, 20 beds, 13 floors,
// and every empty state. Safe to run again: it removes that one account (by its fixed public id) and rebuilds it.
// Refuses in production, with no override.
// Log in with the development OTP: see docs/STRESS_SEED.md.

require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first');

const mysql = require('mysql2/promise');
const { withSsl } = require('./ssl');
const { randomUUID } = require('crypto');

const effectiveEnv = process.env.NODE_ENV || 'production';
if (effectiveEnv === 'production') {
  console.error('seed:stress refused: NODE_ENV is production. This seed is for a development database only and has no override.');
  process.exit(1);
}

const ACCOUNT_PUBLIC_ID = '00000000-0000-0000-0000-000000009901';
const PHONE = '+910000000099';
// Development only. owner-web's check:320 signs in with it (scripts/check-320.mjs). The login is password first now; no code is sent.
const STRESS_PASSWORD = 'stress-pass-1234';
const OWNER_NAME = 'వెంకట సత్యనారాయణ మూర్తి చిట్టిబాబు';
const MAX_RENT_PAISE = 1234567850; // 1,23,45,678.50 rupees
const SIXTY = 'Sixty Character Name '.repeat(3).slice(0, 60);

async function run() {
  const conn = await mysql.createConnection(withSsl({
    host:     process.env.DB_HOST || 'localhost',
    port:     Number(process.env.DB_PORT) || 3306,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
  }));
  await conn.query("SET time_zone = '+00:00'");

  const counts = { properties: 0, floors: 0, rooms: 0, beds: 0, meter_groups: 0 };
  let accountId;

  async function insert(table, row) {
    const keys = Object.keys(row);
    const [res] = await conn.query(
      `INSERT INTO \`${table}\` (${keys.map((k) => `\`${k}\``).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      keys.map((k) => row[k])
    );
    return res.insertId;
  }
  const base = () => ({ public_id: randomUUID(), owner_account_id: accountId });

  async function property(name, type, extra = {}) {
    const id = await insert('property', { ...base(), name, type, gender_policy: 'any', city: 'Kukatpally', state: 'Telangana', ...extra });
    const buildingId = await insert('building', { ...base(), property_id: id, name: 'Main Building', is_default: 1 });
    // Nothing that touches money starts on by itself, for any property type: the same defaults the API uses.
    await insert('property_config', { ...base(), property_id: id, gst_enabled: 0, gst_rate_bps: 0 });
    counts.properties += 1;
    return { id, buildingId };
  }
  async function floor(p, label, sort) {
    counts.floors += 1;
    return insert('floor', { ...base(), building_id: p.buildingId, label, sort_order: sort });
  }
  async function meter(p, name) {
    counts.meter_groups += 1;
    return insert('meter_group', { ...base(), property_id: p.id, name, split_method: 'equal' });
  }
  async function room(floorId, name, sharing, capacity, rent, { statuses = [], numeric = false, meterId = null, basis = 'per_bed' } = {}) {
    const id = await insert('room', { ...base(), floor_id: floorId, meter_group_id: meterId, name, sharing_type: sharing, capacity, base_rent_paise: rent, unit_category: 'room', rent_basis: basis });
    counts.rooms += 1;
    for (let i = 0; i < capacity; i += 1) {
      await insert('bed', { ...base(), room_id: id, label: numeric ? String(i + 1) : String.fromCharCode(65 + i), status: statuses[i] || 'vacant' });
      counts.beds += 1;
    }
    return id;
  }
  async function flat(floorId, name, capacity, rent, details = {}, meterId = null) {
    counts.rooms += 1;
    return insert('room', { ...base(), floor_id: floorId, meter_group_id: meterId, name, sharing_type: 'custom', capacity, base_rent_paise: rent, unit_category: 'flat', rent_basis: 'per_flat', ...details });
  }
  // A whole unit that is not a flat: shop, office, house or cabin.
  async function wholeUnit(floorId, name, category, basis, rent, details = {}) {
    counts.rooms += 1;
    return insert('room', { ...base(), floor_id: floorId, name, sharing_type: 'custom', capacity: 1, base_rent_paise: rent, unit_category: category, rent_basis: basis, ...details });
  }

  try {
    await conn.beginTransaction();
    // The money tables point at the structure with RESTRICT keys, so a rebuild empties them first, child to parent.
    for (const table of ['payment_submission', 'pay_link', 'payment_allocation', 'payment_reversal', 'payment', 'tenancy_deposit_deduction', 'rent_charge', 'tenancy_rent_change',
      'tenancy_extra', 'tenancy_occupant', 'tenancy', 'tenant', 'receipt_counter']) {
      await conn.query(`DELETE FROM \`${table}\` WHERE \`owner_account_id\` IN (SELECT \`id\` FROM \`owner_account\` WHERE \`public_id\` = ?)`, [ACCOUNT_PUBLIC_ID]);
    }
    await conn.query('DELETE FROM `owner_account` WHERE `public_id` = ?', [ACCOUNT_PUBLIC_ID]);
    accountId = await insert('owner_account', { public_id: ACCOUNT_PUBLIC_ID, name: 'Stress Test Owner', plan: 'trial', status: 'active', payee_name: 'Stress Test Owner' });
    await insert('user', { public_id: randomUUID(), owner_account_id: accountId, role: 'owner', name: OWNER_NAME, phone: PHONE, status: 'active', password_hash: require('bcryptjs').hashSync(STRESS_PASSWORD, 10) });

    // 1. Only beds: the long hostel name, 13 floors, a 4 sharing room, a 20 bed room, reserved and occupied beds, long meter group
    const hostel = await property('Sri Venkateswara Sai Residency Boys Hostel Near Kukatpally Metro Station', 'hostel', { city: 'Kukatpally Housing Board Colony Phase Two' });
    const bigMeter = await meter(hostel, 'Main Incoming Three Phase Electricity Meter For Block A And Block B Combined');
    const ground = await floor(hostel, 'Ground floor', 0);
    for (let n = 1; n <= 12; n += 1) await floor(hostel, `Floor ${n}`, n);
    const floor12 = (await conn.query('SELECT `id` FROM `floor` WHERE `building_id` = ? AND `label` = ?', [hostel.buildingId, 'Floor 12']))[0][0].id;
    await room(ground, 'Room 1204 A Block Deluxe', 'four', 4, MAX_RENT_PAISE, { statuses: ['occupied', 'reserved', 'vacant', 'vacant'], meterId: bigMeter });
    await room(ground, 'Dorm Hall With Twenty Beds', 'custom', 20, 450000, { statuses: ['occupied', 'occupied', 'reserved', 'occupied', 'vacant', 'reserved'], numeric: true });
    await room(ground, '101', 'single', 1, 750000);
    await room(floor12, 'Room 1204', 'triple', 3, 880000, { statuses: ['occupied'] });

    // 2. A single very long word as the property name
    const longWord = await property('Pneumonoultramicroscopicsilicovolcanoconiosisresidencywestwingextensionblock', 'pg');
    const lwFloor = await floor(longWord, 'Ground floor', 0);
    await room(lwFloor, 'Supercalifragilisticexpialidocious', 'double', 2, 650000, { statuses: ['occupied'] });

    // 3. Only flats
    const apartments = await property('Stress Apartments', 'residential');
    const aptMeter = await meter(apartments, 'Common Area And Lift Electricity Meter For Towers A B And C');
    const f3 = await floor(apartments, 'Floor 3', 3);
    await flat(f3, 'Flat 301', 20, MAX_RENT_PAISE, { bhk: '3BHK', area_sqft: 100000, furnishing: 'fully_furnished' }, aptMeter);
    await flat(f3, 'Flat 302 Tower B Premium Corner Sea Facing Penthouse Suite', 6, 99999900, { bhk: '10 BHK+', area_sqft: 4500, furnishing: 'semi_furnished' });
    await flat(f3, 'Flat 303', 1, 900000);
    await flat(f3, SIXTY, 2, 1200000, { bhk: '2BHK', area_sqft: 1100, furnishing: 'unfurnished' });

    // 4. Beds and flats in the same property (a mixed use building, the only type that allows both)
    const mixed = await property('Stress Mixed Block', 'mixed_use');
    const mixedMeter = await meter(mixed, 'Block C Shared Water Pump And Corridor Lighting Meter Reading');
    const mf = await floor(mixed, 'Ground floor', 0);
    await room(mf, 'Dorm A', 'four', 4, 550000, { statuses: ['occupied', 'occupied', 'reserved'], meterId: mixedMeter });
    await flat(mf, 'Flat 101', 4, 1800000, { bhk: '2BHK', area_sqft: 1050, furnishing: 'semi_furnished' });
    await flat(mf, 'Flat 102 With A Long Name Here', 3, 1500000, { bhk: '1BHK', area_sqft: 650 });

    // 4b. Commercial and coworking: shops, offices rented by area, desks and a cabin, a long unit name
    const complex = await property('Stress Commercial Complex Near Kukatpally Metro Station Parking Level', 'commercial');
    const cf = await floor(complex, 'Ground floor', 0);
    await wholeUnit(cf, 'Shop 1', 'shop', 'per_shop', 9500000, { area_sqft: 320, furnishing: 'bare_shell' });
    await wholeUnit(cf, 'Office With A Very Long Descriptive Name Wing B Level Two', 'office', 'per_sqft', 9500, { area_sqft: 100000, gst_override: 1, gst_rate_bps_override: 1800 });
    const cowork = await property('Stress Coworking', 'coworking');
    const wf = await floor(cowork, 'Floor 1', 1);
    await room(wf, 'Open Desk Hall', 'custom', 12, 650000, { numeric: true, basis: 'per_desk' });
    await wholeUnit(wf, 'Cabin 1', 'cabin', 'per_office', 2500000);

    // 5 and 6. Empty states: no floors at all, and a floor with no rooms
    await property('Stress Empty Property No Floors Yet', 'pg');
    const emptyFloorProp = await property('Stress Empty Floor Property', 'hostel');
    await floor(emptyFloorProp, 'Ground floor', 0);

    // 7. Telugu script and a 60 character room name
    const telugu = await property('శ్రీ వేంకటేశ్వర సాయి రెసిడెన్సీ బాయ్స్ హాస్టల్', 'pg', { city: 'కూకట్‌పల్లి' });
    const tf = await floor(telugu, 'మొదటి అంతస్తు', 1);
    await room(tf, 'గది 101', 'double', 2, 650000, { statuses: ['occupied'] });
    await room(tf, SIXTY, 'triple', 3, 700000);

    await conn.commit();
    console.log(`Stress data ready for "Stress Test Owner" (${PHONE}): ${JSON.stringify(counts)}`);

    // Tenants, tenancies, charges and payments on top of the structure, through the services (see seed_tenancy.js).
    const pool = require('./pool');
    try {
      const report = await require('./seed_tenancy').seedStress(pool);
      console.log(`Stress tenancies: ${JSON.stringify(report)}`);
    } finally {
      await pool.end();
    }
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('seed:stress failed:', err.code || err.name);
  process.exit(1);
});
