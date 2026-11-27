'use strict';

require('dotenv').config();

// Node 18 resolves localhost to ::1 first and does not fall back to IPv4, so connecting to a MySQL that listens on IPv4 only fails.
require('dns').setDefaultResultOrder('ipv4first');

const fs   = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { withSsl } = require('./ssl');

const SEEDS_DIR = path.join(__dirname, '..', '..', '..', 'database', 'seeds');

const effectiveEnv = process.env.NODE_ENV || 'production';
if (effectiveEnv === 'production' && process.env.ALLOW_SEED_IN_PRODUCTION !== 'true') {
  console.error('Seed refused: NODE_ENV is production. Demo seeds create known accounts. Set ALLOW_SEED_IN_PRODUCTION=true only if you really intend this.');
  process.exit(1);
}

async function run() {
  const conn = await mysql.createConnection(withSsl({
    host:             process.env.DB_HOST     || 'localhost',
    port:             Number(process.env.DB_PORT) || 3306,
    user:             process.env.DB_USER,
    password:         process.env.DB_PASSWORD || '',
    database:         process.env.DB_NAME,
    multipleStatements: true,
  }));

  try {
    await conn.query("SET time_zone = '+00:00'");
    const files = fs
      .readdirSync(SEEDS_DIR)
      .filter(f => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const sql = fs.readFileSync(path.join(SEEDS_DIR, file), 'utf8');
      await conn.query(sql);
      console.log(`ran: ${file}`);
    }

    // Tenants, tenancies, charges and payments are built through the services (proration, GST, receipts), not in SQL.
    const pool = require('./pool');
    try {
      const report = await require('./seed_tenancy').seedDemo(pool);
      console.log(`ran: tenancy demo data ${JSON.stringify(report)}`);
    } finally {
      await pool.end();
    }

    console.log('Seeding complete.');
  } finally {
    await conn.end();
  }
}

run().then(() => process.exit(0)).catch(err => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
