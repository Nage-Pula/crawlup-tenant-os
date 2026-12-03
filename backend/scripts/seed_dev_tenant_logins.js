'use strict';
// DEV ONLY. Gives two existing tenants a renter app login with a known password, so the tenant app can be tried on localhost.
//   node scripts/seed_dev_tenant_logins.js
// Refuses to run unless NODE_ENV is development. Never run it against live data.
require('dotenv').config();
if (process.env.NODE_ENV !== 'development') { console.error('Refusing: NODE_ENV is not development.'); process.exit(1); }
const pool = require('../src/db/pool');
const { hashValue } = require('../src/utils/hash');
const { newPublicId } = require('../src/utils/ids');

const PASSWORD = 'Tenant@1234';

(async () => {
  const [rows] = await pool.query(
    `SELECT t.id, t.public_id, t.owner_account_id, t.name, t.phone, t.user_id FROM tenant t
     WHERE t.status = 'active' AND t.phone IS NOT NULL AND EXISTS (SELECT 1 FROM tenancy y WHERE y.tenant_id = t.id AND y.status = 'active')
     ORDER BY t.id DESC LIMIT 2`);
  if (rows.length < 2) { console.error('Need two active tenants with an active tenancy.'); process.exit(1); }
  const hash = await hashValue(PASSWORD);
  for (const t of rows) {
    let userId = t.user_id;
    if (userId) {
      await pool.query("UPDATE `user` SET `status`='active', `password_hash`=? WHERE `id`=? AND `role`='tenant'", [hash, userId]);
    } else {
      const [ins] = await pool.query(
        "INSERT INTO `user` (`public_id`,`owner_account_id`,`role`,`name`,`phone`,`status`,`two_factor_method`,`password_hash`) VALUES (?,?, 'tenant', ?, ?, 'active', 'whatsapp_otp', ?)",
        [newPublicId(), t.owner_account_id, t.name, t.phone, hash]);
      userId = ins.insertId;
      await pool.query('UPDATE `tenant` SET `user_id`=? WHERE `id`=?', [userId, t.id]);
    }
    await pool.query("UPDATE `tenant` SET `app_access`='invited', `app_invited_at`=UTC_TIMESTAMP() WHERE `id`=?", [t.id]);
    console.log(`${t.name}  phone ${t.phone.replace(/^\+91/, '')}  password ${PASSWORD}`);
  }
  await pool.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
