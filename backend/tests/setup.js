'use strict';

// Creates the test database if needed and applies the migrations to it. Runs before npm test.

const path = require('path');
const { spawnSync } = require('child_process');
let testDb;
try {
  ({ testDb } = require('./helpers/env'));
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mysql = require('mysql2/promise');

async function main() {
  if (!/_test$/.test(process.env.DB_NAME)) {
    throw new Error('refusing to run tests: configured database name must end with _test');
  }

  const conn = await mysql.createConnection({
    host:     process.env.DB_HOST || 'localhost',
    port:     Number(process.env.DB_PORT) || 3306,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
  });
  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${testDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }

  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'db', 'migrate.js')], {
    cwd: path.join(__dirname, '..'),
    env: process.env,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error('migrations failed on the test database');
  console.log(`test database ready: ${testDb}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
