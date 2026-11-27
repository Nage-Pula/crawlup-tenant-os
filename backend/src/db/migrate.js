'use strict';

require('dotenv').config();

// Node 18 resolves localhost to ::1 first and does not fall back to IPv4, so connecting to a MySQL that listens on IPv4 only fails.
require('dns').setDefaultResultOrder('ipv4first');

const fs   = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { withSsl } = require('./ssl');

// Repo layout: <repo>/database/migrations. Release zip layout: <app root>/database/migrations.
const MIGRATION_DIR_CANDIDATES = [
  path.join(__dirname, '..', '..', 'database', 'migrations'),
  path.join(__dirname, '..', '..', '..', 'database', 'migrations'),
];
const MIGRATIONS_DIR = MIGRATION_DIR_CANDIDATES.find((d) => fs.existsSync(d)) || MIGRATION_DIR_CANDIDATES[0];

const TRACKING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS \`_migrations\` (
  \`id\`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`name\`       VARCHAR(191)    NOT NULL,
  \`applied_at\` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_migrations_name\` (\`name\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

async function run() {
  const dbName = process.env.DB_NAME;
  if (!dbName) throw new Error('DB_NAME is not set in environment.');

  const conn = await mysql.createConnection(withSsl({
    host:             process.env.DB_HOST     || 'localhost',
    port:             Number(process.env.DB_PORT) || 3306,
    user:             process.env.DB_USER,
    password:         process.env.DB_PASSWORD || '',
    multipleStatements: true,
  }));

  try {
    await conn.query("SET time_zone = '+00:00'");
    try {
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
      );
    } catch (err) {
      // Shared hosting users usually cannot create databases. The database is created in cPanel instead.
      if (err.code !== 'ER_DBACCESS_DENIED_ERROR' && err.code !== 'ER_ACCESS_DENIED_ERROR') throw err;
      console.log('note: CREATE DATABASE not permitted for this user, continuing with the existing database');
    }
    await conn.query(`USE \`${dbName}\`;`);
    await conn.query(TRACKING_TABLE_SQL);

    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter(f => f.endsWith('.sql'))
      .sort();

    const [appliedRows] = await conn.query('SELECT `name` FROM `_migrations`;');
    const applied = new Set(appliedRows.map(r => r.name));

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`skipped: ${file}`);
        continue;
      }

      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await conn.query(sql);
      await conn.query('INSERT INTO `_migrations` (`name`) VALUES (?);', [file]);
      console.log(`applied: ${file}`);
    }

    console.log('Migrations complete.');
  } finally {
    await conn.end();
  }
}

run().then(() => process.exit(0)).catch(err => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
