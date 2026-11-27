'use strict';

// Interactive command that sets a new password for an existing owner.
// Run from a terminal: ALLOW_CREATE_OWNER=true node src/db/reset_owner_password.js
// It changes only password_hash and password_changed_at, and clears the password login lockout for that phone.

const cli = require('./cli_common');
cli.guard('reset_owner_password');

const { hashValue } = require('../utils/hash');
const { ask, askText, askPhone, askPassword } = cli;

async function main() {
  const pool = require('./pool');
  try {
    const phone = await askPhone();

    const [owners] = await pool.query(
      `SELECT u.id AS id, a.name AS account_name
         FROM \`user\` u
         JOIN \`owner_account\` a ON a.id = u.owner_account_id
        WHERE u.phone = ? AND u.role = 'owner'
        ORDER BY a.id ASC`,
      [phone]
    );
    if (owners.length === 0) {
      console.log(`No owner found for ${phone}. Nothing was changed.`);
      return 1;
    }

    let target = owners[0];
    if (owners.length > 1) {
      console.log(`${phone} is an owner in ${owners.length} accounts:`);
      owners.forEach((o) => console.log(`  - ${o.account_name}`));
      const accountName = await askText('Type the exact account name to reset');
      target = owners.find((o) => o.account_name === accountName);
      if (!target) {
        console.log('No account with that exact name. Nothing was changed.');
        return 1;
      }
    }

    console.log(`About to set a new password for the owner of "${target.account_name}" (${phone}).`);
    const confirm = (await ask('Type yes to continue: ')).trim().toLowerCase();
    if (confirm !== 'yes') {
      console.log('Cancelled. Nothing was changed.');
      return 0;
    }

    const password = await askPassword();
    const passwordHash = await hashValue(password);

    await pool.query('UPDATE `user` SET `password_hash` = ?, `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ?', [passwordHash, target.id]);
    await pool.query('DELETE FROM `login_throttle` WHERE `phone` = ?', [phone]);

    console.log('Password updated and the login lockout for this phone is cleared. Sessions signed in before now are refused within about a minute.');
    return 0;
  } finally {
    await pool.end();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`reset_owner_password failed: ${err.code || err.name}`);
    process.exit(1);
  });
