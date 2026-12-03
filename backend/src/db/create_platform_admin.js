'use strict';

// Interactive command that creates or updates a CrawlUP platform admin. It is the only way to make one: no seed, no API.
// Run from a terminal: ALLOW_CREATE_PLATFORM_ADMIN=true node src/db/create_platform_admin.js
// An admin signs in with email, password and the 6 digit code of an authenticator app (Google Authenticator and the like). No phone, no WhatsApp.
// The password is typed at a hidden prompt. An admin that already exists can change the password, and can enrol the authenticator again
// (the way to recover when the stored secret is missing or the phone with the app is lost). A new secret is shown once, and is saved
// only after a code from the app proves it was scanned.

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

const yes = async (label) => (await cli.askText(label)).trim().toLowerCase() === 'yes';

// Shows the new secret once and asks for a code from the app. Returns { sealed, step } when the code is right, or null after 3 wrong tries.
async function enrol(email) {
  const secret = totp.newSecret();
  const uri = totp.otpauthUri(email, secret);
  console.log('\nScan this in the authenticator app (it is shown once and is not stored anywhere):');
  try {
    // A terminal QR is drawn only when the qrcode package happens to be installed. It is not a dependency of the backend.
    // eslint-disable-next-line global-require, import/no-unresolved
    const qr = require('qrcode');
    console.log(await qr.toString(uri, { type: 'terminal', small: true }));
  } catch (_e) {
    console.log('\n(No QR package on this server. In the app choose "Enter a setup key" and type the key below, account: the admin email, type: time based.)');
  }
  console.log(`\n  Setup key: ${secret}\n  Link:      ${uri}\n`);
  for (let i = 0; i < 3; i += 1) {
    const code = (await cli.askText('Enter the 6 digit code the app shows now')).replace(/\s/g, '');
    const step = totp.verify(secret, code);
    if (step !== null) return { sealed: totp.seal(secret), step };
    console.log('  That code is not right. Wait for the next code and try again.');
  }
  return null;
}

async function main() {
  const pool = require('./pool');
  try {
    const email = (await cli.askText('Admin email')).trim().toLowerCase();
    if (!/^[^\s@]{1,100}@[^\s@]{1,80}\.[^\s@]{2,20}$/.test(email)) { console.error('That is not an email address.'); return 1; }
    const [[exists]] = await pool.query('SELECT `id`, `totp_secret` FROM `platform_admin` WHERE `email` = ? LIMIT 1', [email]);
    if (exists) {
      console.log(`${email} is already a platform admin (${exists.totp_secret ? 'an authenticator is set up' : 'NO authenticator is set up, so sign in is not possible yet'}).`);
      const wantApp = await yes(exists.totp_secret ? 'Enrol a new authenticator, replacing the old one? (yes/no)' : 'Enrol the authenticator now? (yes/no)');
      const wantPassword = await yes('Change the password too? (yes/no)');
      const sets = []; const params = [];
      if (wantApp) {
        const done = await enrol(email);
        if (!done) { console.error('The code was not confirmed, so nothing was changed.'); return 1; }
        sets.push('`totp_secret` = ?', '`totp_confirmed_at` = UTC_TIMESTAMP()', '`last_totp_step` = ?');
        params.push(done.sealed, done.step);
      }
      if (wantPassword) { sets.push('`password_hash` = ?'); params.push(await hashValue(await cli.askPassword())); }
      if (sets.length === 0) { console.log('Nothing changed.'); return 0; }
      await pool.query(`UPDATE \`platform_admin\` SET ${sets.join(', ')} WHERE \`id\` = ?`, [...params, exists.id]);
      console.log('Platform admin updated.');
      return 0;
    }
    const name = await cli.askText('Admin name');
    const password = await cli.askPassword();
    const done = await enrol(email);
    if (!done) { console.error('The code was not confirmed, so no admin was created.'); return 1; }
    await pool.query(
      'INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`, `totp_confirmed_at`, `last_totp_step`) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)',
      [newPublicId(), email, name, await hashValue(password), done.sealed, done.step]
    );
    console.log(`\nPlatform admin created for ${email}. Sign in at /platform with the email, the password and the code from the authenticator app.\n`);
    return 0;
  } finally {
    await pool.end();
  }
}

main().then((code) => process.exit(code)).catch((err) => { console.error(`create_platform_admin failed: ${err.message || err.code || err.name}`); process.exit(1); });
