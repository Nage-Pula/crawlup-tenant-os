'use strict';

// Interactive command that creates the first owner account and owner user with a password.
// Run from a terminal: ALLOW_CREATE_OWNER=true node src/db/create_owner.js
// The password is typed at a hidden prompt. It is never read from arguments or the environment and never printed.

const cli = require('./cli_common');
cli.guard('create_owner');

const { hashValue } = require('../utils/hash');
const { newPublicId } = require('../utils/ids');
const { ask, askText, askPhone, askPassword } = cli;

async function main() {
  const pool = require('./pool');
  try {
    const accountName = await askText('Account name (the PG business name)');
    const ownerName = await askText('Owner name');
    const phone = await askPhone();

    const [existing] = await pool.query(
      `SELECT u.id FROM \`user\` u
         JOIN \`owner_account\` a ON a.id = u.owner_account_id
        WHERE u.phone = ? AND a.name = ?
        LIMIT 1`,
      [phone, accountName]
    );
    if (existing.length > 0) {
      console.log(`Nothing to do: ${phone} already exists in an account named "${accountName}". No data was changed and no password was set.`);
      return 0;
    }

    const [others] = await pool.query('SELECT COUNT(*) AS n FROM `user` WHERE phone = ?', [phone]);
    if (others[0].n > 0) {
      console.log(`Note: ${phone} is already used in ${others[0].n} other account(s). Password login will then ask which account to use.`);
    }

    console.log(`About to create account "${accountName}" with owner "${ownerName}" (${phone}).`);
    const confirm = (await ask('Type yes to continue: ')).trim().toLowerCase();
    if (confirm !== 'yes') {
      console.log('Cancelled. Nothing was created.');
      return 0;
    }

    const password = await askPassword();
    const passwordHash = await hashValue(password);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [acc] = await conn.query(
        "INSERT INTO `owner_account` (`public_id`, `name`, `plan`, `status`) VALUES (?, ?, 'trial', 'active')",
        [newPublicId(), accountName]
      );
      await conn.query(
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `password_hash`, `password_changed_at`, `status`) VALUES (?, ?, 'owner', ?, ?, ?, UTC_TIMESTAMP(), 'active')",
        [newPublicId(), acc.insertId, ownerName, phone, passwordHash]
      );
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    console.log(`Created account "${accountName}" and owner ${phone}. Password login works now, no SMS needed.`);
    return 0;
  } finally {
    await pool.end();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`create_owner failed: ${err.code || err.name}`);
    process.exit(1);
  });
