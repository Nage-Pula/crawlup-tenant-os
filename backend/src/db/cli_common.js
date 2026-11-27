'use strict';

// Shared by create_owner.js and reset_owner_password.js.
// Interactive only: the password is typed at a hidden prompt and never read from arguments or the environment.

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;
const MAX_NAME_LENGTH = 191;

// Call before requiring anything that touches the database.
function guard(scriptName) {
  require('dotenv').config();

  if (process.env.ALLOW_CREATE_OWNER !== 'true') {
    console.error(`create_owner and reset_owner_password refuse to run: set ALLOW_CREATE_OWNER=true for this one command (for example ALLOW_CREATE_OWNER=true node src/db/${scriptName}.js).`);
    process.exit(1);
  }
  if (process.argv.length > 2) {
    console.error(`${scriptName} takes no arguments. Details are entered at the prompts, and the password is never accepted on the command line.`);
    process.exit(2);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(`${scriptName} needs an interactive terminal so the password can be typed without echo.`);
    process.exit(2);
  }
}

function ask(prompt, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buf = '';

    const finish = (value) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      resolve(value);
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(buf);
        if (ch === '\u0003' || ch === '\u0004') {
          stdin.setRawMode(false);
          process.stdout.write('\nCancelled.\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buf.length > 0) {
            buf = buf.slice(0, -1);
            if (!hidden) process.stdout.write('\b \b');
          }
        } else if (ch >= ' ') {
          buf += ch;
          if (!hidden) process.stdout.write(ch);
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function askText(label) {
  for (;;) {
    const value = (await ask(`${label}: `)).trim();
    if (value.length > 0 && value.length <= MAX_NAME_LENGTH) return value;
    console.log(`  Enter 1 to ${MAX_NAME_LENGTH} characters.`);
  }
}

async function askPhone() {
  const { normalizePhone } = require('../utils/phone');
  const { ALLOW_INTERNATIONAL_PHONES } = require('../config/env');
  const label = ALLOW_INTERNATIONAL_PHONES
    ? 'Phone (10 digit Indian number, or + country code and number): '
    : 'Phone (10 digit Indian mobile number): ';
  for (;;) {
    const phone = normalizePhone(await ask(label));
    if (phone) return phone;
    console.log('  Not a valid phone number.');
  }
}

async function askPassword() {
  for (;;) {
    const first = await ask(`Password (min ${MIN_PASSWORD_LENGTH} characters, hidden): `, { hidden: true });
    if (first.length < MIN_PASSWORD_LENGTH) {
      console.log(`  Too short. Use at least ${MIN_PASSWORD_LENGTH} characters.`);
      continue;
    }
    if (Buffer.byteLength(first, 'utf8') > MAX_PASSWORD_BYTES) {
      console.log(`  Too long. bcrypt only uses the first ${MAX_PASSWORD_BYTES} bytes, so use fewer.`);
      continue;
    }
    const second = await ask('Repeat password: ', { hidden: true });
    if (first === second) return first;
    console.log('  The two entries differ. Try again.');
  }
}

// Connection options (with TLS when DB_SSL=true) for a CLI that opens its own connection instead of using the pool.
// create_owner and reset_owner_password use the pool, which already applies the same TLS settings (src/db/ssl.js).
function connectionOptions(extra = {}) {
  const { withSsl } = require('./ssl');
  return withSsl({
    host:     process.env.DB_HOST || 'localhost',
    port:     Number(process.env.DB_PORT) || 3306,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    ...extra,
  });
}

module.exports = { guard, ask, askText, askPhone, askPassword, connectionOptions };
