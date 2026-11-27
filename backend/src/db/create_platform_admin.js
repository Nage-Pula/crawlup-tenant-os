'use strict';

// Interactive command that creates a CrawlUP platform admin (Brick PA1). It is the only way to make one: no seed, no API.
// Run from a terminal: ALLOW_CREATE_PLATFORM_ADMIN=true node src/db/create_platform_admin.js
// The password is typed at a hidden prompt. The two factor secret is printed ONCE, to scan into an authenticator app.
// Safe to run again: an email that already exists is left alone and no new secret is shown.

require('dotenv').config();

if (process.env.ALLOW_CREATE_PLATFORM_ADMIN !== 'true') {
  console.error('create_platform_admin refuses to run: set ALLOW_CREATE_PLATFORM_ADMIN=true for this one command.');
  process.exit(1);
}
if (process.argv.length > 2) { console.error('create_platform_admin takes no arguments, details are entered at the prompts.'); process.exit(2); }
if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('create_platform_admin needs an interactive terminal so the password can be typed without echo.'); process.exit(2); }

const cli = require('./cli_common');
const { hashValue } = require('../utils/hash');
const { newPublicId } = require('../utils/ids');
const totp = require('../modules/platform/totp');

async function main() {
  const pool = require('./pool');
  try {
    const email = (await cli.askText('Admin email')).trim().toLowerCase();
    if (!/^[^\s@]{1,100}@[^\s@]{1,80}\.[^\s@]{2,20}$/.test(email)) { console.error('That is not an email address.'); return 1; }
    const [[exists]] = await pool.query('SELECT 1 AS x FROM `platform_admin` WHERE `email` = ? LIMIT 1', [email]);
    if (exists) { console.log(`Nothing to do: ${email} is already a platform admin. No data was changed and no new secret was made.`); return 0; }
    const name = await cli.askText('Admin name');
    const password = await cli.askPassword();
    const secret = totp.newSecret();
    await pool.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`) VALUES (?, ?, ?, ?, ?)', [newPublicId(), email, name, await hashValue(password), totp.seal(secret)]);
    console.log(`\nPlatform admin created for ${email}.\nScan this into an authenticator app NOW. It is shown only once:\n\n  ${totp.otpauthUri(email, secret)}\n\n  Secret key: ${secret}\n`);
    return 0;
  } finally {
    await pool.end();
  }
}

main().then((code) => process.exit(code)).catch((err) => { console.error(`create_platform_admin failed: ${err.code || err.name}`); process.exit(1); });
